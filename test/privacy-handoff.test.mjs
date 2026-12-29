import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRedactor, readHandoff } from '../src/privacy.mjs';
import { DEFAULT_AUTH_ENV } from '../src/config.mjs';
import { buildPrompt } from '../src/cli.mjs';
import {
  defaultConfig, makeConfig, makeSpec, makeTempDir, createRun, createGitWorkspace, runCli,
  readJson, readAllTextFiles, ADAPTER, SYNTHETIC_SECRET, SYNTHETIC_OTHER_SECRET
} from './.fixtures/helpers.mjs';

const placeholderFor = (name) => createRedactor([{ name, value: 'DUMMY_SECRET_VALUE_9999' }]).redact('DUMMY_SECRET_VALUE_9999');
const REDACTED_AUTH = placeholderFor(DEFAULT_AUTH_ENV);

test('redactor replaces exact secrets longest-first, ignores short values and handles deep values', () => {
  const redactor = createRedactor([
    { name: DEFAULT_AUTH_ENV, value: 'SECRET_ABCDEF' },
    { name: DEFAULT_AUTH_ENV, value: 'ABCDEF' },
    { name: 'SHORT', value: 'abc' },
    { name: 'DUPLICATE', value: 'SECRET_ABCDEF' }
  ]);
  const placeholder = placeholderFor(DEFAULT_AUTH_ENV);
  assert.equal(redactor.hasSecrets, true);
  assert.equal(redactor.redact('x SECRET_ABCDEF y ABCDEF z abc'), 'x ' + placeholder + ' y ' + placeholder + ' z abc');
  assert.equal(redactor.redactDeep({ a: 'SECRET_ABCDEF', b: ['ABCDEF', 5], c: { d: 'plain' } }).a, placeholder);
  assert.equal(redactor.redactDeep({ a: 'SECRET_ABCDEF', b: ['ABCDEF', 5], c: { d: 'plain' } }).b[0], placeholder);
  assert.equal(redactor.redactDeep({ a: 'SECRET_ABCDEF', b: ['ABCDEF', 5] }).b[1], 5);
  assert.equal(redactor.redactDeep({ a: 'SECRET_ABCDEF', b: ['ABCDEF', 5], c: { d: 'plain' } }).c.d, 'plain');
  assert.equal(redactor.redact(123), 123);
  assert.equal(redactor.tailBytes, Buffer.byteLength('SECRET_ABCDEF', 'utf8'));
  const empty = createRedactor([]);
  assert.equal(empty.hasSecrets, false);
  assert.equal(empty.tailBytes, 0);
  assert.equal(empty.redact('unchanged'), 'unchanged');
});

test('redaction placeholder replacement is safe for placeholder-like secret values', () => {
  const placeholder = placeholderFor('VEIL_TEST_NAME');
  const r1 = createRedactor([{ name: 'VEIL_TEST_NAME', value: 'SECRET_MARKER_1234' }]);
  assert.equal(r1.redact(placeholder), placeholder, 'existing placeholder must be left intact');
  const r2 = createRedactor([{ name: 'VEIL_TEST_NAME', value: 'REDACTED' }]);
  assert.equal(r2.redact('a REDACTED b'), 'a ' + placeholder + ' b');
  assert.ok(r2.redact('a REDACTED b').length < 100, 'redaction must be single-pass, not recursive');
  const r3 = createRedactor([{ name: 'bad name!', value: 'SECRET_VALUE_9988' }]);
  assert.equal(r3.redact('x SECRET_VALUE_9988 y'), 'x [REDACTED:SECRET] y');
});

test('15/readHandoff validates regular-file, non-empty and size-bounded reads', (t) => {
  const tmp = makeTempDir(t);
  const good = path.join(tmp, 'handoff.txt');
  const content = 'reviewed content ünïcode\n';
  fs.writeFileSync(good, content, 'utf8');
  const read = readHandoff(good, 1024);
  assert.equal(read.content, content);
  assert.equal(read.bytes, Buffer.byteLength(content, 'utf8'));
  assert.equal(read.sha256, createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex'));

  const empty = path.join(tmp, 'empty.txt');
  fs.writeFileSync(empty, '');
  assert.throws(() => readHandoff(empty, 1024), /Handoff file is empty/);

  const big = path.join(tmp, 'big.txt');
  fs.writeFileSync(big, 'x'.repeat(65));
  assert.throws(() => readHandoff(big, 64), /exceeds maxHandoffBytes limit 64/);
  assert.equal(readHandoff(big, 65).bytes, 65);

  assert.throws(() => readHandoff(tmp, 1024), /must be a regular file/);
  assert.throws(() => readHandoff(path.join(tmp, 'missing.txt'), 1024), /cannot be read/);
});

test('15b/readHandoff rejects symbolic links', (t) => {
  const tmp = makeTempDir(t);
  const target = path.join(tmp, 'target.txt');
  const link = path.join(tmp, 'link.txt');
  fs.writeFileSync(target, 'target content');
  try {
    fs.symlinkSync(target, link, 'file');
  } catch (e) {
    t.skip('symbolic link creation not permitted on this platform/account: ' + e.code);
    return;
  }
  assert.throws(() => readHandoff(link, 1024), /must not be a symbolic link/);
});

test('handoff on a demo run is rejected', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const handoff = path.join(tmp, 'handoff.txt');
  fs.writeFileSync(handoff, 'reviewed handoff');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')] });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'demo task' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  const r = runCli(['resume', '--id', run.id, '--handoff', handoff], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--handoff is only valid for live runs/);
  assert.equal(readJson(path.join(run.dir, 'state.json')).launches, 0);
  assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);

  const r2 = runCli(['run', '--demo', '--handoff', handoff], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /--handoff is only valid with resume on a live run/);
});

test('handoff oversize, empty, directory and missing files are rejected before launch/mutation', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const marker = path.join(tmp, 'marker.txt');
  const cfg = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 2, maxHandoffBytes: 64 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'handoff task' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };

  const cases = [];
  const big = path.join(tmp, 'big.txt');
  fs.writeFileSync(big, 'h'.repeat(65));
  cases.push([big, /exceeds maxHandoffBytes limit 64/]);
  const empty = path.join(tmp, 'empty.txt');
  fs.writeFileSync(empty, '');
  cases.push([empty, /Handoff file is empty/]);
  const dirPath = path.join(tmp, 'adir');
  fs.mkdirSync(dirPath);
  cases.push([dirPath, /must be a regular file/]);
  cases.push([path.join(tmp, 'missing.txt'), /cannot be read/]);

  for (const [handoffPath, re] of cases) {
    const r = runCli(['resume', '--id', run.id, '--execute', '--handoff', handoffPath], { env });
    assert.equal(r.status, 1, handoffPath + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, re, handoffPath);
    const state = readJson(path.join(run.dir, 'state.json'));
    assert.equal(state.launches, 0);
    assert.equal(state.attempts.length, 0);
    assert.equal(state.results['task-a'].status, 'pending');
    assert.equal(fs.existsSync(marker), false, 'adapter must not launch');
    assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);
    assert.deepEqual(fs.readdirSync(run.dir).filter(f => f.endsWith('.log') || f.includes('.prompt.') || f.startsWith('handoff-')), []);
  }
});

test('21/handoff content is redacted, bounded, recorded and appears in reviewed prompt', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const handoffPath = path.join(tmp, 'handoff.txt');
  const marker = 'REVIEWED_HANDOFF_MARKER_9Q2W';
  fs.writeFileSync(handoffPath, marker + '\ntoken=' + SYNTHETIC_SECRET + '\nend\n', 'utf8');
  const cfg = makeConfig({
    mode: 'echo-stdin',
    params: [],
    limits: { maxLaunches: 2, maxOutputBytes: 16384, maxHandoffBytes: 8192 }
  });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'analyze handoff' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };
  const r = runCli(['resume', '--id', run.id, '--execute', '--handoff', handoffPath], { env });
  assert.equal(r.status, 0, r.stdout + r.stderr);

  const state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.results['task-a'].status, 'completed');
  assert.equal(state.handoffs.length, 1);
  const rec = state.handoffs[0];
  assert.equal(rec.taskId, 'task-a');
  assert.equal(rec.attempt, 1);
  assert.equal(rec.file, 'handoff-task-a-attempt-1.txt');

  const handoffCopyPath = path.join(run.dir, rec.file);
  const handoffCopy = fs.readFileSync(handoffCopyPath, 'utf8');
  assert.ok(handoffCopy.includes(marker));
  assert.ok(handoffCopy.includes(REDACTED_AUTH));
  assert.equal(handoffCopy.includes(SYNTHETIC_SECRET), false);
  assert.equal(rec.bytes, Buffer.byteLength(handoffCopy, 'utf8'));
  assert.equal(rec.sha256, createHash('sha256').update(Buffer.from(handoffCopy, 'utf8')).digest('hex'));

  const promptFile = path.join(run.dir, state.results['task-a'].promptFile);
  const promptText = fs.readFileSync(promptFile, 'utf8');
  assert.ok(promptText.includes(marker));
  assert.ok(promptText.includes(REDACTED_AUTH));
  assert.match(promptText, /<<<REVIEWED-HANDOFF\n/);
  assert.match(promptText, /REVIEWED-HANDOFF>>>/);
  assert.equal(promptText.includes(SYNTHETIC_SECRET), false);

  const log = fs.readFileSync(path.join(run.dir, state.results['task-a'].log), 'utf8');
  assert.ok(log.includes(marker));
  assert.ok(log.includes(REDACTED_AUTH));
  assert.equal(log.includes(SYNTHETIC_SECRET), false);

  const report = runCli(['report', '--id', run.id], { env });
  assert.equal(report.status, 0, report.stderr);
  assert.ok(fs.existsSync(path.join(run.dir, 'REPORT.md')));
  const files = readAllTextFiles(run.dir);
  for (const [name, text] of Object.entries(files)) {
    assert.equal(text.includes(SYNTHETIC_SECRET), false, 'auth secret persisted in ' + name);
    assert.equal(text.includes(SYNTHETIC_OTHER_SECRET), false, 'unrelated secret persisted in ' + name);
  }
});

test('22/default task prompt forwards only dependency status and private log reference', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const dumpFile = path.join(tmp, 'task-two-prompt.txt');
  const cfg = makeConfig({
    mode: 'two-task',
    params: [dumpFile],
    limits: { maxLaunches: 3, maxOutputBytes: 8192 }
  });
  const spec = makeSpec([
    { id: 'task-one', role: 'backend', dependsOn: [], goal: 'TASK_ONE_RAW_MARKER do first' },
    { id: 'task-two', role: 'qa', dependsOn: ['task-one'], goal: 'second task only' }
  ]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };

  const first = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  let state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.results['task-one'].status, 'completed');
  assert.equal(state.results['task-two'].status, 'pending');
  const logOne = fs.readFileSync(path.join(run.dir, state.results['task-one'].log), 'utf8');
  assert.ok(logOne.includes('RAW_PREDECESSOR_OUTPUT_DO_NOT_FORWARD'));
  const stateText = fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8');
  assert.equal(stateText.includes('RAW_PREDECESSOR_OUTPUT_DO_NOT_FORWARD'), false, 'raw predecessor output must not be stored in state');
  const promptTwo = buildPrompt(state, state.tasks.find(x => x.id === 'task-two'));
  assert.equal(promptTwo.includes('RAW_PREDECESSOR_OUTPUT_DO_NOT_FORWARD'), false);
  assert.match(promptTwo, /Dependency task-one \(status: completed\): raw output is private and is not forwarded automatically\./);
  assert.match(promptTwo, /task-one-attempt-1\.log/);

  const second = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.results['task-two'].status, 'completed');
  const dumped = fs.readFileSync(dumpFile, 'utf8');
  assert.equal(dumped.includes('RAW_PREDECESSOR_OUTPUT_DO_NOT_FORWARD'), false, 'raw predecessor output leaked into next prompt');
  assert.equal(dumped.includes('TASK_ONE_RAW_MARKER'), false, 'predecessor goal not leaked into next prompt');
  assert.match(dumped, /raw output is private and is not forwarded automatically\./);
  assert.match(dumped, /task-one-attempt-1\.log/);
});

test('21b. auth secret echoed by adapter is redacted from log, state, prompt and REPORT.md', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const cfg = makeConfig({
    mode: 'leak-secret',
    params: [DEFAULT_AUTH_ENV],
    limits: { maxLaunches: 2, maxOutputBytes: 8192 }
  });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'echo secret for redaction test' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = {
    SWARMKIT_RUNS_DIR: runs,
    [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET,
    AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET
  };
  const r = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.results['task-a'].status, 'completed');
  const log = fs.readFileSync(path.join(run.dir, state.results['task-a'].log), 'utf8');
  assert.ok(log.includes('LEAD ' + REDACTED_AUTH + ' TAIL'));
  assert.ok(log.includes('ERR ' + REDACTED_AUTH));
  assert.equal(log.includes(SYNTHETIC_SECRET), false);

  const report = runCli(['report', '--id', run.id], { env });
  assert.equal(report.status, 0, report.stderr);
  assert.ok(fs.existsSync(path.join(run.dir, 'REPORT.md')));
  const status = runCli(['status', '--id', run.id], { env });
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stdout.includes(SYNTHETIC_SECRET), false);
  assert.equal(status.stdout.includes(SYNTHETIC_OTHER_SECRET), false);
  const files = readAllTextFiles(run.dir);
  assert.ok(files['REPORT.md']);
  for (const [name, text] of Object.entries(files)) {
    assert.equal(text.includes(SYNTHETIC_SECRET), false, 'auth secret persisted in ' + name);
    assert.equal(text.includes(SYNTHETIC_OTHER_SECRET), false, 'unrelated secret persisted in ' + name);
  }
});

test('21c. status, report and REPORT.md redact secret values from legacy state metadata', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const id = 'legacy-redact-1';
  const dir = path.join(runs, id);
  fs.mkdirSync(dir, { recursive: true });
  const cfg = defaultConfig();
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'legacy task' }]);
  const state = {
    id,
    mode: 'demo',
    name: 'Run with ' + SYNTHETIC_SECRET + ' name',
    createdAt: '2026-01-01T00:00:00.000Z',
    config: cfg,
    tasks: spec.tasks,
    launches: 1,
    results: {
      'task-a': {
        status: 'completed', exitCode: 0, signal: null, timedOut: false, truncated: false,
        error: '', elapsedMs: 0, ok: true, log: 'task-a-attempt-1.log'
      }
    }
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2));
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };

  const status = runCli(['status', '--id', id], { env });
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stdout.includes(SYNTHETIC_SECRET), false, 'status stdout leaked secret');
  assert.ok(status.stdout.includes(REDACTED_AUTH), 'status stdout should contain redaction placeholder');
  assert.match(status.stdout, /Spec: Run with .* name/);

  const report = runCli(['report', '--id', id], { env });
  assert.equal(report.status, 0, report.stderr);
  const reportPath = path.join(dir, 'REPORT.md');
  assert.ok(fs.existsSync(reportPath));
  const reportText = fs.readFileSync(reportPath, 'utf8');
  assert.equal(reportText.includes(SYNTHETIC_SECRET), false, 'REPORT.md leaked secret');
  assert.ok(reportText.includes(REDACTED_AUTH), 'REPORT.md should contain redaction placeholder');
  assert.match(reportText, /Spec: Run with .* name/);
});

test('21d. redacted handoff expansion beyond maxHandoffBytes is rejected before launch/mutation', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const marker = path.join(tmp, 'marker.txt');
  const maxBytes = 64;
  const shortSecret = 'VEIL_SECRET_8Q';
  const placeholder = placeholderFor(DEFAULT_AUTH_ENV);
  assert.ok(placeholder.length > shortSecret.length, 'precondition: placeholder must expand this secret');
  const rawContent = shortSecret + 'x'.repeat(maxBytes - shortSecret.length);
  assert.equal(Buffer.byteLength(rawContent, 'utf8'), maxBytes, 'raw handoff must fit the limit before redaction');
  const redactedBytes = Buffer.byteLength(rawContent, 'utf8') - shortSecret.length + placeholder.length;
  assert.ok(redactedBytes > maxBytes, 'precondition: redacted handoff must exceed limit');
  const handoffPath = path.join(tmp, 'handoff.txt');
  fs.writeFileSync(handoffPath, rawContent, 'utf8');

  const cfg = makeConfig({
    mode: 'marker',
    params: [marker],
    limits: { maxLaunches: 2, maxHandoffBytes: maxBytes, maxOutputBytes: 4096 }
  });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'handoff redaction expansion' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: shortSecret };
  const r = runCli(['resume', '--id', run.id, '--execute', '--handoff', handoffPath], { env });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, new RegExp('Redacted handoff size \\d+ bytes exceeds maxHandoffBytes limit ' + maxBytes));
  const state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.launches, 0);
  assert.equal(state.attempts.length, 0);
  assert.equal(state.handoffs.length, 0);
  assert.equal(state.results['task-a'].status, 'pending');
  assert.equal(fs.existsSync(marker), false, 'adapter must not launch');
  assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);
  assert.deepEqual(
    fs.readdirSync(run.dir).filter(f => f.endsWith('.log') || f.includes('.prompt.') || f.startsWith('handoff-')),
    []
  );
});
