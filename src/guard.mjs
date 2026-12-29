import fs from 'node:fs';

// Cross-process critical-section guard for lock/state mutations.
// Uses an atomic mkdir directory as the mutex; callers must never nest guards
// for the same lock path.
const sleepCell = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  if (ms <= 0) return;
  try {
    Atomics.wait(sleepCell, 0, 0, ms);
  } catch {
    // Fallback bounded busy wait if Atomics.wait is unavailable.
    const end = Date.now() + ms;
    while (Date.now() < end) { /* spin */ }
  }
}

export function guardPathFor(lockPath) {
  return lockPath + '.reclaim';
}

export function withLockGuard(lockPath, fn, { timeoutMs = 5000 } = {}) {
  const guardPath = guardPathFor(lockPath);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      fs.mkdirSync(guardPath, { mode: 0o700 });
      break;
    } catch (e) {
      const retryable = e && (e.code === 'EEXIST' || e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EBUSY');
      if (!retryable) {
        const msg = e && e.message ? e.message : String(e);
        throw new Error('Failed to acquire lock guard ' + guardPath + ': ' + msg + '. Verify no agent process is running before removing it manually.');
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('Lock guard ' + guardPath + ' is held by another process; refusing concurrent lock/state operation. Verify no agent process is running, then remove the stale guard directory manually.');
      }
      sleepSync(Math.min(25, remaining));
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmdirSync(guardPath); } catch {}
  }
}
