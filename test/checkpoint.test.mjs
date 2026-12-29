import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  loadState, saveState, writeManifest, verifyManifest,
  canonicalJson, manifestDigest, immutableFields, sha256Hex
} from '../src/checkpoint.mjs';
import { validateState } from '../src/config.mjs';
import { DEFAULT_AUTH_ENV } from '../src/config.mjs';
import {
  defaultConfig, makeConfig, makeSpec, makeTempDir, createRun, createGitWorkspace,
  runCli, readJson, ADAPTER, SYNTHETIC_SECRET
} from './.fixtures/helpers.mjs';

const ISO = '2026-01-01T00:00:00.000Z';

function pendingRun(t, { live = false, limits = {}, tasks = null } = {}) {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const marker = path.join(tmp, 'adapter-invoked.txt');
  const config = makeConfig({
    mode: 'marker',
    params: [marker],
    limits: { maxLaunches: 2, ...limits }
  });
  const spec = makeSpec(tasks || [{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'do task a' }]);
  const ws = live ? createGitWorkspace(tmp) : null;
  const run = createRun({ runsDir: runs, config, spec, mode: live ? 'live' : 'demo', workspaceInfo: ws });
  return { tmp, runs, marker, config, spec, ws, ...run };
}

function rewriteState(runDir, mutate) {
  const statePath = path.join(runDir, 'state.json');
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  mutate(state);
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  return state;
}

test('manifest is deterministic and verifies for an untampered checkpoint', (t) => {
  const run = pendingRun(t);
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const manifest = readJson(path.join(run.dir, 'manifest.json'));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.digest, manifestDigest(immutableFields(run.state)));
  assert.deepEqual(verifyManifest(run.dir, run.state), {
    present: true,
    verified: true,
    digest: manifestDigest(immutableFields(run.state))
  });
  assert.deepEqual(loadState(run.dir), run.state);
});

test('checkpoint corruption: bad JSON state is rejected', (t) => {
  const run = pendingRun(t);
  fs.writeFileSync(path.join(run.dir, 'state.json'), '{not valid json', 'utf8');
  assert.throws(() => loadState(run.dir), /Invalid run state JSON/);
});

test('checkpoint corruption: invalid state fields are rejected', (t) => {
  const run = pendingRun(t);
  rewriteState(run.dir, s => { s.results['task-a'] = { status: 'strange' }; });
  assert.throws(() => loadState(run.dir), /Invalid result status/);

  const run2 = pendingRun(t);
  rewriteState(run2.dir, s => { s.results['task-a'].unexpectedField = true; });
  assert.throws(() => loadState(run2.dir), /Unknown result field unexpectedField/);

  const run3 = pendingRun(t);
  rewriteState(run3.dir, s => { s.results['task-a'].status = 'completed'; s.results['task-a'].elapsedMs = -1; });
  assert.throws(() => loadState(run3.dir), /Invalid result elapsedMs/);

  const run4 = pendingRun(t);
  rewriteState(run4.dir, s => { s.results['task-a'].status = 'completed'; s.results['task-a'].startedAt = 'yesterday'; });
  assert.throws(() => loadState(run4.dir), /Invalid result startedAt/);

  const run5 = pendingRun(t);
  rewriteState(run5.dir, s => { s.id = 'different-id'; });
  assert.throws(() => loadState(run5.dir), /State id does not match run directory name/);
});

test('checkpoint corruption: missing manifest rejects schemaVersion 1 runs', (t) => {
  const run = pendingRun(t);
  fs.unlinkSync(path.join(run.dir, 'manifest.json'));
  assert.throws(() => loadState(run.dir), /integrity manifest is missing for schemaVersion 1 run/);
});

test('checkpoint corruption: manifest bad JSON, invalid shape and digest mismatch are rejected', (t) => {
  const run1 = pendingRun(t);
  fs.writeFileSync(path.join(run1.dir, 'manifest.json'), '{broken', 'utf8');
  assert.throws(() => loadState(run1.dir), /manifest is corrupt \(invalid JSON\)/);

  const run2 = pendingRun(t);
  fs.writeFileSync(path.join(run2.dir, 'manifest.json'), JSON.stringify({ version: 1, digest: 'not-a-digest' }), 'utf8');
  assert.throws(() => loadState(run2.dir), /manifest is invalid or corrupt/);

  const run3 = pendingRun(t);
  const manifest = readJson(path.join(run3.dir, 'manifest.json'));
  manifest.name = 'tampered manifest name';
  fs.writeFileSync(path.join(run3.dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  assert.throws(() => loadState(run3.dir), /manifest digest mismatch/);

  const run4 = pendingRun(t);
  const m4 = readJson(path.join(run4.dir, 'manifest.json'));
  delete m4.digest;
  fs.writeFileSync(path.join(run4.dir, 'manifest.json'), JSON.stringify(m4));
  assert.throws(() => loadState(run4.dir), /manifest is invalid or corrupt/);
});

test('checkpoint corruption: valid-JSON state tampering is caught by manifest digest', (t) => {
  const cases = [
    ['name', s => { s.name = 'changed'; }, /does not match integrity manifest/],
    ['config limit', s => { s.config.limits.maxLaunches = 8; }, /does not match integrity manifest/],
    ['config adapter', s => { s.config.adapter.command = 'evil-command'; }, /does not match integrity manifest/],
    ['tasks', s => { s.tasks[0].goal = 'tampered goal'; }, /does not match integrity manifest/]
  ];
  for (const [label, mutate, re] of cases) {
    const run = pendingRun(t);
    rewriteState(run.dir, mutate);
    assert.throws(() => loadState(run.dir), re, label);
  }
});

test('path traversal log/prompt names are rejected in results and attempts', (t) => {
  for (const badName of ['../evil.log', '..\\evil.log', 'sub/dir.log', 'a/../b.log', '.', '..']) {
    const run = pendingRun(t);
    rewriteState(run.dir, s => { s.results['task-a'].log = badName; });
    assert.throws(() => loadState(run.dir), /Invalid result log/, 'result log ' + badName);
  }
  const runPrompt = pendingRun(t);
  rewriteState(runPrompt.dir, s => { s.results['task-a'].promptFile = '..\\prompt.txt'; });
  assert.throws(() => loadState(runPrompt.dir), /Invalid result promptFile/);

  const runAttempt = pendingRun(t);
  const base = readJson(path.join(runAttempt.dir, 'state.json'));
  base.launches = 1;
  base.results['task-a'] = {
    status: 'failed', attempt: 1, startedAt: ISO, log: 'task-a-attempt-1.log',
    promptFile: 'task-a-attempt-1.prompt.txt'
  };
  base.attempts = [{
    taskId: 'task-a', attempt: 1, status: 'failed', startedAt: ISO, finishedAt: null,
    exitCode: null, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: null,
    log: '../escape.log', promptFile: 'task-a-attempt-1.prompt.txt'
  }];
  fs.writeFileSync(path.join(runAttempt.dir, 'state.json'), JSON.stringify(base, null, 2));
  assert.throws(() => loadState(runAttempt.dir), /Invalid attempt log/);

  const runHandoffFile = pendingRun(t);
  const hs = readJson(path.join(runHandoffFile.dir, 'state.json'));
  hs.launches = 1;
  hs.attempts = [{
    taskId: 'task-a', attempt: 1, status: 'completed', startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 1,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  }];
  hs.results['task-a'] = { status: 'completed', attempt: 1, log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt' };
  hs.handoffs = [{ taskId: 'task-a', attempt: 1, bytes: 3, sha256: 'a'.repeat(64), file: '..\\handoff.txt', createdAt: ISO }];
  fs.writeFileSync(path.join(runHandoffFile.dir, 'state.json'), JSON.stringify(hs, null, 2));
  assert.throws(() => loadState(runHandoffFile.dir), /Invalid handoff file/);
});

test('attempts array consistency is validated for schemaVersion 1', (t) => {
  const run = pendingRun(t);
  const state = readJson(path.join(run.dir, 'state.json'));

  const missingArray = structuredClone(state);
  delete missingArray.attempts;
  assert.throws(() => validateState(missingArray, run.dir), /requires an attempts array/);

  const wrongCount = structuredClone(state);
  wrongCount.launches = 1;
  assert.throws(() => validateState(wrongCount, run.dir), /Attempts count must equal launches/);

  const rec = {
    taskId: 'task-a', attempt: 1, status: 'completed', startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 1,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  };
  const dup = structuredClone(state);
  dup.launches = 2;
  dup.attempts = [rec, { ...rec }];
  assert.throws(() => validateState(dup, run.dir), /Duplicate attempt number 1/);

  const badAttemptNum = structuredClone(state);
  badAttemptNum.launches = 1;
  badAttemptNum.attempts = [{ ...rec, attempt: 2 }];
  assert.throws(() => validateState(badAttemptNum, run.dir), /Invalid attempt number/);

  const badAttemptField = structuredClone(state);
  badAttemptField.launches = 1;
  badAttemptField.attempts = [{ ...rec, extra: true }];
  assert.throws(() => validateState(badAttemptField, run.dir), /Unknown attempt field extra/);

  const tooManyLaunches = structuredClone(state);
  tooManyLaunches.launches = tooManyLaunches.config.limits.maxLaunches + 1;
  assert.throws(() => validateState(tooManyLaunches, run.dir), /Invalid launches counter/);

  const oldSchema = structuredClone(state);
  oldSchema.schemaVersion = 2;
  assert.throws(() => validateState(oldSchema, run.dir), /Unsupported state schemaVersion/);
});

test('handoff metadata validation rejects invalid entries', (t) => {
  const run = pendingRun(t);
  const state = readJson(path.join(run.dir, 'state.json'));
  state.launches = 1;
  state.attempts = [{
    taskId: 'task-a', attempt: 1, status: 'completed', startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 1,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  }];
  state.results['task-a'] = {
    status: 'completed', attempt: 1, startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 1, ok: true,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  };
  const good = { taskId: 'task-a', attempt: 1, bytes: 3, sha256: 'a'.repeat(64), file: 'handoff-task-a-attempt-1.txt', createdAt: ISO };
  state.handoffs = [good];
  assert.equal(validateState(state, run.dir).handoffs.length, 1);

  const mutations = [
    ['bytes zero', h => { h.bytes = 0; }, /Invalid handoff bytes/],
    ['bytes float', h => { h.bytes = 1.5; }, /Invalid handoff bytes/],
    ['sha bad', h => { h.sha256 = 'xyz'; }, /Invalid handoff sha256/],
    ['file traversal slash', h => { h.file = '../h.txt'; }, /Invalid handoff file/],
    ['file traversal backslash', h => { h.file = '..\\h.txt'; }, /Invalid handoff file/],
    ['attempt out of range', h => { h.attempt = 2; }, /Invalid handoff attempt/],
    ['unknown task', h => { h.taskId = 'nope'; }, /Invalid handoff taskId/],
    ['bad createdAt', h => { h.createdAt = 'not-a-time'; }, /Invalid handoff createdAt/],
    ['unknown field', h => { h.extra = true; }, /Unknown handoff field/]
  ];
  for (const [label, mutate, re] of mutations) {
    const copy = structuredClone(state);
    mutate(copy.handoffs[0]);
    assert.throws(() => validateState(copy, run.dir), re, label);
  }
  const notArray = structuredClone(state);
  notArray.handoffs = {};
  assert.throws(() => validateState(notArray, run.dir), /Invalid handoffs metadata/, 'not array');
});

test('schemaVersion 1 without manifest is rejected by loadState and CLI status', (t) => {
  const run = pendingRun(t, { live: false });
  fs.unlinkSync(path.join(run.dir, 'manifest.json'));
  const r = runCli(['status', '--id', run.id], { env: { SWARMKIT_RUNS_DIR: run.runs } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /manifest is missing for schemaVersion 1 run/);
});

test('legacy Sprint 0-style state is readable for status and report', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const id = 'legacy-run-1';
  const dir = path.join(runs, id);
  fs.mkdirSync(dir, { recursive: true });
  const cfg = defaultConfig();
  const spec = makeSpec([{ id: 'architecture', role: 'architect', dependsOn: [], goal: 'Legacy demo task' }]);
  const state = {
    schemaVersion: undefined,
    id,
    mode: 'demo',
    name: 'Legacy demo',
    createdAt: ISO,
    config: cfg,
    tasks: spec.tasks,
    launches: 1,
    results: {
      architecture: {
        status: 'completed', exitCode: 0, signal: null, timedOut: false, truncated: false,
        error: '', elapsedMs: 0, ok: true, log: 'architecture-attempt-1.log',
        preview: 'LEGACY_RAW_PREVIEW_VALUE'
      }
    }
  };
  delete state.schemaVersion;
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2));
  // No manifest.json and no attempts array: legacy compatibility path.
  assert.deepEqual(verifyManifest(dir, state), { present: false, verified: false, digest: null });
  const status = runCli(['status', '--id', id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /# SwarmKit run legacy-run-1/);
  assert.match(status.stdout, /- architecture \(architect\): completed/);
  const report = runCli(['report', '--id', id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(report.status, 0, report.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'REPORT.md')));
  assert.match(fs.readFileSync(path.join(dir, 'REPORT.md'), 'utf8'), /Mode: demo/);
});

test('legacy run without manifest cannot execute additional work', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const id = 'legacy-pending-1';
  const dir = path.join(runs, id);
  fs.mkdirSync(dir, { recursive: true });
  const cfg = defaultConfig();
  const task = { id: 'architecture', role: 'architect', dependsOn: [], goal: 'Legacy pending task' };
  const state = {
    id, mode: 'demo', name: 'Legacy pending', createdAt: ISO, config: cfg,
    tasks: [task], launches: 0, results: { architecture: { status: 'pending' } }
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2));
  const r = runCli(['resume', '--id', id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Legacy run without an integrity manifest cannot execute additional work/);
  assert.equal(fs.existsSync(path.join(dir, 'active.lock')), false);
  assert.equal(readJson(path.join(dir, 'state.json')).launches, 0);
});

test('live state validation rejects relative workspace, protected branch and missing baseCommit', (t) => {
  const run = pendingRun(t, { live: true });
  const state = readJson(path.join(run.dir, 'state.json'));
  const relative = structuredClone(state);
  relative.workspace = 'relative/path';
  assert.throws(() => validateState(relative, run.dir), /Live run requires an absolute workspace path/);
  for (const protectedBranch of ['main', 'Main', 'MASTER', 'mAiN']) {
    const branch = structuredClone(state);
    branch.branch = protectedBranch;
    assert.throws(() => validateState(branch, run.dir), /dedicated branch/, protectedBranch);
  }
  const base = structuredClone(state);
  base.baseCommit = ' ';
  assert.throws(() => validateState(base, run.dir), /Live run requires a baseCommit/);
});

test('unsafe checkpoint tampering is rejected before execution (manifest mismatch)', (t) => {
  const cases = [
    ['adapter', s => { s.config.adapter.command = '/definitely/not/run'; }, /does not match integrity manifest/],
    ['workspace', (s, ctx) => { s.workspace = path.resolve(ctx.tmp, 'other-workspace'); }, /does not match integrity manifest/],
    ['limits', s => { s.config.limits.maxLaunches = 4; }, /does not match integrity manifest/],
    ['tasks', s => { s.tasks[0].goal = 'changed goal'; }, /does not match integrity manifest/]
  ];
  for (const [label, mutate, re] of cases) {
    const ctx = pendingRun(t, { live: true });
    rewriteState(ctx.dir, s => mutate(s, ctx));
    const r = runCli(['resume', '--id', ctx.id, '--execute'], {
      env: { SWARMKIT_RUNS_DIR: ctx.runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET }
    });
    assert.equal(r.status, 1, label + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, re, label);
    assert.equal(fs.existsSync(ctx.marker), false, label + ' adapter must not run');
    assert.equal(readJson(path.join(ctx.dir, 'state.json')).launches, 0, label + ' launches unchanged');
    assert.equal(fs.existsSync(path.join(ctx.dir, 'active.lock')), false, label + ' lock released');
    assert.deepEqual(fs.readdirSync(ctx.dir).filter(f => f.endsWith('.log') || f.includes('.prompt.')), [], label + ' no evidence files');
  }
});

test('unsafe checkpoint config is rejected before execution even if manifest is recomputed', (t) => {
  const cases = [
    ['adapter.env', s => { s.config.adapter.env = { INJECTED: 'value' }; }, /adapter\.env is not allowed/],
    ['limits', s => { s.config.limits.maxLaunches = 9999; }, /Invalid limit: maxLaunches/],
    ['tasks', s => { s.tasks[0].dependsOn = ['missing-task']; }, /Unknown task dependency: missing-task/],
    ['workspace', s => { s.workspace = 'relative/evil'; }, /Live run requires an absolute workspace path/]
  ];
  for (const [label, mutate, re] of cases) {
    const ctx = pendingRun(t, { live: true });
    const tampered = rewriteState(ctx.dir, mutate);
    writeManifest(ctx.dir, tampered);
    const r = runCli(['resume', '--id', ctx.id, '--execute'], {
      env: { SWARMKIT_RUNS_DIR: ctx.runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET }
    });
    assert.equal(r.status, 1, label + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, re, label);
    assert.equal(fs.existsSync(ctx.marker), false, label + ' adapter must not run');
    assert.equal(fs.existsSync(path.join(ctx.dir, 'active.lock')), false, label + ' lock released');
  }
});

function runWithHandoffRecord(t) {
  const run = pendingRun(t);
  const statePath = path.join(run.dir, 'state.json');
  const handoffFile = 'handoff-task-a-attempt-1.txt';
  const handoffPath = path.join(run.dir, handoffFile);
  const handoffContent = Buffer.from('reviewed handoff content for integrity\n', 'utf8');
  fs.writeFileSync(handoffPath, handoffContent);
  const state = readJson(statePath);
  state.launches = 1;
  state.results['task-a'] = {
    status: 'completed', attempt: 1, startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0, ok: true,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  };
  state.attempts = [{
    taskId: 'task-a', attempt: 1, status: 'completed', startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  }];
  state.handoffs = [{
    taskId: 'task-a', attempt: 1, bytes: handoffContent.length,
    sha256: createHash('sha256').update(handoffContent).digest('hex'),
    file: handoffFile, createdAt: ISO
  }];
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  writeManifest(run.dir, state);
  return { ...run, statePath, handoffPath, handoffContent, handoffFile };
}

test('handoff evidence tamper is rejected by loadState (missing, changed, size, non-file)', (t) => {
  const intact = runWithHandoffRecord(t);
  assert.equal(loadState(intact.dir).handoffs.length, 1);

  const cases = [
    ['missing handoff file', (ctx) => { fs.unlinkSync(ctx.handoffPath); }, /Handoff integrity check failed for handoff-task-a-attempt-1\.txt: .*ENOENT/],
    ['changed content same size', (ctx) => {
      const changed = Buffer.from(ctx.handoffContent);
      changed[0] = changed[0] === 0x72 ? 0x52 : 0x72;
      assert.equal(changed.length, ctx.handoffContent.length);
      assert.notDeepEqual(changed, ctx.handoffContent);
      fs.writeFileSync(ctx.handoffPath, changed);
    }, /Handoff integrity check failed for handoff-task-a-attempt-1\.txt: sha256 mismatch/],
    ['changed size', (ctx) => {
      fs.writeFileSync(ctx.handoffPath, Buffer.concat([ctx.handoffContent, Buffer.from('extra')]));
    }, /Handoff integrity check failed for handoff-task-a-attempt-1\.txt: size .* does not match recorded/],
    ['non-regular file', (ctx) => {
      fs.unlinkSync(ctx.handoffPath);
      fs.mkdirSync(ctx.handoffPath);
    }, /Handoff integrity check failed for handoff-task-a-attempt-1\.txt: not a regular file/]
  ];
  for (const [label, mutate, re] of cases) {
    const ctx = runWithHandoffRecord(t);
    mutate(ctx);
    assert.throws(() => loadState(ctx.dir), re, label);
  }
});

test('removing schemaVersion from a schemaVersion 1 state is rejected by the manifest', (t) => {
  const run = pendingRun(t);
  rewriteState(run.dir, s => { delete s.schemaVersion; });
  assert.throws(() => loadState(run.dir), /does not match integrity manifest/);
  const r = runCli(['status', '--id', run.id], { env: { SWARMKIT_RUNS_DIR: run.runs } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not match integrity manifest/);
});

test('cycle-0 manifest without schemaVersion verifies and migrates atomically', (t) => {
  const run = pendingRun(t);
  const statePath = path.join(run.dir, 'state.json');
  const state = readJson(statePath);
  assert.equal(state.schemaVersion, 1);
  const legacyFields = immutableFields(state);
  delete legacyFields.schemaVersion;
  const legacyDigest = manifestDigest(legacyFields);
  const legacyManifest = { version: 1, ...legacyFields, digest: legacyDigest };
  const manifestPath = path.join(run.dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(legacyManifest, null, 2) + '\n');

  const loaded = loadState(run.dir);
  assert.deepEqual(loaded, state);
  assert.equal(loaded.schemaVersion, 1);

  const migratedRaw = fs.readFileSync(manifestPath, 'utf8');
  const migrated = JSON.parse(migratedRaw);
  assert.equal(migrated.version, 1);
  assert.equal(migrated.schemaVersion, 1);
  assert.equal(Object.hasOwn(legacyManifest, 'schemaVersion'), false);
  assert.notEqual(migrated.digest, legacyDigest);
  assert.equal(migrated.digest, manifestDigest(immutableFields(state)));
  assert.deepEqual(fs.readdirSync(run.dir).filter(n => n.includes('.tmp')), []);

  const again = loadState(run.dir);
  assert.deepEqual(again, state);
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), migratedRaw, 'migration should be stable after first load');
});

test('legacy manifest without schemaVersion rejects missing or invalid state.schemaVersion', (t) => {
  // Missing state.schemaVersion with otherwise-matching legacy manifest.
  const runMissing = pendingRun(t);
  rewriteState(runMissing.dir, s => { delete s.schemaVersion; });
  const stateMissing = readJson(path.join(runMissing.dir, 'state.json'));
  const fieldsMissing = immutableFields(stateMissing);
  delete fieldsMissing.schemaVersion;
  fs.writeFileSync(
    path.join(runMissing.dir, 'manifest.json'),
    JSON.stringify({ version: 1, ...fieldsMissing, digest: manifestDigest(fieldsMissing) }, null, 2) + '\n'
  );
  assert.throws(
    () => loadState(runMissing.dir),
    /legacy manifest without schemaVersion but state\.schemaVersion is missing or unsupported/
  );

  // Unsupported/invalid state.schemaVersion (e.g. 2) with a legacy manifest.
  const runInvalid = pendingRun(t);
  rewriteState(runInvalid.dir, s => { s.schemaVersion = 2; });
  const stateInvalid = readJson(path.join(runInvalid.dir, 'state.json'));
  const fieldsInvalid = immutableFields(stateInvalid);
  delete fieldsInvalid.schemaVersion;
  fs.writeFileSync(
    path.join(runInvalid.dir, 'manifest.json'),
    JSON.stringify({ version: 1, ...fieldsInvalid, digest: manifestDigest(fieldsInvalid) }, null, 2) + '\n'
  );
  assert.throws(() => loadState(runInvalid.dir), /Unsupported state schemaVersion: 2/);
});

test('C3 validateState rejects inconsistent completed/running/pending/attempt states', (t) => {
  const baseRun = pendingRun(t, {
    limits: { maxLaunches: 4 },
    tasks: [
      { id: 'task-a', role: 'backend', dependsOn: [], goal: 'do task a' },
      { id: 'task-b', role: 'qa', dependsOn: ['task-a'], goal: 'do task b' }
    ]
  });
  const base = readJson(path.join(baseRun.dir, 'state.json'));
  const goodAttempt = (taskId, n, overrides = {}) => ({
    taskId, attempt: n, status: 'completed',
    startedAt: ISO, finishedAt: ISO, exitCode: 0, signal: null,
    timedOut: false, truncated: false, error: '', elapsedMs: 1,
    log: taskId + '-attempt-' + n + '.log',
    promptFile: taskId + '-attempt-' + n + '.prompt.txt',
    ...overrides
  });
  const goodResult = (taskId, n, overrides = {}) => ({
    status: 'completed', attempt: n, startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 1, ok: true,
    log: taskId + '-attempt-' + n + '.log',
    promptFile: taskId + '-attempt-' + n + '.prompt.txt',
    ...overrides
  });

  const cases = [
    ['completed with launches 0', s => { s.results['task-a'] = { status: 'completed' }; }, /no attempt record|Invalid result/],
    ['completed with failed attempt', s => {
      s.launches = 1;
      s.attempts = [goodAttempt('task-a', 1, { status: 'failed', exitCode: 1 })];
      s.results['task-a'] = goodResult('task-a', 1, { status: 'failed', ok: false, exitCode: 1 });
      s.results['task-a'].status = 'completed'; s.results['task-a'].ok = true; s.attempts[0].status = 'completed';
    }, /Completed attempt record|inconsistent with success/],
    ['completed with non-zero exitCode attempt', s => {
      s.launches = 1;
      s.attempts = [goodAttempt('task-a', 1, { exitCode: 2 })];
      s.results['task-a'] = goodResult('task-a', 1, { exitCode: 2 });
    }, /inconsistent with success|does not match latest attempt/],
    ['completed with timedOut attempt', s => {
      s.launches = 1;
      s.attempts = [goodAttempt('task-a', 1, { timedOut: true })];
      s.results['task-a'] = goodResult('task-a', 1, { timedOut: true });
    }, /inconsistent with success/],
    ['completed with truncated attempt', s => {
      s.launches = 1;
      s.attempts = [goodAttempt('task-a', 1, { truncated: true })];
      s.results['task-a'] = goodResult('task-a', 1, { truncated: true });
    }, /inconsistent with success/],
    ['result/attempt log mismatch', s => {
      s.launches = 1;
      s.attempts = [goodAttempt('task-a', 1)];
      s.results['task-a'] = goodResult('task-a', 1, { log: 'other-attempt-1.log' });
    }, /Result log does not match|must equal derived name/],
    ['pending with evidence log', s => { s.results['task-a'] = { status: 'pending', log: 'task-a-attempt-1.log' }; }, /Pending result .* must not contain/],
    ['duplicate running', s => {
      s.launches = 2;
      s.attempts = [
        goodAttempt('task-a', 1, { status: 'running', finishedAt: null, exitCode: null, elapsedMs: null }),
        goodAttempt('task-a', 2, { status: 'running', finishedAt: null, exitCode: null, elapsedMs: null })
      ];
      s.results['task-a'] = {
        status: 'running', attempt: 2, startedAt: ISO,
        log: 'task-a-attempt-2.log', promptFile: 'task-a-attempt-2.prompt.txt'
      };
    }, /latest attempt|At most one attempt may be running/],
    ['running not latest', s => {
      s.launches = 2;
      s.attempts = [
        goodAttempt('task-a', 1, { status: 'running', finishedAt: null, exitCode: null, elapsedMs: null }),
        goodAttempt('task-a', 2, { status: 'failed', exitCode: 1 })
      ];
      s.results['task-a'] = goodResult('task-a', 2, { status: 'failed', ok: false, exitCode: 1 });
    }, /Running attempt record .* must be the latest attempt/],
    ['skipped task order', s => {
      s.launches = 1;
      s.attempts = [goodAttempt('task-b', 1)];
      s.results['task-b'] = goodResult('task-b', 1);
    }, /Attempt records must follow task ordering|earlier task|completed dependency/],
    ['dependency not completed', s => {
      s.launches = 2;
      s.attempts = [goodAttempt('task-a', 1), goodAttempt('task-b', 2)];
      s.results['task-a'] = goodResult('task-a', 1, { status: 'failed', ok: false, exitCode: 1 });
      s.attempts[0].status = 'failed'; s.attempts[0].exitCode = 1;
      s.results['task-b'] = goodResult('task-b', 2);
    }, /completed dependency|Completed task|before earlier task/],
    ['handoff to nonexistent attempt', s => {
      s.launches = 1;
      s.attempts = [goodAttempt('task-a', 1)];
      s.results['task-a'] = goodResult('task-a', 1);
      s.handoffs = [{ taskId: 'task-b', attempt: 1, bytes: 3, sha256: 'a'.repeat(64), file: 'handoff-task-b-attempt-1.txt', createdAt: ISO }];
    }, /handoff|Handoff metadata .* references a nonexistent attempt/]
  ];
  for (const [label, mutate, re] of cases) {
    const s = structuredClone(base);
    mutate(s);
    assert.throws(() => validateState(s, baseRun.dir), re, label);
  }
});

test('C3 completed with launches 0 and malicious newline log are rejected by CLI status/report/resume', (t) => {
  const run = pendingRun(t);
  const statePath = path.join(run.dir, 'state.json');
  const state = readJson(statePath);
  state.results['task-a'] = { status: 'completed' };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  writeManifest(run.dir, state);
  for (const cmd of ['status', 'report', 'resume']) {
    const r = runCli([cmd, '--id', run.id], { env: { SWARMKIT_RUNS_DIR: run.runs } });
    assert.equal(r.status, 1, cmd + ': ' + r.stdout + r.stderr);
    assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);
  }

  const run2 = pendingRun(t);
  const state2 = readJson(path.join(run2.dir, 'state.json'));
  state2.results['task-a'] = { status: 'completed', attempt: 1, log: 'a\nSYNTHETIC_INSTRUCTION', promptFile: 'task-a-attempt-1.prompt.txt' };
  fs.writeFileSync(path.join(run2.dir, 'state.json'), JSON.stringify(state2, null, 2) + '\n');
  const r2 = runCli(['status', '--id', run2.id], { env: { SWARMKIT_RUNS_DIR: run2.runs } });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /Invalid result log|Invalid result/);
  assert.equal(r2.stderr.includes('SYNTHETIC_INSTRUCTION'), false);
});

test('C3 legacy consistency rejects non-pending count or attempt exceeding launches', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const id = 'legacy-count-1';
  const dir = path.join(runs, id);
  fs.mkdirSync(dir, { recursive: true });
  const cfg = defaultConfig();
  const base = {
    id,
    mode: 'demo',
    name: 'Legacy count',
    createdAt: ISO,
    config: cfg,
    tasks: [
      { id: 'a', role: 'backend', dependsOn: [], goal: 'a' },
      { id: 'b', role: 'backend', dependsOn: ['a'], goal: 'b' }
    ],
    launches: 1,
    results: {
      a: { status: 'completed', exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0, ok: true, log: 'a-attempt-1.log' },
      b: { status: 'pending' }
    }
  };
  assert.equal(validateState(structuredClone(base), dir).launches, 1);
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(base, null, 2) + '\n');
  const ok = runCli(['status', '--id', id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  const tooMany = structuredClone(base);
  tooMany.results.b = { status: 'completed', exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0, ok: true, log: 'b-attempt-1.log' };
  assert.throws(() => validateState(tooMany, dir), /Legacy non-pending result count 2 exceeds launches 1/);

  const badAttempt = structuredClone(base);
  badAttempt.results.a.attempt = 2;
  assert.throws(() => validateState(badAttempt, dir), /Invalid result attempt for task a/);
});

test('C3 validateState rejects interrupted/cleanup contradictions and attempts after terminal success', (t) => {
  const run = pendingRun(t, {
    limits: { maxLaunches: 4 },
    tasks: [
      { id: 'task-a', role: 'backend', dependsOn: [], goal: 'do task a' },
      { id: 'task-b', role: 'qa', dependsOn: ['task-a'], goal: 'do task b' }
    ]
  });
  const base = readJson(path.join(run.dir, 'state.json'));
  const goodAttempt = (taskId, n, overrides = {}) => ({
    taskId, attempt: n, status: 'completed',
    startedAt: ISO, finishedAt: ISO, exitCode: 0, signal: null,
    timedOut: false, truncated: false, error: '', elapsedMs: 1,
    log: taskId + '-attempt-' + n + '.log',
    promptFile: taskId + '-attempt-' + n + '.prompt.txt',
    ...overrides
  });
  const goodResult = (taskId, n, overrides = {}) => ({
    status: 'completed', attempt: n, startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 1, ok: true,
    log: taskId + '-attempt-' + n + '.log',
    promptFile: taskId + '-attempt-' + n + '.prompt.txt',
    ...overrides
  });
  const singleCompleted = (attemptOverrides = {}, resultOverrides = {}) => {
    const s = structuredClone(base);
    s.launches = 1;
    s.attempts = [goodAttempt('task-a', 1, attemptOverrides)];
    s.results['task-a'] = goodResult('task-a', 1, resultOverrides);
    return s;
  };

  assert.equal(validateState(singleCompleted(), run.dir).launches, 1, 'baseline completed state remains valid');

  const cases = [
    ['completed result interrupted true (attempt also true)', singleCompleted({ interrupted: true }, { interrupted: true }), /interrupted|inconsistent with success/],
    ['completed result interrupted true (attempt field absent)', singleCompleted({}, { interrupted: true }), /interrupted/],
    ['completed result cleanup attempted but unconfirmed', singleCompleted({}, { cleanup: { attempted: true, confirmed: false, descendantsUnverified: true, method: 'posix-process-group-sigkill', error: '', note: '' } }), /unconfirmed cleanup/],
    ['completed result cleanup descendantsUnverified unconfirmed', singleCompleted({}, { cleanup: { attempted: false, confirmed: false, descendantsUnverified: true, method: null, error: '', note: '' } }), /unconfirmed cleanup/],
    ['completed result cleanup confirmed without attempt', singleCompleted({}, { cleanup: { attempted: false, confirmed: true, descendantsUnverified: false, method: null, error: '', note: '' } }), /contradictory/],
    ['completed result cleanup confirmed with descendantsUnverified', singleCompleted({}, { cleanup: { attempted: true, confirmed: true, descendantsUnverified: true, method: 'posix-process-group-sigkill', error: '', note: '' } }), /contradictory/],
    ['failed attempt interrupted mismatch with result false', (() => {
      const s = structuredClone(base);
      s.launches = 1;
      s.attempts = [goodAttempt('task-a', 1, { status: 'failed', exitCode: 1, interrupted: true })];
      s.results['task-a'] = goodResult('task-a', 1, { status: 'failed', ok: false, exitCode: 1, interrupted: false });
      return s;
    })(), /Result interrupted does not match/],
    ['attempt after successful terminal attempt same task', (() => {
      const s = structuredClone(base);
      s.launches = 2;
      s.attempts = [
        goodAttempt('task-a', 1),
        goodAttempt('task-a', 2, { status: 'failed', exitCode: 1 })
      ];
      s.results['task-a'] = goodResult('task-a', 2, { status: 'failed', ok: false, exitCode: 1 });
      return s;
    })(), /occurs after a successful terminal attempt/],
    ['A success then A fail then B fail dependency history', (() => {
      const s = structuredClone(base);
      s.launches = 3;
      s.attempts = [
        goodAttempt('task-a', 1),
        goodAttempt('task-a', 2, { status: 'failed', exitCode: 1 }),
        goodAttempt('task-b', 3, { status: 'failed', exitCode: 1 })
      ];
      s.results['task-a'] = goodResult('task-a', 2, { status: 'failed', ok: false, exitCode: 1 });
      s.results['task-b'] = goodResult('task-b', 3, { status: 'failed', ok: false, exitCode: 1 });
      return s;
    })(), /occurs after a successful terminal attempt|before earlier task|dependency/]
  ];
  for (const [label, state, re] of cases) {
    assert.throws(() => validateState(state, run.dir), re, label);
  }

  // Historical failed interrupted result without attempt.interrupted remains readable.
  const legacyInterrupted = structuredClone(base);
  legacyInterrupted.launches = 1;
  legacyInterrupted.attempts = [goodAttempt('task-a', 1, { status: 'failed', exitCode: 130 })];
  legacyInterrupted.results['task-a'] = goodResult('task-a', 1, {
    status: 'failed', ok: false, exitCode: 130, interrupted: true,
    cleanup: { attempted: false, confirmed: false, descendantsUnverified: false, method: null, error: '', note: '' }
  });
  assert.equal(validateState(legacyInterrupted, run.dir).launches, 1);

  // Candidate validation before persistence: invalid candidate is not written or revision-bumped.
  const statePath = path.join(run.dir, 'state.json');
  const beforeRaw = fs.readFileSync(statePath, 'utf8');
  const beforeRevision = readJson(statePath).revision;
  const badCandidate = singleCompleted({}, { cleanup: { attempted: true, confirmed: false, descendantsUnverified: true, method: null, error: '', note: '' } });
  assert.throws(() => saveState(run.dir, badCandidate), /unconfirmed cleanup/);
  assert.equal(fs.readFileSync(statePath, 'utf8'), beforeRaw, 'invalid candidate must not modify state.json');
  assert.equal(badCandidate.revision, beforeRevision, 'invalid candidate must not bump revision');
});

test('C3 contradictory completed checkpoint is rejected by status, report and resume without mutation or launch', (t) => {
  for (const variant of ['interrupted', 'cleanup']) {
    const tmp = makeTempDir(t);
    const runs = path.join(tmp, 'runs');
    const env = { SWARMKIT_RUNS_DIR: runs };
    const marker = path.join(tmp, 'adapter-invoked.txt');
    const cfg = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 4 } });
    const spec = makeSpec([
      { id: 'task-a', role: 'backend', dependsOn: [], goal: 'first' },
      { id: 'task-b', role: 'qa', dependsOn: ['task-a'], goal: 'second' }
    ]);
    const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
    const first = runCli(['resume', '--id', run.id], { env });
    assert.equal(first.status, 0, first.stdout + first.stderr);
    const statePath = path.join(run.dir, 'state.json');
    const state = readJson(statePath);
    assert.equal(state.results['task-a'].status, 'completed');
    const revisionBefore = state.revision;
    if (variant === 'interrupted') {
      state.results['task-a'].interrupted = true;
    } else {
      state.results['task-a'].cleanup = {
        attempted: true, method: 'posix-process-group-sigkill', confirmed: false,
        error: '', note: '', descendantsUnverified: true
      };
    }
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
    const rawBefore = fs.readFileSync(statePath, 'utf8');
    const namesBefore = fs.readdirSync(run.dir).sort();
    for (const cmd of ['status', 'report', 'resume']) {
      const r = runCli([cmd, '--id', run.id], { env });
      assert.equal(r.status, 1, variant + ' ' + cmd + ': ' + r.stdout + r.stderr);
      assert.match(r.stderr, /interrupted|cleanup/i, variant + ' ' + cmd);
      assert.equal(fs.readFileSync(statePath, 'utf8'), rawBefore, variant + ' ' + cmd + ' must not modify state');
      assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false, variant + ' ' + cmd + ' must not leave lock');
      assert.equal(fs.existsSync(path.join(run.dir, 'REPORT.md')), false, variant + ' ' + cmd + ' must not write report');
      assert.deepEqual(fs.readdirSync(run.dir).sort(), namesBefore, variant + ' ' + cmd + ' must not create attempt evidence');
      const after = readJson(statePath);
      assert.equal(after.revision, revisionBefore, variant + ' ' + cmd + ' must not increment revision');
      assert.equal(after.launches, 1, variant + ' ' + cmd + ' must not increment launches');
      assert.equal(marker, marker);
      assert.equal(fs.existsSync(marker), false, variant + ' ' + cmd + ' must not spawn adapter');
    }
  }
});
