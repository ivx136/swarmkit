import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadState, writeManifest } from '../src/checkpoint.mjs';
import { validateLockMetadata } from '../src/lock.mjs';
import { DEFAULT_AUTH_ENV } from '../src/config.mjs';
import {
  defaultConfig, makeConfig, makeSpec, makeTempDir, createRun, createGitWorkspace,
  runCli, readJson, listFiles, ADAPTER, SYNTHETIC_SECRET, REPO_ROOT, isAlive, waitFor
} from './.fixtures/helpers.mjs';

const ISO = '2026-01-01T00:00:00.000Z';

test('6. offline demo completes all tasks with deterministic mock artifacts', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const r = runCli(['run', '--demo'], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const m = r.stdout.match(/Run ID: ([A-Za-z0-9_-]+)/);
  assert.ok(m, 'Run ID line expected: ' + r.stdout);
  const id = m[1];
  const dir = path.join(runs, id);
  const state = readJson(path.join(dir, 'state.json'));
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.mode, 'demo');
  assert.equal(state.id, id);
  assert.equal(state.tasks.length, 4);
  assert.equal(state.launches, 4);
  assert.equal(state.attempts.length, 4);
  assert.equal(state.handoffs.length, 0);
  assert.equal(state.name, 'Local coding workflow demonstration');
  assert.ok(fs.existsSync(path.join(dir, 'manifest.json')));
  for (const task of state.tasks) {
    const res = state.results[task.id];
    assert.equal(res.status, 'completed', task.id);
    assert.equal(res.exitCode, 0, task.id);
    assert.equal(res.signal, null, task.id);
    assert.equal(res.timedOut, false, task.id);
    assert.equal(res.truncated, false, task.id);
    assert.equal(res.error, '', task.id);
    assert.equal(res.ok, true, task.id);
    assert.equal(res.elapsedMs, 0, task.id);
    const log = fs.readFileSync(path.join(dir, res.log), 'utf8');
    assert.ok(log.includes('OFFLINE MOCK: ' + task.id + ' (' + task.role + ')'), task.id);
    assert.ok(fs.existsSync(path.join(dir, res.promptFile)), task.id);
  }
  assert.equal(state.attempts.every(a => a.status === 'completed' && a.taskId), true);
  assert.deepEqual(loadState(dir), state);

  const status = runCli(['status', '--id', id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, new RegExp('# SwarmKit run ' + id));
  assert.match(status.stdout, /Launches: 4\/8/);

  const report = runCli(['report', '--id', id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(report.status, 0, report.stderr);
  const reportText = fs.readFileSync(path.join(dir, 'REPORT.md'), 'utf8');
  assert.match(reportText, /Mode: demo/);
  assert.match(reportText, /- architecture \(architect\): completed/);
  assert.match(reportText, /Process exit success does NOT prove correctness/);
});

test('6b. CLI mode/workspace guardrails reject invalid combinations', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const env = { SWARMKIT_RUNS_DIR: runs };
  const neither = runCli(['run'], { env });
  assert.equal(neither.status, 1);
  assert.match(neither.stderr, /Choose exactly one: --demo \(offline\) or --execute \(live\)/);
  const both = runCli(['run', '--demo', '--execute'], { env });
  assert.equal(both.status, 1);
  assert.match(both.stderr, /Choose exactly one/);
  const noWs = runCli(['run', '--execute'], { env });
  assert.equal(noWs.status, 1);
  assert.match(noWs.stderr, /Live run requires --workspace/);

  const demo = runCli(['run', '--demo'], { env });
  assert.equal(demo.status, 0, demo.stderr);
  const id = demo.stdout.match(/Run ID: ([A-Za-z0-9_-]+)/)[1];
  const demoResume = runCli(['resume', '--id', id, '--execute'], { env });
  assert.equal(demoResume.status, 1);
  assert.match(demoResume.stderr, /Demo cannot be converted to live/);

  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 2 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'live task' }]);
  const ws = createGitWorkspace(tmp);
  const live = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const noExec = runCli(['resume', '--id', live.id], { env });
  assert.equal(noExec.status, 1);
  assert.match(noExec.stderr, /Live resume requires --execute/);
  assert.equal(readJson(path.join(live.dir, 'state.json')).launches, 0);

  const unknown = runCli(['status', '--id', 'no-such-run'], { env });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown run: no-such-run/);
  const invalidId = runCli(['status', '--id', '../escape'], { env });
  assert.equal(invalidId.status, 1);
  assert.match(invalidId.stderr, /Supply a valid --id/);
});

test('7d. CLI live run creates checkpoint from a clean dedicated git workspace', { timeout: 40000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const marker = path.join(tmp, 'marker.txt');
  const cfg = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 2, maxOutputBytes: 4096 } });
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'live CLI task' }]);
  const specPath = path.join(tmp, 'spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const r = runCli(['run', '--execute', '--workspace', ws.dir, '--config', cfgPath, '--spec', specPath], {
    env: { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET }
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const m = r.stdout.match(/Run ID: ([A-Za-z0-9_-]+)/);
  assert.ok(m, r.stdout);
  const dir = path.join(runs, m[1]);
  const state = loadState(dir);
  assert.equal(state.mode, 'live');
  assert.equal(state.workspace, ws.workspace);
  assert.equal(state.branch, ws.branch);
  assert.equal(state.baseCommit, ws.baseCommit);
  assert.equal(state.results['task-a'].status, 'completed');
  assert.equal(fs.existsSync(marker), true);
  assert.equal(fs.existsSync(path.join(dir, 'active.lock')), false);
  assert.equal(ws.git('status', '--porcelain'), '');
});

test('workspace preflight rejects dirty worktree and protected branch', { timeout: 40000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 2 } });
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const specPath = path.join(tmp, 'spec.json');
  fs.writeFileSync(specPath, JSON.stringify(makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'x' }])));
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };

  const ws = createGitWorkspace(tmp);
  fs.writeFileSync(path.join(ws.dir, 'dirty.txt'), 'uncommitted\n');
  const dirty = runCli(['run', '--execute', '--workspace', ws.dir, '--config', cfgPath, '--spec', specPath], { env });
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /Target must be clean when starting a new live run/);
  assert.equal(fs.existsSync(runs), false, 'no run directory should be created on preflight failure');

  const mainDir = path.join(tmp, 'main-repo');
  fs.mkdirSync(mainDir);
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: mainDir, encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (r.error || r.status !== 0) throw new Error(r.stderr || r.error?.message);
    return r.stdout.trim();
  };
  git('init', '-b', 'main');
  fs.writeFileSync(path.join(mainDir, 'README.md'), '# main target\n');
  git('add', '-A');
  git('-c', 'user.name=SwarmKit Test', '-c', 'user.email=swarmkit-test@example.invalid', '-c', 'commit.gpgsign=false',
      'commit', '--no-gpg-sign', '-m', 'initial');
  const protectedRes = runCli(['run', '--execute', '--workspace', mainDir, '--config', cfgPath, '--spec', specPath], { env });
  assert.equal(protectedRes.status, 1);
  assert.match(protectedRes.stderr, /Create a dedicated branch \(not main\/master\)/);
  assert.equal(fs.existsSync(runs), false);
});

test('19. explicit retry: failed task requires --retry, evidence preserved across attempts', { timeout: 60000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const counter = path.join(tmp, 'fail-once.counter');
  const cfg = makeConfig({ mode: 'fail-once', params: [counter], limits: { maxLaunches: 4, maxOutputBytes: 8192 } });
  const spec = makeSpec([
    { id: 'task-a', role: 'backend', dependsOn: [], goal: 'FAIL_ONCE first task' },
    { id: 'task-b', role: 'qa', dependsOn: ['task-a'], goal: 'second task after retry' }
  ]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };

  const first = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(first.status, 1, first.stdout + first.stderr);
  let state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.launches, 1);
  assert.equal(state.attempts.length, 1);
  assert.equal(state.results['task-a'].status, 'failed');
  assert.equal(state.results['task-a'].exitCode, 3);
  assert.equal(state.results['task-a'].attempt, 1);
  assert.equal(state.attempts[0].status, 'failed');
  assert.equal(state.attempts[0].exitCode, 3);
  const log1 = path.join(run.dir, state.results['task-a'].log);
  const prompt1 = path.join(run.dir, state.results['task-a'].promptFile);
  const log1Before = fs.readFileSync(log1, 'utf8');
  const prompt1Before = fs.readFileSync(prompt1, 'utf8');
  assert.match(log1Before, /FIRST_ATTEMPT_FAILURE/);
  assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);

  const noRetry = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(noRetry.status, 1);
  assert.match(noRetry.stderr, /Previous task did not complete.*use --retry/);
  state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.launches, 1);
  assert.equal(state.attempts.length, 1);
  assert.equal(fs.readFileSync(log1, 'utf8'), log1Before);
  assert.equal(fs.readFileSync(prompt1, 'utf8'), prompt1Before);
  assert.equal(fs.existsSync(path.join(run.dir, 'task-a-attempt-2.log')), false);

  const retry = runCli(['resume', '--id', run.id, '--execute', '--retry'], { env });
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.launches, 2);
  assert.equal(state.attempts.length, 2);
  assert.equal(state.attempts[0].taskId, 'task-a');
  assert.equal(state.attempts[0].attempt, 1);
  assert.equal(state.attempts[0].status, 'failed');
  assert.equal(state.attempts[0].exitCode, 3);
  assert.equal(state.attempts[0].log, 'task-a-attempt-1.log');
  assert.equal(state.attempts[1].taskId, 'task-a');
  assert.equal(state.attempts[1].attempt, 2);
  assert.equal(state.attempts[1].status, 'completed');
  assert.equal(state.attempts[1].exitCode, 0);
  assert.equal(state.results['task-a'].status, 'completed');
  assert.equal(state.results['task-a'].attempt, 2);
  assert.equal(fs.readFileSync(log1, 'utf8'), log1Before, 'attempt 1 log must not be overwritten');
  assert.equal(fs.readFileSync(prompt1, 'utf8'), prompt1Before, 'attempt 1 prompt must not be overwritten');
  assert.match(fs.readFileSync(path.join(run.dir, 'task-a-attempt-2.log'), 'utf8'), /SUCCESS_OUTPUT/);
  assert.ok(fs.existsSync(path.join(run.dir, 'task-a-attempt-2.prompt.txt')));
  assert.equal(state.results['task-b'].status, 'pending');

  const next = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(next.status, 0, next.stdout + next.stderr);
  state = loadState(run.dir);
  assert.equal(state.launches, 3);
  assert.equal(state.attempts.length, 3);
  assert.equal(state.results['task-b'].status, 'completed');
});

test('19b. running task requires --retry; abandoned attempt is marked failed and evidence preserved', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 3 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'interrupted task' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  const statePath = path.join(run.dir, 'state.json');
  const running = readJson(statePath);
  running.launches = 1;
  running.results['task-a'] = {
    status: 'running', attempt: 1, startedAt: ISO, log: 'task-a-attempt-1.log',
    promptFile: 'task-a-attempt-1.prompt.txt'
  };
  running.attempts = [{
    taskId: 'task-a', attempt: 1, status: 'running', startedAt: ISO, finishedAt: null,
    exitCode: null, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: null,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  }];
  fs.writeFileSync(statePath, JSON.stringify(running, null, 2) + '\n');
  writeManifest(run.dir, running);
  const env = { SWARMKIT_RUNS_DIR: runs };

  const refused = runCli(['resume', '--id', run.id], { env });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Previous task did not complete.*use --retry/);
  let after = readJson(statePath);
  assert.equal(after.launches, 1);
  assert.equal(after.attempts.length, 1);
  assert.equal(after.attempts[0].status, 'running');

  // Pre-existing attempt-1 evidence must remain byte-for-byte untouched by retry.
  const attempt1Log = path.join(run.dir, 'task-a-attempt-1.log');
  const attempt1Prompt = path.join(run.dir, 'task-a-attempt-1.prompt.txt');
  fs.writeFileSync(attempt1Log, 'ATTEMPT_ONE_LOG_EVIDENCE');
  fs.writeFileSync(attempt1Prompt, 'ATTEMPT_ONE_PROMPT_EVIDENCE');

  const retried = runCli(['resume', '--id', run.id, '--retry'], { env });
  assert.equal(retried.status, 0, retried.stdout + retried.stderr);
  after = loadState(run.dir);
  assert.equal(after.launches, 2);
  assert.equal(after.attempts.length, 2);

  const abandoned = after.attempts.find(a => a.taskId === 'task-a' && a.attempt === 1);
  assert.ok(abandoned, 'attempt 1 record must remain');
  assert.equal(abandoned.status, 'failed');
  assert.equal(abandoned.error, 'Abandoned: previous process did not finish.');
  assert.equal(abandoned.startedAt, ISO);
  assert.equal(abandoned.taskId, 'task-a');
  assert.equal(abandoned.attempt, 1);
  assert.equal(abandoned.exitCode, null);
  assert.equal(abandoned.signal, null);
  assert.equal(abandoned.timedOut, false);
  assert.equal(abandoned.truncated, false);
  assert.equal(abandoned.elapsedMs, null);
  assert.equal(abandoned.log, 'task-a-attempt-1.log');
  assert.equal(abandoned.promptFile, 'task-a-attempt-1.prompt.txt');
  assert.equal(typeof abandoned.finishedAt, 'string');
  assert.match(abandoned.finishedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/);
  assert.equal(Number.isNaN(Date.parse(abandoned.finishedAt)), false);
  assert.equal(fs.readFileSync(attempt1Log, 'utf8'), 'ATTEMPT_ONE_LOG_EVIDENCE', 'attempt 1 log must not be overwritten');
  assert.equal(fs.readFileSync(attempt1Prompt, 'utf8'), 'ATTEMPT_ONE_PROMPT_EVIDENCE', 'attempt 1 prompt must not be overwritten');

  const second = after.attempts.find(a => a.taskId === 'task-a' && a.attempt === 2);
  assert.ok(second, 'attempt 2 record must exist');
  assert.equal(second.status, 'completed');
  assert.equal(second.exitCode, 0);
  assert.equal(second.error, '');
  assert.equal(second.log, 'task-a-attempt-2.log');
  assert.equal(second.promptFile, 'task-a-attempt-2.prompt.txt');
  assert.match(second.finishedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/);
  assert.equal(after.results['task-a'].status, 'completed');
  assert.equal(after.results['task-a'].attempt, 2);
  assert.match(fs.readFileSync(path.join(run.dir, 'task-a-attempt-2.log'), 'utf8'), /OFFLINE MOCK/);
  assert.ok(fs.existsSync(path.join(run.dir, 'task-a-attempt-2.prompt.txt')));
  assert.equal(fs.readFileSync(attempt1Log, 'utf8'), 'ATTEMPT_ONE_LOG_EVIDENCE', 'attempt 1 log must remain after attempt 2');
  assert.equal(fs.readFileSync(attempt1Prompt, 'utf8'), 'ATTEMPT_ONE_PROMPT_EVIDENCE', 'attempt 1 prompt must remain after attempt 2');
});

test('C4 orphan prompt evidence is archived byte-for-byte and resume succeeds without overwrite', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const marker = path.join(tmp, 'marker.txt');
  const cfg = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 3 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'orphan evidence recovery' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const existing = path.join(run.dir, 'task-a-attempt-1.prompt.txt');
  fs.writeFileSync(existing, 'ORIGINAL_PROMPT_EVIDENCE');
  const r = runCli(['resume', '--id', run.id, '--execute'], {
    env: { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET }
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(marker), true, 'adapter runs after orphan is archived');
  const orphans = fs.readdirSync(run.dir).filter(f => f.startsWith('task-a-attempt-1.prompt.txt.orphan.'));
  assert.equal(orphans.length, 1, 'orphan prompt must be preserved under an orphan name');
  assert.equal(fs.readFileSync(path.join(run.dir, orphans[0]), 'utf8'), 'ORIGINAL_PROMPT_EVIDENCE', 'orphan bytes preserved');
  assert.equal(fs.readFileSync(existing, 'utf8').includes('ORIGINAL_PROMPT_EVIDENCE'), false, 'new prompt is freshly written');
  const state = loadState(run.dir);
  assert.equal(state.launches, 1);
  assert.equal(state.attempts.length, 1);
  assert.equal(state.results['task-a'].status, 'completed');
  assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);
});

test('C4 orphan prompt only on pending state resumes with new prompt/log and consistent attempts', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 3 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'orphan prompt var' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  fs.writeFileSync(path.join(run.dir, 'task-a-attempt-1.prompt.txt'), 'ORPHAN_PROMPT_ONLY');
  const r = runCli(['resume', '--id', run.id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const orphans = fs.readdirSync(run.dir).filter(f => f.includes('.prompt.txt.orphan.'));
  assert.equal(orphans.length, 1);
  assert.equal(fs.readFileSync(path.join(run.dir, orphans[0]), 'utf8'), 'ORPHAN_PROMPT_ONLY');
  const state = loadState(run.dir);
  assert.equal(state.attempts.length, 1);
  assert.equal(state.results['task-a'].status, 'completed');
  assert.ok(fs.existsSync(path.join(run.dir, 'task-a-attempt-1.log')));
  assert.ok(fs.existsSync(path.join(run.dir, 'task-a-attempt-1.prompt.txt')));
});

test('C4 orphan log and handoff variants are archived; referenced attempt evidence stays untouched', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 4 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'orphan log/handoff' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  fs.writeFileSync(path.join(run.dir, 'task-a-attempt-1.log'), 'ORPHAN_LOG_BYTES');
  fs.writeFileSync(path.join(run.dir, 'handoff-task-a-attempt-1.txt'), 'ORPHAN_HANDOFF_BYTES');
  const r = runCli(['resume', '--id', run.id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const logOrphan = fs.readdirSync(run.dir).find(f => f.startsWith('task-a-attempt-1.log.orphan.'));
  const handoffOrphan = fs.readdirSync(run.dir).find(f => f.startsWith('handoff-task-a-attempt-1.txt.orphan.'));
  assert.ok(logOrphan, 'orphan log archived');
  assert.ok(handoffOrphan, 'orphan handoff archived');
  assert.equal(fs.readFileSync(path.join(run.dir, logOrphan), 'utf8'), 'ORPHAN_LOG_BYTES');
  assert.equal(fs.readFileSync(path.join(run.dir, handoffOrphan), 'utf8'), 'ORPHAN_HANDOFF_BYTES');
  assert.equal(fs.readFileSync(path.join(run.dir, 'task-a-attempt-1.log'), 'utf8').includes('ORPHAN_LOG_BYTES'), false);
});

test('C4 orphan directory/symlink target fails closed without spawning', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const marker = path.join(tmp, 'marker.txt');
  const cfg = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 3 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'orphan non-file target' }]);
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };

  const runDir = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  fs.mkdirSync(path.join(runDir.dir, 'task-a-attempt-1.prompt.txt'));
  const r = runCli(['resume', '--id', runDir.id, '--execute'], { env });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /not a regular file/);
  assert.equal(fs.existsSync(marker), false, 'adapter must not spawn for a non-regular orphan target');
  assert.equal(readJson(path.join(runDir.dir, 'state.json')).launches, 0);
  assert.deepEqual(fs.readdirSync(runDir.dir).filter(f => f.endsWith('.reclaim') || f.startsWith('active.lock')), []);
});

test('C4 referenced attempt-1 evidence on running retry is untouched and attempt 2 is created', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 3 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'referenced attempt evidence' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  const statePath = path.join(run.dir, 'state.json');
  const running = readJson(statePath);
  running.launches = 1;
  running.results['task-a'] = { status: 'running', attempt: 1, startedAt: ISO, log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt' };
  running.attempts = [{ taskId: 'task-a', attempt: 1, status: 'running', startedAt: ISO, finishedAt: null, exitCode: null, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: null, log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt' }];
  fs.writeFileSync(statePath, JSON.stringify(running, null, 2) + '\n');
  writeManifest(run.dir, running);
  fs.writeFileSync(path.join(run.dir, 'task-a-attempt-1.log'), 'REFERENCED_LOG_1');
  fs.writeFileSync(path.join(run.dir, 'task-a-attempt-1.prompt.txt'), 'REFERENCED_PROMPT_1');
  const r = runCli(['resume', '--id', run.id, '--retry'], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(run.dir, 'task-a-attempt-1.log'), 'utf8'), 'REFERENCED_LOG_1');
  assert.equal(fs.readFileSync(path.join(run.dir, 'task-a-attempt-1.prompt.txt'), 'utf8'), 'REFERENCED_PROMPT_1');
  assert.equal(fs.readdirSync(run.dir).some(f => f.includes('attempt-1') && f.includes('.orphan.')), false, 'referenced evidence must not be archived');
  assert.ok(fs.existsSync(path.join(run.dir, 'task-a-attempt-2.log')));
  assert.ok(fs.existsSync(path.join(run.dir, 'task-a-attempt-2.prompt.txt')));
  const after = loadState(run.dir);
  assert.equal(after.attempts.length, 2);
  assert.equal(after.results['task-a'].attempt, 2);
});

test('20. launch cap reached refuses further launches', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 1 } });
  const spec = makeSpec([
    { id: 'task-one', role: 'backend', dependsOn: [], goal: 'first' },
    { id: 'task-two', role: 'qa', dependsOn: ['task-one'], goal: 'second' }
  ]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  const statePath = path.join(run.dir, 'state.json');
  const state = readJson(statePath);
  state.launches = 1;
  state.results['task-one'] = {
    status: 'completed', attempt: 1, startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0, ok: true,
    log: 'task-one-attempt-1.log', promptFile: 'task-one-attempt-1.prompt.txt'
  };
  state.attempts = [{
    taskId: 'task-one', attempt: 1, status: 'completed', startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0,
    log: 'task-one-attempt-1.log', promptFile: 'task-one-attempt-1.prompt.txt'
  }];
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  writeManifest(run.dir, state);

  const r = runCli(['resume', '--id', run.id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Launch cap reached\. Review; do not bypass silently\./);
  const after = readJson(statePath);
  assert.equal(after.launches, 1);
  assert.equal(after.attempts.length, 1);
  assert.equal(after.results['task-two'].status, 'pending');
  assert.equal(fs.existsSync(path.join(run.dir, 'task-two-attempt-2.log')), false);
  assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);
});

test('20b. config/default edits do not reset checkpoint launch cap', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 1 } });
  const spec = makeSpec([
    { id: 'task-one', role: 'backend', dependsOn: [], goal: 'first' },
    { id: 'task-two', role: 'qa', dependsOn: ['task-one'], goal: 'second' }
  ]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  const statePath = path.join(run.dir, 'state.json');
  const state = readJson(statePath);
  state.launches = 1;
  state.results['task-one'] = {
    status: 'completed', attempt: 1, startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0, ok: true,
    log: 'task-one-attempt-1.log', promptFile: 'task-one-attempt-1.prompt.txt'
  };
  state.attempts = [{
    taskId: 'task-one', attempt: 1, status: 'completed', startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0,
    log: 'task-one-attempt-1.log', promptFile: 'task-one-attempt-1.prompt.txt'
  }];
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  writeManifest(run.dir, state);

  // A local/default config file with a larger cap cannot affect an existing run.
  const raisedCfgPath = path.join(tmp, 'raised-config.json');
  fs.writeFileSync(raisedCfgPath, JSON.stringify({ ...cfg, limits: { ...cfg.limits, maxLaunches: 8 } }));
  const r = runCli(['resume', '--id', run.id, '--config', raisedCfgPath], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 1, 'resume must still enforce checkpoint cap despite raised config');
  assert.match(r.stderr, /Launch cap reached/);
  assert.equal(readJson(statePath).launches, 1);

  // Editing the checkpoint's config without updating the manifest is rejected.
  const tampered = readJson(statePath);
  tampered.config.limits.maxLaunches = 8;
  fs.writeFileSync(statePath, JSON.stringify(tampered, null, 2) + '\n');
  const tainted = runCli(['resume', '--id', run.id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(tainted.status, 1);
  assert.match(tainted.stderr, /does not match integrity manifest/);
  assert.equal(readJson(statePath).launches, 1);
});

test('20c. new run with more tasks than maxLaunches is rejected at creation', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 1 } });
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const spec = makeSpec([
    { id: 'task-one', role: 'backend', dependsOn: [], goal: 'first' },
    { id: 'task-two', role: 'qa', dependsOn: ['task-one'], goal: 'second' }
  ]);
  const specPath = path.join(tmp, 'spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const r = runCli(['run', '--demo', '--config', cfgPath, '--spec', specPath], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Task count exceeds launch cap/);
  assert.equal(fs.existsSync(runs), false);
});

test('timeout cleanup-unconfirmed retains active.lock with child metadata and warning', { timeout: 30000 }, async (t) => {
  if (process.platform !== 'win32') {
    t.skip('cleanup-unconfirmed lock retention is deterministic on Windows; POSIX process-group cleanup may be confirmed and release the lock');
    return;
  }
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const cfg = makeConfig({
    mode: 'sleep',
    params: ['30000'],
    limits: { maxLaunches: 2, timeoutSeconds: 1, maxOutputBytes: 8192 }
  });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'timeout task' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };
  const started = Date.now();
  const r = runCli(['resume', '--id', run.id, '--execute'], { env });
  const elapsed = Date.now() - started;
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(elapsed < 15000, 'timeout must be bounded, elapsed=' + elapsed);

  const lockPath = path.join(run.dir, 'active.lock');
  assert.match(r.stderr, /Warning: cleanup is not confirmed; active\.lock was retained/);
  assert.ok(r.stderr.includes('active.lock was retained at ' + lockPath), r.stderr);
  assert.equal(fs.existsSync(lockPath), true, 'active.lock must be retained when cleanup is unconfirmed');
  const meta = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  assert.deepEqual(validateLockMetadata(meta), meta);
  assert.equal(meta.version, 1);
  assert.equal(meta.runId, run.id);
  assert.equal(Number.isInteger(meta.pid) && meta.pid > 0, true);
  assert.equal(Number.isInteger(meta.childPid) && meta.childPid > 0, true, 'child metadata must be retained in lock');
  assert.equal(meta.childPgid, null);
  assert.equal(meta.childIdentity, null);
  assert.equal(meta.cleanupUnconfirmed, true, 'retained lock must be marked cleanupUnconfirmed');
  assert.equal(await waitFor(() => !isAlive(meta.childPid), 3000), true, 'timed out child must be terminated');

  const state = loadState(run.dir);
  assert.equal(state.results['task-a'].status, 'failed');
  assert.equal(state.results['task-a'].timedOut, true);
  assert.equal(state.results['task-a'].ok, false);
  assert.match(state.results['task-a'].error, /Timed out after 1000ms/);
  assert.equal(state.attempts.length, 1);
  assert.equal(state.attempts[0].status, 'failed');
  assert.equal(state.attempts[0].timedOut, true);
  assert.equal(state.attempts[0].error, state.results['task-a'].error);
  assert.ok(fs.existsSync(path.join(run.dir, state.results['task-a'].log)));
  assert.deepEqual(fs.readdirSync(run.dir).filter(f => f.endsWith('.tmp') || f.endsWith('.reclaim')), []);

  // A retained cleanupUnconfirmed lock must not be automatically reclaimed by the next run.
  const rawLock = fs.readFileSync(lockPath, 'utf8');
  const again = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(again.status, 1, again.stdout + again.stderr);
  assert.match(again.stderr, /cleanupUnconfirmed\).*Verify no agent or descendant process is running.*manually/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawLock, 'refused reclaim must leave retained lock unchanged');
  const stateAfter = loadState(run.dir);
  assert.equal(stateAfter.launches, 1);
  assert.equal(stateAfter.attempts.length, 1);
  assert.deepEqual(fs.readdirSync(run.dir).filter(f => f.endsWith('.tmp') || f.endsWith('.reclaim')), []);
});

test('normal live completion releases active.lock and leaves no lock temp files', { timeout: 30000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const marker = path.join(tmp, 'marker.txt');
  const cfg = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 2, maxOutputBytes: 8192 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'normal completion task' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };
  const r = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(marker), true);
  const state = loadState(run.dir);
  assert.equal(state.results['task-a'].status, 'completed');
  assert.equal(state.results['task-a'].ok, true);
  assert.equal(state.attempts.length, 1);
  assert.equal(state.attempts[0].status, 'completed');
  assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false, 'active.lock must be released on confirmed/normal completion');
  assert.deepEqual(
    fs.readdirSync(run.dir).filter(f => f.endsWith('.tmp') || f.endsWith('.reclaim') || f.startsWith('active.lock.stale.')),
    []
  );
});

test('branch guard is case-insensitive for Main/MASTER in temp git repos', { timeout: 40000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 2 } });
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const specPath = path.join(tmp, 'spec.json');
  fs.writeFileSync(specPath, JSON.stringify(makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'branch guard' }])));
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };

  for (const branch of ['Main', 'MASTER']) {
    const repoDir = path.join(tmp, 'repo-' + branch);
    fs.mkdirSync(repoDir);
    const git = (...args) => {
      const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8', timeout: 15000, windowsHide: true });
      if (r.error || r.status !== 0) throw new Error(r.stderr || r.error?.message);
      return r.stdout.trim();
    };
    git('init', '-b', branch);
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# protected branch target\n');
    git('add', '-A');
    git('-c', 'user.name=SwarmKit Test', '-c', 'user.email=swarmkit-test@example.invalid', '-c', 'commit.gpgsign=false',
        'commit', '--no-gpg-sign', '-m', 'initial');
    const r = runCli(['run', '--execute', '--workspace', repoDir, '--config', cfgPath, '--spec', specPath], { env });
    assert.equal(r.status, 1, branch + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, /Create a dedicated branch \(not main\/master\)/, branch);
  }
  assert.equal(fs.existsSync(runs), false, 'rejected run must not create run artifacts');
});

test('C2 stale owner cannot write state or remove new owner lock during execution; retry resumes', { timeout: 60000 }, (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const id = 'drop-lock-run-1';
  const lockPath = path.join(runs, id, 'active.lock');
  const counter = path.join(tmp, 'drop-lock.counter');
  const cfg = makeConfig({
    mode: 'drop-lock',
    params: [lockPath, counter],
    limits: { maxLaunches: 2, maxOutputBytes: 4096 }
  });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'simulate lock ownership loss' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws, id });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };
  const r = runCli(['resume', '--id', run.id, '--execute'], { env });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /lock ownership was lost/);
  assert.match(r.stderr, /refusing to finalize state/);
  assert.equal(fs.existsSync(lockPath), false, 'stale owner must not create/release a lock it no longer owns');
  const stateAfterLoss = readJson(path.join(run.dir, 'state.json'));
  assert.equal(stateAfterLoss.results['task-a'].status, 'running', 'result must remain pre-launch running state');
  assert.equal(stateAfterLoss.results['task-a'].ok, undefined, 'no completion overwrite');
  const recovery = fs.readdirSync(run.dir).filter(f => f.startsWith('recovery-task-a-attempt-1-') && f.endsWith('.json'));
  assert.ok(recovery.length >= 1, 'recovery evidence file must exist');
  const recoveryData = readJson(path.join(run.dir, recovery[0]));
  assert.equal(recoveryData.taskId, 'task-a');
  assert.equal(recoveryData.attempt, 1);
  assert.ok(fs.existsSync(path.join(run.dir, 'task-a-attempt-1.log')));
  assert.deepEqual(fs.readdirSync(run.dir).filter(f => f.endsWith('.tmp') || f.endsWith('.reclaim')), []);

  // Subsequent --retry acquires a fresh lock and finalizes the abandoned running attempt.
  const retry = runCli(['resume', '--id', run.id, '--execute', '--retry'], { env });
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  const finalState = loadState(run.dir);
  assert.equal(finalState.launches, 2);
  assert.equal(finalState.attempts.length, 2);
  assert.equal(finalState.attempts[0].status, 'failed');
  assert.equal(finalState.attempts[0].error, 'Abandoned: previous process did not finish.');
  assert.equal(finalState.results['task-a'].status, 'completed');
  assert.equal(fs.existsSync(lockPath), false, 'clean retry releases its own lock');
});
