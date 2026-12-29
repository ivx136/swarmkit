import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFile, writeFileSynced } from './checkpoint.mjs';
import { withLockGuard } from './guard.mjs';

export { withLockGuard };

const now = () => new Date().toISOString();
const die = m => { throw new Error(m); };
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export const SIDECAR_SUFFIX = '.cleanup-unconfirmed';

export function sidecarPathFor(lockPath) {
  return lockPath + SIDECAR_SUFFIX;
}

// Linux-only /proc start time. Windows/macOS have no portable equivalent, so
// live PIDs there are always treated conservatively as the original owner.
export function processIdentity(pid) {
  if (process.platform !== 'linux') return null;
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const close = stat.lastIndexOf(')');
    if (close < 0) return null;
    const rest = stat.slice(close + 2).trim().split(/\s+/);
    const start = rest[19];
    return typeof start === 'string' && /^\d+$/.test(start) ? start : null;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e && e.code === 'ESRCH') return false;
    if (e && e.code === 'EPERM') return true;
    return true; // Unknown liveness is treated conservatively as alive.
  }
}

export function isGroupAlive(pgid) {
  if (process.platform === 'win32') return false;
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    if (e && e.code === 'ESRCH') return false;
    return true; // EPERM or unknown -> conservatively alive.
  }
}

function aliveForReclaim(pid, recordedIdentity) {
  const alive = isProcessAlive(pid);
  if (!alive) return false;
  // On Linux, a differing /proc start time means the PID was reused and the
  // recorded owner is dead. Without identity (Windows/macOS) any live PID is
  // conservatively considered the original owner.
  if (process.platform === 'linux' && typeof recordedIdentity === 'string' && recordedIdentity) {
    const current = processIdentity(pid);
    if (current !== null && current !== recordedIdentity) return false;
  }
  return true;
}

export function validateLockMetadata(meta, lockPath = 'active.lock') {
  const fail = () => die('Lock file ' + lockPath + ' is invalid or corrupt; verify no agent process is running before removing it manually.');
  if (!isPlainObject(meta)) fail();
  if (meta.version !== 1) fail();
  if (typeof meta.runId !== 'string' || !meta.runId) fail();
  if (typeof meta.token !== 'string' || !meta.token) fail();
  if (!Number.isInteger(meta.pid) || meta.pid <= 0) fail();
  if (typeof meta.hostname !== 'string' || !meta.hostname) fail();
  if (typeof meta.createdAt !== 'string' || !meta.createdAt) fail();
  if (typeof meta.heartbeatAt !== 'string' || !meta.heartbeatAt) fail();
  if (!(meta.processIdentity === null || typeof meta.processIdentity === 'string')) fail();
  for (const k of ['childPid', 'childPgid']) {
    if (!(meta[k] === null || (Number.isInteger(meta[k]) && meta[k] > 0))) fail();
  }
  if (!(meta.childIdentity === null || typeof meta.childIdentity === 'string')) fail();
  if (Object.hasOwn(meta, 'cleanupUnconfirmed') && typeof meta.cleanupUnconfirmed !== 'boolean') fail();
  return meta;
}

function readExistingLock(lockPath) {
  let raw;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    die('Lock file ' + lockPath + ' exists but cannot be read (' + e.message + '); verify no agent process is running before removing it manually.');
  }
  let meta;
  try {
    meta = JSON.parse(raw);
  } catch {
    die('Lock file ' + lockPath + ' exists but is corrupt; verify no agent process is running before removing it manually.');
  }
  validateLockMetadata(meta, lockPath);
  return meta;
}

function assertReclaimableStale(meta, lockPath, { recoverLock = false } = {}) {
  if (meta.hostname !== os.hostname()) {
    die('Lock file ' + lockPath + ' belongs to another host (' + meta.hostname + '); refusing to reclaim it. Verify no agent process is running before manual removal.');
  }
  if (meta.cleanupUnconfirmed === true && !recoverLock) {
    die('Lock ' + lockPath + ' was retained because process cleanup was not confirmed (cleanupUnconfirmed). Verify no agent or descendant process is running, then remove or archive the lock manually after confirmation, or rerun resume with --recover-lock.');
  }
  if (aliveForReclaim(meta.pid, meta.processIdentity)) {
    die('Run is locked by live process PID ' + meta.pid + ' (lock: ' + lockPath + '). Verify no agent process is running before removing it manually.');
  }
  if (meta.childPid !== null && aliveForReclaim(meta.childPid, meta.childIdentity)) {
    die('Lock ' + lockPath + ': owner PID ' + meta.pid + ' is gone but recorded child PID ' + meta.childPid + ' is still alive; refusing to treat the lock as stale. Verify no agent process is running before manual removal.');
  }
  if (process.platform !== 'win32' && meta.childPgid !== null && isGroupAlive(meta.childPgid)) {
    die('Lock ' + lockPath + ': owner PID ' + meta.pid + ' is gone but recorded child process group ' + meta.childPgid + ' is still alive; refusing to treat the lock as stale. Verify no agent process is running before manual removal.');
  }
}

function restoreArchivedLock(archive, lockPath) {
  try {
    if (!fs.existsSync(lockPath)) fs.renameSync(archive, lockPath);
  } catch {
    // Best-effort restoration only when it is safe (original lock path absent).
  }
}

function archiveStaleLockLocked(lockPath) {
  const meta = readExistingLock(lockPath);
  if (!meta) return false;
  assertReclaimableStale(meta, lockPath);
  const archive = lockPath + '.stale.' + randomUUID();
  try {
    fs.renameSync(lockPath, archive);
  } catch (e) {
    if (e && e.code === 'ENOENT') return false;
    die('Failed to archive stale lock ' + lockPath + ': ' + e.message + '. Verify no agent process is running before manual removal.');
  }
  let archived = null;
  let verifyError = null;
  try {
    archived = readExistingLock(archive);
  } catch (e) {
    verifyError = e.message;
  }
  if (verifyError || !archived) {
    restoreArchivedLock(archive, lockPath);
    die('Failed to archive stale lock ' + lockPath + ': archived lock could not be verified (' + (verifyError || 'missing') + ').');
  }
  if (archived.token !== meta.token || archived.pid !== meta.pid || archived.createdAt !== meta.createdAt) {
    restoreArchivedLock(archive, lockPath);
    die('Failed to archive stale lock ' + lockPath + ': archived lock metadata did not match the observed stale lock.');
  }
  return true;
}

function readSidecar(lockPath) {
  const sp = sidecarPathFor(lockPath);
  let raw;
  try {
    raw = fs.readFileSync(sp, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    die('Cleanup-unconfirmed sidecar ' + sp + ' exists but cannot be read (' + e.message + '); verify no agent or descendant process is running before removing it manually.');
  }
  let meta;
  try {
    meta = JSON.parse(raw);
  } catch {
    die('Cleanup-unconfirmed sidecar ' + sp + ' is corrupt; verify no agent or descendant process is running before removing it manually.');
  }
  validateSidecarMetadata(meta, sp);
  return { path: sp, meta };
}

const SIDECAR_KEYS = new Set([
  'version', 'runId', 'token', 'hostname', 'pid', 'childPid', 'childPgid',
  'createdAt', 'reason'
]);
const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

function isPositivePidValue(v) {
  return Number.isInteger(v) && v > 0 && v <= 2147483647;
}

function isIsoTimestamp(v) {
  return typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v) &&
    !Number.isNaN(Date.parse(v));
}

function validateSidecarMetadata(meta, sp) {
  const fail = (reason) => die('Cleanup-unconfirmed sidecar ' + sp + ' has invalid or ambiguous metadata (' + reason + '); refusing automatic recovery. Verify no agent or descendant process is running before removing it manually.');
  if (!isPlainObject(meta)) fail('not an object');
  for (const key of Object.keys(meta)) {
    if (!SIDECAR_KEYS.has(key)) fail('unexpected field ' + key);
  }
  if (meta.version !== 1) fail('unsupported metadata version');
  if (typeof meta.runId !== 'string' || !RUN_ID_PATTERN.test(meta.runId)) fail('invalid runId');
  if (typeof meta.token !== 'string' || !meta.token || meta.token.length > 256 || /[\x00-\x1f\x7f\s]/.test(meta.token)) {
    fail('invalid token');
  }
  if (typeof meta.hostname !== 'string' || !meta.hostname.trim()) fail('invalid hostname');
  if (!isPositivePidValue(meta.pid)) fail('invalid owner PID type');
  if (!Object.hasOwn(meta, 'childPid') || !(meta.childPid === null || isPositivePidValue(meta.childPid))) {
    fail('invalid child PID type');
  }
  if (!Object.hasOwn(meta, 'childPgid') || !(meta.childPgid === null || isPositivePidValue(meta.childPgid))) {
    fail('invalid child process group type');
  }
  if (!isIsoTimestamp(meta.createdAt)) fail('invalid createdAt');
  if (typeof meta.reason !== 'string' || !meta.reason.trim()) fail('invalid reason');
  return meta;
}

function assertRecoveryPair(lockMeta, sidecar, lockPath) {
  const meta = sidecar.meta;
  const mismatches = [];
  if (lockMeta.runId !== meta.runId) mismatches.push('runId');
  if (lockMeta.token !== meta.token) mismatches.push('token');
  if (lockMeta.hostname !== meta.hostname) mismatches.push('hostname');
  if (lockMeta.pid !== meta.pid) mismatches.push('pid');
  if (lockMeta.childPid !== meta.childPid) mismatches.push('childPid');
  if (lockMeta.childPgid !== meta.childPgid) mismatches.push('childPgid');
  if (mismatches.length > 0) {
    die('Cleanup-unconfirmed sidecar ' + sidecar.path + ' does not match lock ' + lockPath + ' metadata (' + mismatches.join(', ') + '); refusing recovery. Verify no agent or descendant process is running before manual removal.');
  }
}

function assertSidecarRecoverable(sidecar, lockPath, expectedRunId = null) {
  const { path: sp, meta } = sidecar;
  validateSidecarMetadata(meta, sp);
  if (meta.hostname !== os.hostname()) {
    die('Cleanup-unconfirmed sidecar ' + sp + ' belongs to another host (' + meta.hostname + '); refusing recovery. Verify no agent process is running before manual removal.');
  }
  if (expectedRunId !== null && meta.runId !== expectedRunId) {
    die('Cleanup-unconfirmed sidecar ' + sp + ' runId does not match this run; refusing recovery. Verify no agent process is running before manual removal.');
  }
  if (aliveForReclaim(meta.pid, null)) {
    die('Cleanup-unconfirmed sidecar ' + sp + ': recorded owner PID ' + meta.pid + ' is still alive; refusing recovery.');
  }
  if (meta.childPid !== null && aliveForReclaim(meta.childPid, null)) {
    die('Cleanup-unconfirmed sidecar ' + sp + ': recorded child PID ' + meta.childPid + ' is still alive; refusing recovery.');
  }
  if (meta.childPgid !== null) {
    if (process.platform === 'win32') {
      die('Cleanup-unconfirmed sidecar ' + sp + ': recorded child process group cannot be verified on this platform; refusing recovery.');
    }
    if (isGroupAlive(meta.childPgid)) {
      die('Cleanup-unconfirmed sidecar ' + sp + ': recorded child process group ' + meta.childPgid + ' is still alive; refusing recovery.');
    }
  }
}

function archiveRecoveredSidecarLocked(sidecar) {
  if (!sidecar) return;
  const archive = sidecar.path + '.recovered.' + randomUUID();
  try {
    fs.renameSync(sidecar.path, archive);
  } catch (e) {
    if (!(e && e.code === 'ENOENT')) {
      die('Failed to archive cleanup-unconfirmed sidecar ' + sidecar.path + ': ' + e.message);
    }
  }
  if (fs.existsSync(archive) && !fs.statSync(archive).isFile()) {
    die('Failed to archive cleanup-unconfirmed sidecar ' + sidecar.path + ': archived entry is not a regular file.');
  }
}

function archiveRecoveredLockLocked(lockPath, sidecar, expectedRunId = null) {
  const meta = readExistingLock(lockPath);
  if (meta) {
    assertReclaimableStale(meta, lockPath, { recoverLock: true });
    if (expectedRunId !== null && meta.runId !== expectedRunId) {
      die('Lock file ' + lockPath + ' belongs to a different run; refusing recovery. Verify no agent process is running before manual removal.');
    }
    if (sidecar) {
      assertSidecarRecoverable(sidecar, lockPath, expectedRunId);
      assertRecoveryPair(meta, sidecar, lockPath);
    }
    const archive = lockPath + '.recovered.' + randomUUID();
    try {
      fs.renameSync(lockPath, archive);
    } catch (e) {
      if (!(e && e.code === 'ENOENT')) {
        die('Failed to archive recovered lock ' + lockPath + ': ' + e.message + '. Verify no agent process is running before manual removal.');
      }
    }
    if (fs.existsSync(archive)) {
      let archived = null;
      let verifyError = null;
      try { archived = readExistingLock(archive); } catch (e) { verifyError = e.message; }
      if (verifyError || !archived || archived.token !== meta.token || archived.pid !== meta.pid || archived.createdAt !== meta.createdAt) {
        restoreArchivedLock(archive, lockPath);
        die('Failed to archive recovered lock ' + lockPath + ': archived lock could not be verified.');
      }
    }
  } else if (sidecar) {
    assertSidecarRecoverable(sidecar, lockPath, expectedRunId);
  }
  if (sidecar) archiveRecoveredSidecarLocked(sidecar);
}

export function writeCleanupUnconfirmedSidecar(lockPath, lockInfo, reason) {
  if (!lockInfo || typeof lockInfo.token !== 'string' || typeof lockInfo.runId !== 'string') return null;
  return withLockGuard(lockPath, () => {
    // Verify current lock ownership atomically under the shared guard; a stale
    // owner must not create a sidecar or mark another owner's lock.
    let raw;
    try {
      raw = fs.readFileSync(lockPath, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      throw e;
    }
    let meta;
    try {
      meta = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!isPlainObject(meta) || meta.token !== lockInfo.token || meta.runId !== lockInfo.runId) {
      return null;
    }
    const sp = sidecarPathFor(lockPath);
    const sidecarMeta = {
      version: 1,
      runId: lockInfo.runId,
      token: lockInfo.token,
      hostname: os.hostname(),
      pid: Number.isInteger(meta.pid) ? meta.pid : process.pid,
      childPid: Number.isInteger(meta.childPid) ? meta.childPid : (Number.isInteger(lockInfo.childPid) ? lockInfo.childPid : null),
      childPgid: Number.isInteger(meta.childPgid) ? meta.childPgid : (Number.isInteger(lockInfo.childPgid) ? lockInfo.childPgid : null),
      createdAt: now(),
      reason: typeof reason === 'string' && reason ? reason : 'cleanup unconfirmed'
    };
    try {
      writeFileSynced(sp, JSON.stringify(sidecarMeta, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        // Tolerate an existing sidecar only for the same verified owner.
        let existing = null;
        try { existing = JSON.parse(fs.readFileSync(sp, 'utf8')); } catch { existing = null; }
        if (!isPlainObject(existing) || existing.token !== lockInfo.token || existing.runId !== lockInfo.runId) {
          return null;
        }
      } else {
        throw e;
      }
    }
    const next = { ...meta, cleanupUnconfirmed: true };
    try {
      atomicWriteFile(lockPath, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    } catch (e) {
      // The synced sidecar above remains as a fail-safe blocker for this verified owner.
      const err = new Error('Failed to mark lock cleanupUnconfirmed after writing sidecar ' + sp + ': ' + (e && e.message ? e.message : String(e)));
      err.sidecarPath = sp;
      err.sidecarWritten = true;
      throw err;
    }
    return sp;
  });
}

export function acquireLock(lockPath, { runId, recoverLock = false } = {}) {
  if (typeof runId !== 'string' || !runId) die('acquireLock requires runId');
  const meta = {
    version: 1,
    runId,
    token: randomUUID(),
    pid: process.pid,
    hostname: os.hostname(),
    createdAt: now(),
    heartbeatAt: now(),
    processIdentity: processIdentity(process.pid),
    childPid: null,
    childPgid: null,
    childIdentity: null,
    cleanupUnconfirmed: false
  };
  const lockDir = path.dirname(lockPath);
  const temp = path.join(lockDir, path.basename(lockPath) + '.' + randomUUID() + '.tmp');
  let fd;
  let tempCreated = false;
  try {
    try {
      fd = fs.openSync(temp, 'wx', 0o600);
      tempCreated = true;
      const data = Buffer.from(JSON.stringify(meta, null, 2) + '\n', 'utf8');
      let offset = 0;
      while (offset < data.length) {
        const n = fs.writeSync(fd, data, offset, data.length - offset);
        if (n <= 0) throw new Error('short write');
        offset += n;
      }
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
    } catch (e) {
      throw new Error('Failed to write lock file ' + lockPath + ': ' + e.message);
    }

    return withLockGuard(lockPath, () => {
      // Fail-safe sidecar left by an unconfirmed cleanup blocks automatic reclaim.
      const sidecar = readSidecar(lockPath);
      if (sidecar && !recoverLock) {
        die('Lock cleanup-unconfirmed sidecar ' + sidecar.path + ' exists (cleanupUnconfirmed). Verify no agent or descendant process is running, then recover with --recover-lock or remove it manually after confirmation.');
      }
      if (sidecar && recoverLock) {
        assertSidecarRecoverable(sidecar, lockPath, runId);
        const existing = readExistingLock(lockPath);
        if (existing) {
          assertRecoveryPair(existing, sidecar, lockPath);
          assertReclaimableStale(existing, lockPath, { recoverLock: true });
          if (existing.runId !== runId) {
            die('Lock file ' + lockPath + ' belongs to a different run; refusing recovery. Verify no agent process is running before manual removal.');
          }
          archiveRecoveredLockLocked(lockPath, sidecar, runId);
        } else {
          // Standalone sidecar: validation passed; archive it before publishing a new lock.
          archiveRecoveredSidecarLocked(sidecar);
        }
        try {
          fs.linkSync(temp, lockPath);
        } catch (e) {
          if (e && e.code === 'EEXIST') {
            die('Unable to acquire lock ' + lockPath + ' after recovery: another lock appeared concurrently. Verify no agent process is running before manual removal.');
          }
          die('Failed to publish lock file ' + lockPath + ': ' + (e && e.message ? e.message : String(e)) + ' (hard links may be unsupported on this filesystem; refusing unsafe non-atomic fallback).');
        }
        return meta;
      }

      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          fs.linkSync(temp, lockPath);
          return meta;
        } catch (e) {
          if (e && e.code === 'EEXIST') {
            const observed = readExistingLock(lockPath);
            if (!observed) continue;
            if (recoverLock) {
              assertReclaimableStale(observed, lockPath, { recoverLock: true });
              archiveRecoveredLockLocked(lockPath, null, runId);
              // Retry link after archiving the recovered lock.
              try {
                fs.linkSync(temp, lockPath);
                return meta;
              } catch (e2) {
                if (e2 && e2.code === 'EEXIST') continue;
                die('Failed to publish lock file ' + lockPath + ': ' + (e2 && e2.message ? e2.message : String(e2)) + ' (hard links may be unsupported on this filesystem; refusing unsafe non-atomic fallback).');
              }
            }
            assertReclaimableStale(observed, lockPath);
            archiveStaleLockLocked(lockPath);
            continue;
          }
          die('Failed to publish lock file ' + lockPath + ': ' + (e && e.message ? e.message : String(e)) + ' (hard links may be unsupported on this filesystem; refusing unsafe non-atomic fallback).');
        }
      }
      die('Unable to acquire lock ' + lockPath + '. Verify no agent process is running before removing it manually.');
    });
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    if (tempCreated) {
      try { fs.unlinkSync(temp); } catch {}
    }
  }
}

export function updateLock(lockPath, lockInfo, patch) {
  if (!lockInfo || typeof lockInfo.token !== 'string' || typeof lockInfo.runId !== 'string') return false;
  const allowed = ['heartbeatAt', 'childPid', 'childPgid', 'childIdentity', 'cleanupUnconfirmed'];
  for (const key of Object.keys(patch || {})) {
    if (!allowed.includes(key)) die('Unsupported lock update field: ' + key);
  }
  if (Object.hasOwn(patch || {}, 'cleanupUnconfirmed') && typeof patch.cleanupUnconfirmed !== 'boolean') {
    die('Invalid lock cleanupUnconfirmed value: expected boolean.');
  }
  return withLockGuard(lockPath, () => {
    let raw;
    try {
      raw = fs.readFileSync(lockPath, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return false;
      throw e;
    }
    let meta;
    try {
      meta = JSON.parse(raw);
    } catch {
      return false;
    }
    if (!isPlainObject(meta) || meta.token !== lockInfo.token || meta.runId !== lockInfo.runId) return false;
    Object.assign(meta, patch);
    atomicWriteFile(lockPath, JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
    return true;
  });
}

export function updateLockChild(lockPath, lockInfo, pid, pgid) {
  const validPid = Number.isInteger(pid) && pid > 0;
  return updateLock(lockPath, lockInfo, {
    childPid: validPid ? pid : null,
    childPgid: Number.isInteger(pgid) && pgid > 0 ? pgid : null,
    childIdentity: validPid ? processIdentity(pid) : null
  });
}

export function clearLockChild(lockPath, lockInfo) {
  return updateLock(lockPath, lockInfo, { childPid: null, childPgid: null, childIdentity: null });
}

export function startHeartbeat(lockPath, lockInfo, intervalMs = 10000, onLost) {
  let lost = false;
  const timer = setInterval(() => {
    if (lost) return;
    let ok = false;
    try {
      ok = updateLock(lockPath, lockInfo, { heartbeatAt: now() });
    } catch {
      ok = false;
    }
    if (!ok) {
      lost = true;
      try { clearInterval(timer); } catch {}
      if (typeof onLost === 'function') {
        try { onLost(); } catch {}
      }
    }
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}

// Ownership-safe release: only unlink when token and runId match ours, under
// the shared critical-section guard so a stale owner cannot unlink a new lock.
export function releaseLock(lockPath, lockInfo) {
  if (!lockInfo || typeof lockInfo.token !== 'string' || typeof lockInfo.runId !== 'string') return false;
  return withLockGuard(lockPath, () => {
    let raw;
    try {
      raw = fs.readFileSync(lockPath, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return false;
      throw e;
    }
    let meta;
    try {
      meta = JSON.parse(raw);
    } catch {
      return false;
    }
    if (!isPlainObject(meta) || meta.token !== lockInfo.token || meta.runId !== lockInfo.runId) return false;
    try {
      fs.unlinkSync(lockPath);
      return true;
    } catch (e) {
      if (e && e.code === 'ENOENT') return false;
      throw e;
    }
  });
}
