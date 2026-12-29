import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { advance, buildPrompt } from '../src/cli.mjs';
import {
  loadState, loadStateWithMeta, writeManifest, saveState
} from '../src/checkpoint.mjs';
import { validateState, validateConfig, DEFAULT_AUTH_ENV } from '../src/config.mjs';
import { validateLockMetadata } from '../src/lock.mjs';
import {
  makeConfig, makeSpec, makeTempDir, createRun, createGitWorkspace,
  runCli, readJson, readAllTextFiles, listFiles, defaultConfig,
  SYNTHETIC_SECRET, SYNTHETIC_OTHER_SECRET, REPO_ROOT, waitForProcessExit
} from './.fixtures/helpers.mjs';

const ISO = '2026-01-01T00:00:00.000Z';

test('S2 malformed config/spec/state/manifest JSON errors use fixed syntax-error text and never echo input markers or positions', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const env = { SWARMKIT_RUNS_DIR: runs };
  const textMarker = 'SYNTHETIC_S2_TEXT_9F2K';
  const numericMarker = '246813579';
  const lineMarker = '987654';
  const columnMarker = '321098';
  const markers = [textMarker, numericMarker, lineMarker, columnMarker];
  const payloads = [
    ['text marker', '{"name":' + textMarker + '}'],
    ['numeric position marker', 'Xposition ' + numericMarker],
    ['line and column marker', 'Xline ' + lineMarker + ' column ' + columnMarker]
  ];
  const clean = (r) => {
    const combined = (r.stdout || '') + (r.stderr || '');
    for (const marker of markers) {
      assert.equal(combined.includes(marker), false, 'input marker leaked: ' + marker);
    }
  };

  const goodCfg = path.join(tmp, 'good-config.json');
  fs.writeFileSync(goodCfg, JSON.stringify(defaultConfig()));
  const goodSpec = path.join(tmp, 'good-spec.json');
  fs.writeFileSync(goodSpec, JSON.stringify({ name: 'ok', tasks: [{ id: 'a', role: 'backend', dependsOn: [], goal: 'g' }] }));

  // Config parse path.
  for (const [label, text] of payloads) {
    const badCfg = path.join(tmp, 'bad-config-' + label.replace(/\s+/g, '-') + '.json');
    fs.writeFileSync(badCfg, text);
    const r = runCli(['plan', '--config', badCfg, '--spec', goodSpec], { env });
    assert.equal(r.status, 1, label + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, /Invalid config JSON: \(syntax error\)/, label);
    clean(r);
    assert.equal(fs.existsSync(runs), false, label + ': plan must not create run artifacts');
  }

  // Spec parse path.
  for (const [label, text] of payloads) {
    const badSpec = path.join(tmp, 'bad-spec-' + label.replace(/\s+/g, '-') + '.json');
    fs.writeFileSync(badSpec, text);
    const r = runCli(['plan', '--config', goodCfg, '--spec', badSpec], { env });
    assert.equal(r.status, 1, label + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, /Invalid spec JSON: \(syntax error\)/, label);
    clean(r);
  }

  // State parse path through status, report and resume; no diagnostics or artifacts may be persisted.
  for (const [label, text] of payloads) {
    const stateId = 'bad-state-' + label.replace(/\s+/g, '-');
    const stateDir = path.join(runs, stateId);
    fs.mkdirSync(stateDir, { recursive: true });
    const statePath = path.join(stateDir, 'state.json');
    fs.writeFileSync(statePath, text);
    const before = listFiles(stateDir).sort();
    for (const cmd of ['status', 'report', 'resume']) {
      const r = runCli([cmd, '--id', stateId], { env });
      assert.equal(r.status, 1, label + ' ' + cmd + ': ' + r.stdout + r.stderr);
      assert.match(r.stderr, /Invalid run state JSON: \(syntax error\)/, label + ' ' + cmd);
      clean(r);
      assert.equal(fs.existsSync(path.join(stateDir, 'REPORT.md')), false, label + ' ' + cmd + ': must not write report');
      assert.equal(fs.existsSync(path.join(stateDir, 'active.lock')), false, label + ' ' + cmd + ': must not create lock');
      for (const persisted of listFiles(stateDir)) {
        if (persisted === 'state.json') continue;
        assert.equal(before.includes(persisted), true, label + ' ' + cmd + ': unexpected persisted file ' + persisted);
      }
      for (const [name, content] of Object.entries(readAllTextFiles(stateDir))) {
        if (name === 'state.json') continue;
        for (const marker of markers) {
          assert.equal(content.includes(marker), false, label + ' ' + cmd + ': marker persisted in ' + name);
        }
      }
    }
  }

  // Manifest parse path.
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 2 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'manifest parse privacy' }]);
  for (const [label, text] of payloads) {
    const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
    fs.writeFileSync(path.join(run.dir, 'manifest.json'), text);
    const before = listFiles(run.dir).sort();
    const r = runCli(['status', '--id', run.id], { env });
    assert.equal(r.status, 1, label + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, /Run integrity manifest is corrupt \(invalid JSON\): \(syntax error\)/, label);
    clean(r);
    assert.deepEqual(listFiles(run.dir).sort(), before, label + ': failed manifest parse must not persist diagnostics');
    for (const [name, content] of Object.entries(readAllTextFiles(run.dir))) {
      if (name === 'manifest.json') continue;
      for (const marker of markers) {
        assert.equal(content.includes(marker), false, label + ': marker persisted in ' + name);
      }
    }
  }
});

test('Authorization race: swapped demo-to-live snapshot is rejected before Git or adapter', { timeout: 40000 }, async (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const marker = path.join(tmp, 'adapter-marker.txt');
  const notGit = path.join(tmp, 'not-a-git-repo');
  fs.mkdirSync(notGit);
  const cfg = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 2, maxOutputBytes: 4096 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'authorization race task' }]);
  const id = 'auth-race-1';
  const demoRun = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo', id });
  const demoMeta = loadStateWithMeta(demoRun.dir);
  assert.equal(demoMeta.state.mode, 'demo');

  // Build a valid LIVE snapshot for the same run id, with a non-Git workspace
  // so any Git preflight would fail with a Git error if authorization did not run first.
  const liveState = structuredClone(demoMeta.state);
  liveState.mode = 'live';
  liveState.workspace = notGit;
  liveState.branch = 'feature/race';
  liveState.baseCommit = '0123456789abcdef0123456789abcdef01234567';
  liveState.revision = demoMeta.revision;
  writeManifest(demoRun.dir, liveState);
  const liveBytes = JSON.stringify(liveState, null, 2) + '\n';
  fs.writeFileSync(path.join(demoRun.dir, 'state.json'), liveBytes);

  // Direct advance with the stale demo expected snapshot must reject before Git/adapter.
  await assert.rejects(
    () => advance(demoRun.dir, demoMeta.state, {
      execute: false,
      expected: { id, mode: 'demo', manifestDigest: demoMeta.manifestDigest, revision: demoMeta.revision }
    }),
    (e) => {
      assert.match(e.message, /snapshot authorization failed|snapshot mismatch/i);
      assert.equal(/Git preflight failed/.test(e.message), false, 'must not fail in Git preflight');
      return true;
    }
  );
  assert.equal(fs.existsSync(marker), false, 'adapter must not run for rejected snapshot');
  assert.equal(fs.existsSync(path.join(demoRun.dir, 'active.lock')), false, 'lock must be released after authorization rejection');
  assert.deepEqual(listFiles(demoRun.dir).filter(f => f.endsWith('.log') || f.includes('.prompt.')), []);
  assert.equal(fs.readFileSync(path.join(demoRun.dir, 'state.json'), 'utf8'), liveBytes, 'state must be unchanged');

  // CLI resume without --execute on the live snapshot rejects with authorization error, not Git.
  const r = runCli(['resume', '--id', id], { env: { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Live resume requires --execute/);
  assert.equal(r.stderr.includes('Git preflight failed'), false, 'error must not be a Git failure');
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(path.join(demoRun.dir, 'active.lock')), false);
  assert.equal(loadStateWithMeta(demoRun.dir).state.launches, 0);
  assert.equal(fs.readFileSync(path.join(demoRun.dir, 'state.json'), 'utf8'), liveBytes);

  // Direct advance with matching expected live snapshot but execute=false also rejects before Git.
  await assert.rejects(
    () => advance(demoRun.dir, demoMeta.state, {
      execute: false,
      expected: { id, mode: 'live', manifestDigest: loadStateWithMeta(demoRun.dir).manifestDigest, revision: demoMeta.revision }
    }),
    /Live resume requires --execute/
  );
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.readFileSync(path.join(demoRun.dir, 'state.json'), 'utf8'), liveBytes);
});

test('Authorization race: digest mismatch with same mode is rejected before Git or adapter', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const marker = path.join(tmp, 'adapter-marker.txt');
  const cfg = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 2 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'digest race task' }]);
  const id = 'auth-race-digest';
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo', id });
  const originalMeta = loadStateWithMeta(run.dir);

  // Replace with a different valid demo snapshot for the same id (immutable name changed).
  const replacement = structuredClone(originalMeta.state);
  replacement.name = 'Different authorized-by-nobody snapshot';
  replacement.revision = originalMeta.revision;
  writeManifest(run.dir, replacement);
  const replacementBytes = JSON.stringify(replacement, null, 2) + '\n';
  fs.writeFileSync(path.join(run.dir, 'state.json'), replacementBytes);

  await assert.rejects(
    () => advance(run.dir, originalMeta.state, {
      execute: false,
      expected: { id, mode: 'demo', manifestDigest: originalMeta.manifestDigest, revision: originalMeta.revision }
    }),
    /snapshot authorization failed|snapshot mismatch/i
  );
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);
  assert.equal(fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8'), replacementBytes);
  assert.deepEqual(listFiles(run.dir).filter(f => f.endsWith('.log') || f.includes('.prompt.')), []);
});

test('S3 validation rejects control chars, non-derived artifact names and non-derived handoff names', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxLaunches: 2 } });
  const spec = makeSpec([
    { id: 'task-a', role: 'backend', dependsOn: [], goal: 's3 task' },
    { id: 'task-b', role: 'qa', dependsOn: ['task-a'], goal: 's3 second' }
  ]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  const base = readJson(path.join(run.dir, 'state.json'));
  const attempt = {
    taskId: 'task-a', attempt: 1, status: 'completed', startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 1,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  };
  const result = {
    status: 'completed', attempt: 1, startedAt: ISO, finishedAt: ISO,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 1, ok: true,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  };
  const valid = structuredClone(base);
  valid.launches = 1;
  valid.attempts = [attempt];
  valid.results['task-a'] = result;
  assert.equal(validateState(valid, run.dir).launches, 1);

  const cases = [
    ['attempt log newline', s => { s.attempts[0].log = 'a\nSYNTHETIC_INSTRUCTION'; s.results['task-a'].log = 'a\nSYNTHETIC_INSTRUCTION'; }, /Invalid (result|attempt) log/],
    ['attempt log control char', s => { s.attempts[0].log = 'task-a-attempt-1\t.log'; }, /Invalid attempt log/],
    ['result log newline', s => { s.results['task-a'].log = 'task-a-attempt-1.log\nSYNTHETIC_INSTRUCTION'; }, /Invalid result log|must equal derived/],
    ['attempt log non-derived', s => { s.attempts[0].log = 'other-attempt-1.log'; s.results['task-a'].log = 'other-attempt-1.log'; }, /must equal derived name/],
    ['attempt prompt non-derived', s => { s.attempts[0].promptFile = 'other.prompt.txt'; s.results['task-a'].promptFile = 'other.prompt.txt'; }, /must equal derived name/],
    ['handoff file non-derived', s => {
      s.handoffs = [{ taskId: 'task-a', attempt: 1, bytes: 1, sha256: 'a'.repeat(64), file: 'handoff-other.txt', createdAt: ISO }];
    }, /Invalid handoff file .*must equal derived name/],
    ['handoff file control char', s => {
      s.handoffs = [{ taskId: 'task-a', attempt: 1, bytes: 1, sha256: 'a'.repeat(64), file: 'handoff-task-a-attempt-1.txt\nX', createdAt: ISO }];
    }, /Invalid handoff file/]
  ];
  for (const [label, mutate, re] of cases) {
    const s = structuredClone(valid);
    mutate(s);
    assert.throws(() => validateState(s, run.dir), re, label);
  }
});

test('C1 live descendant-hold retention, refusal without --recover-lock, and explicit recovery/retry', { timeout: 60000 }, async (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const pidFile = path.join(tmp, 'descendant.pid');
  const counter = path.join(tmp, 'first-attempt.counter');
  const cfg = makeConfig({
    mode: 'descendant-hold-once',
    params: [pidFile, counter, '1500'],
    limits: { maxLaunches: 2, timeoutSeconds: 10, maxOutputBytes: 4096 }
  });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'descendant hold first attempt' }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'live', workspaceInfo: ws });
  const env = { SWARMKIT_RUNS_DIR: runs, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET };
  const lockPath = path.join(run.dir, 'active.lock');
  const sidecarPath = lockPath + '.cleanup-unconfirmed';

  const first = runCli(['resume', '--id', run.id, '--execute'], { env });
  const descPid = Number(fs.readFileSync(pidFile, 'utf8'));
  if (process.platform === 'win32') {
    assert.equal(first.status, 1, first.stdout + first.stderr);
    assert.match(first.stderr, /Warning: cleanup is not confirmed/);
    assert.match(first.stderr, /active\.lock was retained/);
    assert.ok(first.stderr.includes(sidecarPath), 'warning must name sidecar path');
    assert.equal(fs.existsSync(lockPath), true, 'active.lock must be retained');
    const meta = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.deepEqual(validateLockMetadata(meta), meta);
    assert.equal(meta.cleanupUnconfirmed, true);
    assert.equal(fs.existsSync(sidecarPath), true, 'cleanup-unconfirmed sidecar must exist');
    const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
    assert.equal(sidecar.runId, run.id);
    assert.equal(sidecar.token, meta.token);
    assert.equal(typeof sidecar.createdAt, 'string');
    assert.match(sidecar.reason, /cleanup/i);
    const recovery = fs.readdirSync(run.dir).filter(f => f.startsWith('recovery-task-a-attempt-1-') && f.endsWith('.json'));
    assert.ok(recovery.length >= 1, 'recovery evidence must exist');
    const rec = JSON.parse(fs.readFileSync(path.join(run.dir, recovery[0]), 'utf8'));
    assert.equal(rec.taskId, 'task-a');
    assert.equal(rec.attempt, 1);
    assert.equal(rec.cleanup.descendantsUnverified, true);
    assert.equal(typeof rec.timestamp, 'string');
    const filesAfterFirst = readAllTextFiles(run.dir);
    for (const [name, text] of Object.entries(filesAfterFirst)) {
      assert.equal(text.includes(SYNTHETIC_SECRET), false, 'auth secret leaked in ' + name);
      assert.equal(text.includes(SYNTHETIC_OTHER_SECRET), false, 'unrelated secret leaked in ' + name);
    }
    const stateAfterFirst = readJson(path.join(run.dir, 'state.json'));
    assert.equal(stateAfterFirst.results['task-a'].status, 'failed');
    assert.equal(stateAfterFirst.results['task-a'].ok, false);
    assert.equal(stateAfterFirst.results['task-a'].cleanup.descendantsUnverified, true);
    assert.equal(stateAfterFirst.launches, 1);
    assert.equal(stateAfterFirst.attempts.length, 1);

    // Resume without --recover-lock must fail at acquireLock before loading/launching; lock/state unchanged.
    const lockRaw = fs.readFileSync(lockPath, 'utf8');
    const stateRaw = fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8');
    const refused = runCli(['resume', '--id', run.id, '--execute', '--retry'], { env });
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /cleanupUnconfirmed|cleanup-unconfirmed/);
    assert.equal(fs.readFileSync(lockPath, 'utf8'), lockRaw, 'lock unchanged on refusal');
    assert.equal(fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8'), stateRaw, 'state unchanged on refusal');
    assert.equal(fs.existsSync(path.join(run.dir, 'task-a-attempt-2.log')), false, 'no new launch on refusal');
    assert.equal(fs.existsSync(sidecarPath), true);

    // Wait for the bounded-lifetime descendant to exit, then recover explicitly.
    assert.equal(await waitForProcessExit(descPid, 6000), true, 'descendant fixture must self-terminate');
    const recovered = runCli(['resume', '--id', run.id, '--execute', '--retry', '--recover-lock'], { env });
    assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
    const finalState = loadState(run.dir);
    assert.equal(finalState.launches, 2);
    assert.equal(finalState.attempts.length, 2);
    assert.equal(finalState.attempts[0].status, 'failed');
    assert.equal(finalState.attempts[1].status, 'completed');
    assert.equal(finalState.results['task-a'].status, 'completed');
    assert.equal(finalState.results['task-a'].attempt, 2);
    assert.match(fs.readFileSync(path.join(run.dir, 'task-a-attempt-2.log'), 'utf8'), /SECOND_ATTEMPT_SUCCESS/);
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(fs.existsSync(sidecarPath), false);
    assert.equal(fs.readdirSync(run.dir).filter(n => n.startsWith('active.lock.recovered.')).length, 1);
    assert.equal(fs.readdirSync(run.dir).filter(n => n.startsWith('active.lock.cleanup-unconfirmed.recovered.')).length, 1);
  } else {
    // POSIX: process group SIGKILL escalation confirms cleanup, so the task can complete normally.
    assert.equal(await waitForProcessExit(descPid, 4000), true, 'descendant must be terminated');
    if (first.status === 0) {
      const state = loadState(run.dir);
      assert.equal(state.results['task-a'].status, 'completed');
      assert.equal(fs.existsSync(lockPath), false);
      assert.equal(fs.existsSync(sidecarPath), false);
    } else {
      // If cleanup was unconfirmed on this POSIX host, retention semantics still apply.
      assert.equal(fs.existsSync(lockPath), true);
      assert.equal(fs.existsSync(sidecarPath), true);
      const recovered = runCli(['resume', '--id', run.id, '--execute', '--retry', '--recover-lock'], { env });
      assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
    }
  }
});

test('--recover-lock is rejected on non-resume commands', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const env = { SWARMKIT_RUNS_DIR: runs };
  for (const args of [
    ['plan', '--recover-lock'],
    ['run', '--demo', '--recover-lock'],
    ['status', '--id', 'x', '--recover-lock'],
    ['report', '--id', 'x', '--recover-lock']
  ]) {
    const r = runCli(args, { env });
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /--recover-lock is only valid with resume/);
  }
});
