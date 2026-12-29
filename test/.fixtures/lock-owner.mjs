import fs from 'node:fs';
import { acquireLock, releaseLock } from '../../src/lock.mjs';
import { commitStateLocked, loadStateWithMeta } from '../../src/checkpoint.mjs';

// Deterministic two-process lock ownership fixture (owner A).
// Args: lockPath runDir readyFile barrierFile resultFile runId
const [lockPath, runDir, readyFile, barrierFile, resultFile, runId] = process.argv.slice(2);

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const token = acquireLock(lockPath, { runId });
const meta = loadStateWithMeta(runDir);
fs.writeFileSync(readyFile, JSON.stringify({ pid: process.pid, token: token.token }));

const deadline = Date.now() + 15000;
while (!fs.existsSync(barrierFile) && Date.now() < deadline) await sleep(5);

const out = { token: token.token, commit: null, commitCode: null, update: null, release: null, error: '' };
try {
  const state = meta.state;
  // Deliberately plausible but stale-owner completion state.
  state.results['task-a'] = {
    status: 'completed', attempt: 1, startedAt: state.createdAt, finishedAt: state.createdAt,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0, ok: true,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  };
  state.launches = 1;
  state.attempts = [{
    taskId: 'task-a', attempt: 1, status: 'completed', startedAt: state.createdAt, finishedAt: state.createdAt,
    exitCode: 0, signal: null, timedOut: false, truncated: false, error: '', elapsedMs: 0,
    log: 'task-a-attempt-1.log', promptFile: 'task-a-attempt-1.prompt.txt'
  }];
  commitStateLocked(runDir, token, state, null, meta.revision);
  out.commit = true;
} catch (e) {
  out.commit = false;
  out.commitCode = e && e.code ? e.code : 'ERROR';
  out.error = e && e.message ? e.message : String(e);
}
try {
  out.update = (await import('../src/lock.mjs')).updateLock(lockPath, token, { heartbeatAt: new Date().toISOString() });
} catch { out.update = false; }
try {
  out.release = releaseLock(lockPath, token);
} catch (e) {
  out.release = false;
  out.error += '; release error: ' + (e && e.message ? e.message : String(e));
}
fs.writeFileSync(resultFile, JSON.stringify(out));
