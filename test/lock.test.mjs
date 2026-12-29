import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  acquireLock, releaseLock, updateLock, updateLockChild, clearLockChild,
  startHeartbeat, validateLockMetadata, processIdentity, isProcessAlive, isGroupAlive,
  writeCleanupUnconfirmedSidecar
} from '../src/lock.mjs';
import { writeManifest, saveState, loadStateWithMeta, commitStateLocked } from '../src/checkpoint.mjs';
import {
  makeTempDir, getDeadPid, waitFor, killPid, killPidVerified, LOCK_WORKER, LOCK_OWNER, ADAPTER, isAlive
} from './.fixtures/helpers.mjs';

const ISO = '2026-01-01T00:00:00.000Z';

function lockMeta(overrides = {}) {
  return {
    version: 1,
    runId: 'run-1',
    token: 'token-1',
    pid: process.pid,
    hostname: os.hostname(),
    createdAt: ISO,
    heartbeatAt: ISO,
    processIdentity: processIdentity(process.pid),
    childPid: null,
    childPgid: null,
    childIdentity: null,
    ...overrides
  };
}

function writeLock(lockPath, meta) {
  fs.writeFileSync(lockPath, typeof meta === 'string' ? meta : JSON.stringify(meta, null, 2) + '\n');
  return fs.readFileSync(lockPath, 'utf8');
}

test('17. concurrent lock acquisition: second call fails and leaves lock untouched', (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const info = acquireLock(lockPath, { runId: 'run-1' });
  assert.ok(info.token);
  assert.equal(info.pid, process.pid);
  assert.equal(info.hostname, os.hostname());
  assert.equal(info.childPid, null);
  assert.equal(info.childPgid, null);
  assert.equal(info.childIdentity, null);
  const raw = fs.readFileSync(lockPath, 'utf8');
  const meta = JSON.parse(raw);
  assert.deepEqual(validateLockMetadata(meta), meta);
  assert.equal(meta.version, 1);
  assert.equal(meta.runId, 'run-1');
  assert.equal(meta.token, info.token);

  assert.throws(() => acquireLock(lockPath, { runId: 'run-2' }), /Run is locked by live process PID/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  assert.equal(readLock(lockPath).token, info.token);
  assert.equal(fs.existsSync(lockPath), true);

  assert.equal(releaseLock(lockPath, { ...info, token: 'wrong-token' }), false);
  assert.equal(fs.existsSync(lockPath), true);
  assert.equal(releaseLock(lockPath, info), true);
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(releaseLock(lockPath, info), false);
});

function readLock(lockPath) {
  return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
}

test('17b. acquireLock requires runId and updateLock enforces ownership', (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  assert.throws(() => acquireLock(lockPath), /requires runId/);
  const info = acquireLock(lockPath, { runId: 'run-1' });
  const raw = fs.readFileSync(lockPath, 'utf8');
  assert.equal(updateLock(lockPath, { ...info, token: 'wrong' }, { heartbeatAt: '2026-01-02T00:00:00.000Z' }), false);
  assert.equal(updateLock(lockPath, { ...info, runId: 'other' }, { heartbeatAt: '2026-01-02T00:00:00.000Z' }), false);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  assert.throws(() => updateLock(lockPath, info, { pid: 1 }), /Unsupported lock update field/);
  assert.equal(updateLock(lockPath, info, { heartbeatAt: '2026-01-02T00:00:00.000Z' }), true);
  assert.equal(readLock(lockPath).heartbeatAt, '2026-01-02T00:00:00.000Z');
  assert.equal(readLock(lockPath).pid, process.pid);
  releaseLock(lockPath, info);
});

test('18. stale lock handling: dead owner lock is archived and reclaimed', { timeout: 30000 }, async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const deadPid = getDeadPid();
  assert.equal(await waitFor(() => !isAlive(deadPid), 2000), true, 'dead pid helper must be dead');
  const stale = lockMeta({ token: 'stale-token', pid: deadPid, processIdentity: null });
  const raw = writeLock(lockPath, stale);
  const info = acquireLock(lockPath, { runId: 'new-run' });
  assert.equal(info.pid, process.pid);
  const archives = fs.readdirSync(dir).filter(n => n.startsWith('active.lock.stale.'));
  assert.equal(archives.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, archives[0]), 'utf8'), raw);
  assert.equal(readLock(lockPath).token, info.token);
  releaseLock(lockPath, info);
});

test('18b. stale lock handling: live owner is refused and lock untouched', (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const live = lockMeta();
  const raw = writeLock(lockPath, live);
  assert.throws(() => acquireLock(lockPath, { runId: 'second' }), /Run is locked by live process PID/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  assert.deepEqual(fs.readdirSync(dir), ['active.lock']);
});

test('18c. stale lock handling: live recorded child is refused while owner is dead', { timeout: 30000 }, async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const deadPid = getDeadPid();
  const child = spawn(process.execPath, [ADAPTER, 'hold-pipes', '3000'], { stdio: 'ignore', windowsHide: true });
  t.after(async () => { await killPidVerified(child.pid, 8000); });
  assert.equal(await waitFor(() => isAlive(child.pid), 3000), true);
  const stale = lockMeta({ token: 'stale-token', pid: deadPid, processIdentity: null, childPid: child.pid, childIdentity: null });
  const raw = writeLock(lockPath, stale);
  assert.throws(() => acquireLock(lockPath, { runId: 'second' }), /recorded child PID/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  assert.deepEqual(fs.readdirSync(dir), ['active.lock']);
  // Cleanup is best-effort (taskkill may be denied); the fixture self-terminates
  // within its bounded lifetime, so we never assume OS kill permission or PID reuse.
  await killPidVerified(child.pid, 9000);
  assert.equal(await waitFor(() => !isAlive(child.pid), 9000), true);
});

test('18d. stale lock handling: live POSIX process group is refused', { timeout: 30000 }, async (t) => {
  if (process.platform === 'win32') {
    t.skip('process group liveness (childPgid) is POSIX-only; Windows taskkill tree state is not inspectable via process.kill(-pgid)');
    return;
  }
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const deadPid = getDeadPid();
  const child = spawn(process.execPath, [ADAPTER, 'hold-pipes', '6000'], { stdio: 'ignore', detached: true });
  t.after(async () => { await killPidVerified(child.pid, 8000); });
  assert.equal(await waitFor(() => isAlive(child.pid), 3000), true);
  assert.equal(isGroupAlive(child.pid), true);
  const stale = lockMeta({ token: 'stale-token', pid: deadPid, processIdentity: null, childPid: null, childPgid: child.pid });
  const raw = writeLock(lockPath, stale);
  assert.throws(() => acquireLock(lockPath, { runId: 'second' }), /recorded child process group/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  killPid(child.pid);
  assert.equal(await waitFor(() => !isGroupAlive(child.pid), 3000), true);
});

test('18e. stale lock handling: corrupt and invalid metadata are refused', (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const rawCorrupt = writeLock(lockPath, 'not-json{{{');
  assert.throws(() => acquireLock(lockPath, { runId: 'x' }), /exists but is corrupt/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawCorrupt);

  const rawBadMeta = writeLock(lockPath, { version: 1, runId: 'r' });
  assert.throws(() => acquireLock(lockPath, { runId: 'x' }), /invalid or corrupt/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawBadMeta);

  const rawBadVersion = writeLock(lockPath, lockMeta({ version: 2 }));
  assert.throws(() => acquireLock(lockPath, { runId: 'x' }), /invalid or corrupt/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawBadVersion);
});

test('18f. stale lock handling: foreign host is refused', (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const foreign = lockMeta({ hostname: os.hostname() + '-foreign-host' });
  const raw = writeLock(lockPath, foreign);
  assert.throws(() => acquireLock(lockPath, { runId: 'x' }), /belongs to another host/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  assert.deepEqual(fs.readdirSync(dir), ['active.lock']);
});

test('18g. Linux PID reuse detection treats a differing process identity as stale', (t) => {
  if (process.platform !== 'linux') {
    t.skip('processIdentity/PID reuse detection is Linux-only (reads /proc/<pid>/stat)');
    return;
  }
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const actual = processIdentity(process.pid);
  if (actual === null) {
    t.skip('/proc/<pid>/stat process identity unavailable in this environment');
    return;
  }
  const reused = lockMeta({ token: 'old-token', pid: process.pid, processIdentity: '0' });
  writeLock(lockPath, reused);
  const info = acquireLock(lockPath, { runId: 'new-run' });
  assert.equal(info.token !== 'old-token', true);
  assert.equal(fs.readdirSync(dir).filter(n => n.startsWith('active.lock.stale.')).length, 1);
  releaseLock(lockPath, info);
});

test('lock heartbeat and child metadata updates are ownership-safe', { timeout: 30000 }, async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const info = acquireLock(lockPath, { runId: 'run-hb' });
  const first = readLock(lockPath).heartbeatAt;
  const stop = startHeartbeat(lockPath, info, 25);
  t.after(() => stop());
  assert.equal(await waitFor(() => readLock(lockPath).heartbeatAt !== first, 2000), true);
  stop();
  assert.equal(updateLockChild(lockPath, info, 4321, process.platform === 'win32' ? null : 4321), true);
  let meta = readLock(lockPath);
  assert.equal(meta.childPid, 4321);
  assert.equal(meta.childPgid, process.platform === 'win32' ? null : 4321);
  assert.equal(meta.childIdentity === null || typeof meta.childIdentity === 'string', true);
  assert.equal(clearLockChild(lockPath, info), true);
  meta = readLock(lockPath);
  assert.equal(meta.childPid, null);
  assert.equal(meta.childPgid, null);
  assert.equal(meta.childIdentity, null);
  assert.equal(updateLockChild(lockPath, { ...info, token: 'other' }, 1, null), false);
  releaseLock(lockPath, info);
});

async function runWorkers(t, dir, count, holdMs, { staleLock = null } = {}) {
  const lockPath = path.join(dir, 'active.lock');
  if (staleLock) writeLock(lockPath, staleLock);
  const children = [];
  const ready = [];
  const barrier = path.join(dir, 'barrier');
  t.after(() => { for (const c of children) killPid(c.pid); });
  for (let i = 0; i < count; i++) {
    const readyFile = path.join(dir, 'ready-' + i);
    ready.push(readyFile);
    const c = spawn(process.execPath, [LOCK_WORKER, lockPath, readyFile, barrier, String(holdMs), String(i)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    children.push(c);
  }
  const allReady = await waitFor(() => ready.every(f => fs.existsSync(f)), 5000);
  assert.equal(allReady, true, 'all workers must reach barrier');
  fs.writeFileSync(barrier, 'go');
  const results = await Promise.all(children.map(c => new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    c.stdout.on('data', d => { out += d; });
    c.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { killPid(c.pid); reject(new Error('worker timeout: ' + out + err)); }, 10000);
    c.on('close', code => {
      clearTimeout(timer);
      try { resolve({ code, ...JSON.parse(out) }); }
      catch (e) { reject(new Error('worker parse failed code=' + code + ' out=' + out + ' err=' + err)); }
    });
  })));
  return { lockPath, results };
}

function assertNoOverlap(results) {
  const acquired = results.filter(r => r.acquired);
  assert.ok(acquired.length >= 1, 'at least one worker must acquire the lock');
  for (const r of acquired) {
    assert.equal(typeof r.start, 'number');
    assert.equal(typeof r.end, 'number');
    assert.ok(r.end >= r.start);
  }
  for (let i = 0; i < acquired.length; i++) {
    for (let j = i + 1; j < acquired.length; j++) {
      const a = acquired[i];
      const b = acquired[j];
      const overlap = a.start < b.end && b.start < a.end;
      assert.equal(overlap, false, 'lock holders must not overlap: ' + JSON.stringify([a, b]));
    }
  }
}

test('concurrent lock acquisition race across processes is mutually exclusive', { timeout: 30000 }, async (t) => {
  const dir = makeTempDir(t);
  const { lockPath, results } = await runWorkers(t, dir, 3, 300);
  assertNoOverlap(results);
  for (const r of results.filter(x => !x.acquired)) {
    assert.match(r.error, /Run is locked by live process PID/);
  }
  assert.equal(fs.existsSync(lockPath), false);
});

test('concurrent stale lock reclaim race archives once and never double-holds', { timeout: 30000 }, async (t) => {
  const dir = makeTempDir(t);
  const deadPid = getDeadPid();
  const stale = lockMeta({ token: 'stale-race', pid: deadPid, processIdentity: null });
  const { lockPath, results } = await runWorkers(t, dir, 3, 350, { staleLock: stale });
  assertNoOverlap(results);
  const archives = fs.readdirSync(dir).filter(n => n.startsWith('active.lock.stale.'));
  assert.equal(archives.length, 1, 'stale lock must be archived exactly once');
  assert.equal(fs.readdirSync(dir).some(n => n.endsWith('.tmp') || n.endsWith('.reclaim')), false, 'no temp/reclaim leftovers after race');
  for (const r of results.filter(x => !x.acquired)) {
    assert.match(r.error, /Run is locked by live process PID|Failed to archive stale lock|Unable to acquire lock/);
  }
  assert.equal(fs.existsSync(lockPath), false);
});

test('lock publication leaves no temp files and failed acquire leaves only active.lock', (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');

  const info = acquireLock(lockPath, { runId: 'publish-1' });
  assert.deepEqual(fs.readdirSync(dir), ['active.lock']);
  assert.equal(fs.readdirSync(dir).some(n => n.endsWith('.tmp') || n.endsWith('.reclaim')), false);
  const raw = fs.readFileSync(lockPath, 'utf8');

  assert.throws(() => acquireLock(lockPath, { runId: 'publish-2' }), /Run is locked by live process PID/);
  assert.deepEqual(fs.readdirSync(dir), ['active.lock'], 'failed acquire against live lock must not leave temp files');
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  assert.equal(releaseLock(lockPath, info), true);
  assert.deepEqual(fs.readdirSync(dir), []);

  // Corrupt existing lock: failure classification must also clean up its temp file.
  const rawCorrupt = writeLock(lockPath, 'not-json{{{');
  assert.throws(() => acquireLock(lockPath, { runId: 'publish-3' }), /exists but is corrupt/);
  assert.deepEqual(fs.readdirSync(dir), ['active.lock']);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawCorrupt);

  // Foreign-host lock: failure leaves only active.lock.
  const foreign = lockMeta({ hostname: os.hostname() + '-other-host' });
  const rawForeign = writeLock(lockPath, foreign);
  assert.throws(() => acquireLock(lockPath, { runId: 'publish-4' }), /belongs to another host/);
  assert.deepEqual(fs.readdirSync(dir), ['active.lock']);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawForeign);
});

test('stale lock metadata with cleanupUnconfirmed true refuses automatic reclaim', async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const deadPid = getDeadPid();
  assert.equal(await waitFor(() => !isAlive(deadPid), 2000), true);
  const meta = lockMeta({
    token: 'VEIL_TOKEN_C1UNCNF1',
    pid: deadPid,
    processIdentity: null,
    cleanupUnconfirmed: true
  });
  assert.deepEqual(validateLockMetadata(meta), meta);
  const raw = writeLock(lockPath, meta);
  assert.throws(
    () => acquireLock(lockPath, { runId: 'reclaim-attempt' }),
    /cleanupUnconfirmed\).*Verify no agent or descendant process is running.*manually/
  );
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw, 'lock must remain unchanged');
  assert.deepEqual(fs.readdirSync(dir), ['active.lock']);
});

test('lock metadata without cleanupUnconfirmed remains valid and reclaimable', async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const deadPid = getDeadPid();
  assert.equal(await waitFor(() => !isAlive(deadPid), 2000), true);

  const withoutField = lockMeta({ token: 'VEIL_TOKEN_W1TH0UT1', pid: deadPid, processIdentity: null });
  assert.equal(Object.hasOwn(withoutField, 'cleanupUnconfirmed'), false);
  assert.deepEqual(validateLockMetadata(withoutField), withoutField);
  writeLock(lockPath, withoutField);
  const info1 = acquireLock(lockPath, { runId: 'reclaim-no-field' });
  assert.equal(fs.readdirSync(dir).filter(n => n.startsWith('active.lock.stale.')).length, 1);
  assert.equal(fs.readdirSync(dir).some(n => n.endsWith('.tmp') || n.endsWith('.reclaim')), false);
  releaseLock(lockPath, info1);

  const explicitFalse = lockMeta({
    token: 'VEIL_TOKEN_F4LSE001',
    pid: deadPid,
    processIdentity: null,
    cleanupUnconfirmed: false
  });
  assert.deepEqual(validateLockMetadata(explicitFalse), explicitFalse);
  writeLock(lockPath, explicitFalse);
  const info2 = acquireLock(lockPath, { runId: 'reclaim-explicit-false' });
  assert.equal(fs.readdirSync(dir).filter(n => n.startsWith('active.lock.stale.')).length, 2);
  releaseLock(lockPath, info2);
});

test('non-boolean cleanupUnconfirmed is rejected by metadata validation and updateLock', (t) => {
  for (const bad of ['yes', 1, 0, null, {}, []]) {
    const meta = lockMeta({ cleanupUnconfirmed: bad });
    assert.throws(() => validateLockMetadata(meta), /invalid or corrupt/, 'validation for ' + String(bad));
  }

  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const info = acquireLock(lockPath, { runId: 'cleanup-field' });
  const raw = fs.readFileSync(lockPath, 'utf8');
  for (const bad of ['yes', 1, 0, null]) {
    assert.throws(
      () => updateLock(lockPath, info, { cleanupUnconfirmed: bad }),
      /Invalid lock cleanupUnconfirmed value: expected boolean/,
      'update for ' + String(bad)
    );
    assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  }
  assert.equal(updateLock(lockPath, info, { cleanupUnconfirmed: true }), true);
  let meta = readLock(lockPath);
  assert.equal(meta.cleanupUnconfirmed, true);
  assert.deepEqual(validateLockMetadata(meta), meta);
  assert.equal(updateLock(lockPath, info, { cleanupUnconfirmed: false }), true);
  assert.equal(readLock(lockPath).cleanupUnconfirmed, false);
  assert.equal(releaseLock(lockPath, info), true);
  assert.deepEqual(fs.readdirSync(dir), []);

  // Existing lock file with non-boolean cleanupUnconfirmed is rejected on read/classify.
  const dir2 = makeTempDir(t);
  const lockPath2 = path.join(dir2, 'active.lock');
  const badMeta = lockMeta({ pid: getDeadPid(), processIdentity: null, cleanupUnconfirmed: 'true' });
  const rawBad = writeLock(lockPath2, badMeta);
  assert.throws(() => acquireLock(lockPath2, { runId: 'classify-bad' }), /invalid or corrupt/);
  assert.equal(fs.readFileSync(lockPath2, 'utf8'), rawBad);
  assert.deepEqual(fs.readdirSync(dir2), ['active.lock']);
});

test('C2 stale owner update/clear/release/heartbeat leave new owner lock bytes untouched', { timeout: 30000 }, async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const infoA = acquireLock(lockPath, { runId: 'owner-a' });
  // Simulate another owner replacing the lock file.
  const metaB = lockMeta({ token: 'VEIL_TOKEN_NEWOWNER1', runId: 'owner-b', pid: process.pid });
  const rawB = writeLock(lockPath, metaB);
  assert.equal(updateLock(lockPath, infoA, { heartbeatAt: '2026-02-02T00:00:00.000Z' }), false);
  assert.equal(updateLockChild(lockPath, infoA, 1234, null), false);
  assert.equal(clearLockChild(lockPath, infoA), false);
  assert.equal(releaseLock(lockPath, infoA), false);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawB, 'new owner lock must be byte-identical');
  const stop = startHeartbeat(lockPath, infoA, 20);
  await new Promise(r => setTimeout(r, 120));
  stop();
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawB, 'stale heartbeat must not modify new owner lock');
  const infoB = { runId: 'owner-b', token: 'VEIL_TOKEN_NEWOWNER1' };
  // B's release only needs runId+token in this simulation; validate against file metadata.
  assert.equal(releaseLock(lockPath, infoB), true);
  assert.equal(fs.existsSync(lockPath), false);
});

test('C2 two-process deterministic ownership: stale owner A cannot commit state or release owner B lock', { timeout: 40000 }, async (t) => {
  const dir = makeTempDir(t);
  const runsDir = path.join(dir, 'runs');
  const id = 'two-owner-run';
  const runDir = path.join(runsDir, id);
  fs.mkdirSync(runDir, { recursive: true });
  const cfg = {
    adapter: { command: process.execPath, args: ['-e', ''], authEnv: 'SWARMKIT_TEST_AUTH', promptTransport: 'stdin' },
    limits: { timeoutSeconds: 10, maxLaunches: 2, maxOutputBytes: 4096 },
    roles: { backend: 'b' }
  };
  const task = { id: 'task-a', role: 'backend', dependsOn: [], goal: 'x' };
  const state = {
    schemaVersion: 1, id, mode: 'demo', name: 'two owner', createdAt: ISO, config: cfg,
    tasks: [task], launches: 0, attempts: [], handoffs: [],
    results: { 'task-a': { status: 'pending' } }
  };
  writeManifest(runDir, state);
  saveState(runDir, state, null);

  const lockPath = path.join(runDir, 'active.lock');
  const readyFile = path.join(dir, 'owner-a.ready');
  const barrierFile = path.join(dir, 'owner-a.go');
  const resultFile = path.join(dir, 'owner-a.result');
  const child = spawn(process.execPath, [LOCK_OWNER, lockPath, runDir, readyFile, barrierFile, resultFile, 'owner-a'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  t.after(async () => { await killPidVerified(child.pid, 5000); });
  assert.equal(await waitFor(() => fs.existsSync(readyFile), 6000), true, 'owner A must acquire lock');
  const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
  // Owner B replaces the lock deterministically while A is paused at the barrier.
  const metaB = {
    version: 1, runId: 'owner-b', token: 'VEIL_TOKEN_OWNERB01', pid: process.pid,
    hostname: os.hostname(), createdAt: ISO, heartbeatAt: ISO, processIdentity: processIdentity(process.pid),
    childPid: null, childPgid: null, childIdentity: null, cleanupUnconfirmed: false
  };
  // Remove A's lock and publish B's (simulating recovery by a second owner).
  fs.unlinkSync(lockPath);
  fs.writeFileSync(lockPath, JSON.stringify(metaB, null, 2) + '\n');
  const bState = loadStateWithMeta(runDir).state;
  bState.launches = 1;
  bState.results['task-a'] = {
    status: 'completed', attempt: 1, startedAt: ISO, finishedAt: ISO, exitCode: 0, signal: null,
    timedOut: false, truncated: false, error: '', elapsedMs: 0, ok: true,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  };
  bState.attempts = [{
    taskId: 'task-a', attempt: 1, status: 'completed', startedAt: ISO, finishedAt: ISO, exitCode: 0,
    signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  }];
  commitStateLocked(runDir, { runId: 'owner-b', token: 'VEIL_TOKEN_OWNERB01' }, bState, null, 1);
  const stateBytesAfterB = fs.readFileSync(path.join(runDir, 'state.json'), 'utf8');
  const lockBytesAfterB = fs.readFileSync(lockPath, 'utf8');

  fs.writeFileSync(barrierFile, 'go');
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { killPid(child.pid); reject(new Error('owner A timeout')); }, 15000);
    child.on('close', c => { clearTimeout(timer); resolve(c); });
  });
  assert.equal(code, 0);
  const out = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  assert.equal(out.commit, false, 'stale owner A must not commit state: ' + JSON.stringify(out));
  assert.equal(out.commitCode, 'LOCK_LOST');
  assert.equal(out.release, false, 'stale owner A must not release B lock');
  assert.equal(out.update, false, 'stale owner A must not update B lock');
  assert.equal(fs.readFileSync(path.join(runDir, 'state.json'), 'utf8'), stateBytesAfterB, 'B state must be unchanged');
  assert.equal(fs.readFileSync(lockPath, 'utf8'), lockBytesAfterB, 'B lock must be unchanged');
  // B can now release cleanly.
  assert.equal(releaseLock(lockPath, { runId: 'owner-b', token: 'VEIL_TOKEN_OWNERB01' }), true);
  assert.equal(fs.existsSync(lockPath), false);
});

test('C2 commitStateLocked rejects stale state revision and missing lock', (t) => {
  const dir = makeTempDir(t);
  const runsDir = path.join(dir, 'runs');
  const id = 'rev-run';
  const runDir = path.join(runsDir, id);
  fs.mkdirSync(runDir, { recursive: true });
  const cfg = {
    adapter: { command: process.execPath, args: ['-e', ''], authEnv: 'SWARMKIT_TEST_AUTH', promptTransport: 'stdin' },
    limits: { timeoutSeconds: 10, maxLaunches: 2, maxOutputBytes: 4096 },
    roles: { backend: 'b' }
  };
  const task = { id: 'task-a', role: 'backend', dependsOn: [], goal: 'x' };
  const state = {
    schemaVersion: 1, id, mode: 'demo', name: 'rev', createdAt: ISO, config: cfg,
    tasks: [task], launches: 0, attempts: [], handoffs: [],
    results: { 'task-a': { status: 'pending' } }
  };
  writeManifest(runDir, state);
  saveState(runDir, state, null);
  const lockPath = path.join(runDir, 'active.lock');
  const info = acquireLock(lockPath, { runId: id });
  assert.throws(
    () => commitStateLocked(runDir, info, structuredClone(state), null, 99),
    e => e && e.code === 'STALE_STATE'
  );
  assert.equal(loadStateWithMeta(runDir).revision, 1);
  releaseLock(lockPath, info);
  assert.throws(
    () => commitStateLocked(runDir, info, structuredClone(state), null, 1),
    e => e && e.code === 'LOCK_LOST'
  );
});

test('A --recover-lock archives lock and sidecar and acquires a new lock only when confirmed dead', async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const deadPid = getDeadPid();
  assert.equal(await waitFor(() => !isAlive(deadPid), 2000), true);
  const stale = lockMeta({ token: 'VEIL_TOKEN_STALE001', pid: deadPid, processIdentity: null, cleanupUnconfirmed: true, childPid: null });
  const rawStale = writeLock(lockPath, stale);
  const sidecar = writeCleanupUnconfirmedSidecar(lockPath, { runId: 'run-1', token: 'VEIL_TOKEN_STALE001' }, 'descendant cleanup unconfirmed');
  const rawSidecar = fs.readFileSync(sidecar, 'utf8');

  // Without recoverLock, sidecar blocks.
  assert.throws(() => acquireLock(lockPath, { runId: 'run-1' }), /sidecar|cleanupUnconfirmed/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawStale);
  assert.equal(fs.readFileSync(sidecar, 'utf8'), rawSidecar);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['active.lock', 'active.lock.cleanup-unconfirmed']);

  // With recoverLock, lock and sidecar are archived and a fresh lock is acquired.
  const info = acquireLock(lockPath, { runId: 'run-1', recoverLock: true });
  assert.ok(info.token);
  const archivedLock = fs.readdirSync(dir).filter(n => n.startsWith('active.lock.recovered.'));
  const archivedSidecar = fs.readdirSync(dir).filter(n => n.startsWith('active.lock.cleanup-unconfirmed.recovered.'));
  assert.equal(archivedLock.length, 1);
  assert.equal(archivedSidecar.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, archivedLock[0]), 'utf8'), rawStale);
  assert.equal(fs.readFileSync(path.join(dir, archivedSidecar[0]), 'utf8'), rawSidecar);
  assert.equal(releaseLock(lockPath, info), true);
  assert.equal(fs.existsSync(sidecar), false);
});

test('A --recover-lock refuses when recorded owner or child is still alive', async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const live = lockMeta({ cleanupUnconfirmed: true });
  const raw = writeLock(lockPath, live);
  writeCleanupUnconfirmedSidecar(lockPath, { runId: 'run-1', token: live.token }, 'alive owner');
  assert.throws(() => acquireLock(lockPath, { runId: 'run-1', recoverLock: true }), /live process PID|still alive/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), raw);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['active.lock', 'active.lock.cleanup-unconfirmed']);

  // Child alive check with dead owner.
  const dir2 = makeTempDir(t);
  const lockPath2 = path.join(dir2, 'active.lock');
  const deadPid = getDeadPid();
  const child = spawn(process.execPath, [ADAPTER, 'hold-pipes', '4000'], { stdio: 'ignore', windowsHide: true });
  t.after(async () => { await killPidVerified(child.pid, 6000); });
  assert.equal(await waitFor(() => isAlive(child.pid), 3000), true);
  writeLock(lockPath2, lockMeta({ token: 'VEIL_TOKEN_STALE002', pid: deadPid, processIdentity: null, cleanupUnconfirmed: true, childPid: child.pid }));
  assert.throws(() => acquireLock(lockPath2, { runId: 'run-3', recoverLock: true }), /recorded child PID/);
});

test('C2 stale owner cannot create a cleanup-unconfirmed sidecar for a new owner lock', (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const infoA = acquireLock(lockPath, { runId: 'owner-a' });
  const metaB = lockMeta({ token: 'VEIL_TOKEN_...', runId: 'owner-b', pid: process.pid });
  const rawB = writeLock(lockPath, metaB);
  const sidecar = writeCleanupUnconfirmedSidecar(lockPath, infoA, 'stale owner');
  assert.equal(sidecar, null, 'stale owner must not create sidecar');
  assert.equal(fs.existsSync(lockPath + '.cleanup-unconfirmed'), false, 'sidecar must not exist');
  assert.equal(fs.readFileSync(lockPath, 'utf8'), rawB, 'new owner lock bytes must be unchanged');
  assert.equal(releaseLock(lockPath, { runId: 'owner-b', token: 'VEIL_TOKEN_...' }), true);
});

function sidecarMeta(deadPid, overrides = {}) {
  return {
    version: 1,
    runId: 'run-1',
    token: 'VEIL_TOKEN_R1SYNTH01',
    hostname: os.hostname(),
    pid: deadPid,
    childPid: null,
    childPgid: null,
    createdAt: ISO,
    reason: 'synthetic R1 recovery metadata',
    ...overrides
  };
}

function assertRecoveryRejected(dir, lockPath, acquireOpts, pattern, label) {
  const sp = lockPath + '.cleanup-unconfirmed';
  const sidecarBefore = fs.existsSync(sp) ? fs.readFileSync(sp, 'utf8') : null;
  const lockBefore = fs.existsSync(lockPath) ? fs.readFileSync(lockPath, 'utf8') : null;
  const beforeNames = fs.readdirSync(dir).sort();
  assert.throws(() => acquireLock(lockPath, acquireOpts), pattern, label);
  if (sidecarBefore !== null) assert.equal(fs.readFileSync(sp, 'utf8'), sidecarBefore, label + ': sidecar evidence must be preserved');
  if (lockBefore !== null) assert.equal(fs.readFileSync(lockPath, 'utf8'), lockBefore, label + ': original lock must be preserved');
  assert.deepEqual(fs.readdirSync(dir).sort(), beforeNames, label + ': rejected recovery must not add archive/temp/lock files');
  const recovered = fs.readdirSync(dir).filter(n => n.includes('.recovered.') || n.endsWith('.tmp') || n.endsWith('.reclaim'));
  assert.deepEqual(recovered, [], label + ': rejected recovery must not archive or acquire lock');
}

test('R1 standalone sidecar recovery validates metadata identity and liveness before filesystem changes', async (t) => {
  const deadPid = getDeadPid();
  assert.equal(await waitFor(() => !isAlive(deadPid), 2000), true);
  const badCases = [
    ['version 999', sidecarMeta(deadPid, { version: 999 }), /invalid or ambiguous metadata/],
    ['version string', sidecarMeta(deadPid, { version: '1' }), /invalid or ambiguous metadata/],
    ['missing version', (() => { const m = sidecarMeta(deadPid); delete m.version; return m; })(), /invalid or ambiguous metadata/],
    ['invalid runId type', sidecarMeta(deadPid, { runId: 42 }), /invalid or ambiguous metadata/],
    ['invalid runId empty', sidecarMeta(deadPid, { runId: '' }), /invalid or ambiguous metadata/],
    ['invalid runId path', sidecarMeta(deadPid, { runId: '../other' }), /invalid or ambiguous metadata/],
    ['mismatched runId', sidecarMeta(deadPid, { runId: 'other-run' }), /runId does not match this run/],
    ['invalid token type', sidecarMeta(deadPid, { token: 7 }), /invalid or ambiguous metadata/],
    ['invalid token empty', sidecarMeta(deadPid, { token: '' }), /invalid or ambiguous metadata/],
    ['invalid token whitespace', sidecarMeta(deadPid, { token: 'bad token' }), /invalid or ambiguous metadata/],
    ['owner pid string', sidecarMeta(deadPid, { pid: String(deadPid) }), /invalid or ambiguous metadata/],
    ['owner pid float', sidecarMeta(deadPid, { pid: 12.5 }), /invalid or ambiguous metadata/],
    ['owner pid zero', sidecarMeta(deadPid, { pid: 0 }), /invalid or ambiguous metadata/],
    ['childPid string live', sidecarMeta(deadPid, { childPid: String(process.pid) }), /invalid or ambiguous metadata/],
    ['childPid float', sidecarMeta(deadPid, { childPid: 1.5 }), /invalid or ambiguous metadata/],
    ['childPid zero', sidecarMeta(deadPid, { childPid: 0 }), /invalid or ambiguous metadata/],
    ['childPid missing', (() => { const m = sidecarMeta(deadPid); delete m.childPid; return m; })(), /invalid or ambiguous metadata/],
    ['childPgid string', sidecarMeta(deadPid, { childPgid: String(deadPid) }), /invalid or ambiguous metadata/],
    ['childPgid float', sidecarMeta(deadPid, { childPgid: 2.5 }), /invalid or ambiguous metadata/],
    ['childPgid negative', sidecarMeta(deadPid, { childPgid: -1 }), /invalid or ambiguous metadata/],
    ['childPgid missing', (() => { const m = sidecarMeta(deadPid); delete m.childPgid; return m; })(), /invalid or ambiguous metadata/],
    ['hostname missing', (() => { const m = sidecarMeta(deadPid); delete m.hostname; return m; })(), /invalid or ambiguous metadata/],
    ['hostname non-string', sidecarMeta(deadPid, { hostname: 123 }), /invalid or ambiguous metadata/],
    ['hostname foreign', sidecarMeta(deadPid, { hostname: os.hostname() + '-foreign' }), /belongs to another host/],
    ['createdAt invalid', sidecarMeta(deadPid, { createdAt: 'not-a-time' }), /invalid or ambiguous metadata/],
    ['reason missing', (() => { const m = sidecarMeta(deadPid); delete m.reason; return m; })(), /invalid or ambiguous metadata/],
    ['owner alive', sidecarMeta(deadPid, { pid: process.pid }), /owner PID .* is still alive/],
    ['child alive', sidecarMeta(deadPid, { childPid: process.pid }), /child PID .* is still alive/]
  ];
  if (process.platform === 'win32') {
    badCases.push(['childPgid unverifiable on win32', sidecarMeta(deadPid, { childPgid: deadPid }), /cannot be verified on this platform/]);
  }
  for (const [label, meta, pattern] of badCases) {
    const dir = makeTempDir(t);
    const lockPath = path.join(dir, 'active.lock');
    const sp = lockPath + '.cleanup-unconfirmed';
    fs.writeFileSync(sp, JSON.stringify(meta, null, 2) + '\n');
    assertRecoveryRejected(dir, lockPath, { runId: 'run-1', recoverLock: true }, pattern, label);
    assert.equal(fs.existsSync(lockPath), false, label + ': rejected recovery must not acquire a lock');
  }
});

test('R1 paired lock/sidecar recovery rejects identity mismatch and preserves both files', async (t) => {
  const deadPid = getDeadPid();
  assert.equal(await waitFor(() => !isAlive(deadPid), 2000), true);
  const cases = [
    ['runId mismatch', lockMeta({ runId: 'run-1', token: 'VEIL_TOKEN_PAIR0001', pid: deadPid, processIdentity: null, cleanupUnconfirmed: true }), sidecarMeta(deadPid, { runId: 'run-2', token: 'VEIL_TOKEN_PAIR0001' }), 'run-2', /does not match lock .* metadata \(runId\)/],
    ['token mismatch', lockMeta({ runId: 'run-1', token: 'VEIL_TOKEN_PAIR0001', pid: deadPid, processIdentity: null, cleanupUnconfirmed: true }), sidecarMeta(deadPid, { runId: 'run-1', token: 'VEIL_TOKEN_PAIR0002' }), 'run-1', /does not match lock .* metadata \(token\)/],
    ['childPid mismatch', lockMeta({ runId: 'run-1', token: 'VEIL_TOKEN_PAIR0001', pid: deadPid, processIdentity: null, cleanupUnconfirmed: true, childPid: null }), sidecarMeta(deadPid, { runId: 'run-1', token: 'VEIL_TOKEN_PAIR0001', childPid: deadPid }), 'run-1', /does not match lock .* metadata \(childPid\)/],
    ['hostname mismatch foreign', lockMeta({ runId: 'run-1', token: 'VEIL_TOKEN_PAIR0001', pid: deadPid, processIdentity: null, cleanupUnconfirmed: true }), sidecarMeta(deadPid, { runId: 'run-1', token: 'VEIL_TOKEN_PAIR0001', hostname: os.hostname() + '-foreign' }), 'run-1', /belongs to another host/]
  ];
  for (const [label, lock, sidecar, acquireRunId, pattern] of cases) {
    const dir = makeTempDir(t);
    const lockPath = path.join(dir, 'active.lock');
    const sp = lockPath + '.cleanup-unconfirmed';
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
    fs.writeFileSync(sp, JSON.stringify(sidecar, null, 2) + '\n');
    assertRecoveryRejected(dir, lockPath, { runId: acquireRunId, recoverLock: true }, pattern, label);
  }
});

test('R1 standalone recoverable sidecar archives evidence and acquires a fresh lock', async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'active.lock');
  const deadPid = getDeadPid();
  assert.equal(await waitFor(() => !isAlive(deadPid), 2000), true);
  const sp = lockPath + '.cleanup-unconfirmed';
  const rawSidecar = JSON.stringify(sidecarMeta(deadPid), null, 2) + '\n';
  fs.writeFileSync(sp, rawSidecar);
  const info = acquireLock(lockPath, { runId: 'run-1', recoverLock: true });
  assert.equal(readLock(lockPath).token, info.token);
  const archived = fs.readdirSync(dir).filter(n => n.startsWith('active.lock.cleanup-unconfirmed.recovered.'));
  assert.equal(archived.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, archived[0]), 'utf8'), rawSidecar);
  assert.equal(fs.existsSync(sp), false);
  assert.equal(releaseLock(lockPath, info), true);
});
