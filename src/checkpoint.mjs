import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  validateState, die, safeJsonParse,
  attemptLogName, attemptPromptName, handoffFileName
} from './config.mjs';
import { withLockGuard } from './guard.mjs';

const IMMUTABLE_FIELDS = ['schemaVersion', 'id', 'mode', 'name', 'createdAt', 'config', 'tasks', 'workspace', 'branch', 'baseCommit'];

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(v => canonicalize(v === undefined ? null : v));
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(typeof input === 'string' ? input : canonicalJson(input), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

export function immutableFields(state) {
  const out = {};
  for (const key of IMMUTABLE_FIELDS) {
    if (state && Object.hasOwn(state, key) && state[key] !== undefined) out[key] = state[key];
  }
  return out;
}

export function manifestDigest(fields) {
  return sha256Hex(canonicalJson(fields));
}

export function fsyncDirBestEffort(dir) {
  // Windows does not support opening/fsyncing directories reliably; skip there.
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // Tolerate filesystems/platforms that do not support directory fsync.
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

// Synced write used for logs, prompts, handoffs and manifests.
// Windows caveat: mode 0600 is advisory and NTFS ACLs are inherited; directory
// rename/fsync durability after power loss cannot be fully guaranteed on Windows.
export function writeFileSynced(file, data, { mode = 0o600, flag = 'w' } = {}) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  let fd;
  let created = false;
  try {
    fd = fs.openSync(file, flag, mode);
    created = typeof flag === 'string' && flag.includes('x');
    let offset = 0;
    while (offset < buf.length) {
      const n = fs.writeSync(fd, buf, offset, buf.length - offset);
      if (n <= 0) throw new Error('Short write to ' + file);
      offset += n;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
  } catch (e) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    if (created) {
      try { fs.unlinkSync(file); } catch {}
    }
    throw e;
  }
  fsyncDirBestEffort(path.dirname(file));
  return file;
}

// Atomic durable replace: unique temp in same dir, write, fsync, close, rename.
// Windows limitation: directory fsync is skipped and rename power-loss durability
// depends on the filesystem; temp is cleaned up on error so destination stays intact.
export function atomicWriteFile(file, data, { mode = 0o600 } = {}) {
  const dir = path.dirname(file);
  const temp = path.join(dir, path.basename(file) + '.' + randomUUID() + '.tmp');
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', mode);
    let offset = 0;
    while (offset < buf.length) {
      const n = fs.writeSync(fd, buf, offset, buf.length - offset);
      if (n <= 0) throw new Error('Short write to ' + temp);
      offset += n;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, file);
  } catch (e) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(temp); } catch {}
    throw e;
  }
  fsyncDirBestEffort(dir);
  return file;
}

export function writeManifest(dir, state, redactor) {
  const fields = redactor ? redactor.redactDeep(immutableFields(state)) : immutableFields(state);
  const digest = manifestDigest(fields);
  const manifest = { version: 1, ...fields, digest };
  atomicWriteFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  return manifest;
}

export function verifyManifest(dir, state) {
  const manifestPath = path.join(dir, 'manifest.json');
  let raw;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      if (state.schemaVersion === 1) {
        die('Run integrity manifest is missing for schemaVersion 1 run; refusing to load a possibly tampered or incomplete checkpoint.');
      }
      return { present: false, verified: false, digest: null };
    }
    die('Cannot read run integrity manifest: ' + e.message);
  }
  const manifest = safeJsonParse(raw, 'run integrity manifest', { prefix: 'Run integrity manifest is corrupt (invalid JSON)' });
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) ||
      manifest.version !== 1 || typeof manifest.digest !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.digest)) {
    die('Run integrity manifest is invalid or corrupt; refusing to continue.');
  }
  if (!Object.hasOwn(manifest, 'schemaVersion')) {
    // Backward compatibility for remediation-cycle-0 manifests: manifest v1
    // without schemaVersion, while state is schemaVersion 1. Never allow a
    // state downgrade to bypass integrity checks.
    if (state.schemaVersion !== 1) {
      die('Run integrity manifest is a legacy manifest without schemaVersion but state.schemaVersion is missing or unsupported; refusing to continue.');
    }
    const fieldsWithoutSchema = (obj) => {
      const fields = immutableFields(obj);
      delete fields.schemaVersion;
      return fields;
    };
    if (manifestDigest(fieldsWithoutSchema(manifest)) !== manifest.digest) {
      die('Run integrity manifest digest mismatch (manifest corrupted or tampered).');
    }
    if (manifestDigest(fieldsWithoutSchema(state)) !== manifest.digest) {
      die('Run state does not match integrity manifest (possible tampering or corruption).');
    }
    const migratedFields = immutableFields(state);
    const migratedDigest = manifestDigest(migratedFields);
    const migratedManifest = { version: 1, ...migratedFields, digest: migratedDigest };
    atomicWriteFile(manifestPath, JSON.stringify(migratedManifest, null, 2) + '\n', { mode: 0o600 });
    return { present: true, verified: true, digest: migratedDigest };
  }
  const manifestFields = immutableFields(manifest);
  if (manifestDigest(manifestFields) !== manifest.digest) {
    die('Run integrity manifest digest mismatch (manifest corrupted or tampered).');
  }
  if (manifestDigest(immutableFields(state)) !== manifest.digest) {
    die('Run state does not match integrity manifest (possible tampering or corruption).');
  }
  return { present: true, verified: true, digest: manifest.digest };
}

export function verifyHandoffs(dir, state) {
  if (state.schemaVersion !== 1) return { verified: false, count: 0 };
  const handoffs = Array.isArray(state.handoffs) ? state.handoffs : [];
  for (const h of handoffs) {
    const filePath = path.join(dir, h.file);
    let st;
    try {
      st = fs.lstatSync(filePath);
    } catch (e) {
      die('Handoff integrity check failed for ' + h.file + ': ' + e.message);
    }
    if (!st.isFile()) die('Handoff integrity check failed for ' + h.file + ': not a regular file');
    if (st.size !== h.bytes) {
      die('Handoff integrity check failed for ' + h.file + ': size ' + st.size + ' does not match recorded ' + h.bytes);
    }
    let buf;
    try {
      buf = fs.readFileSync(filePath);
    } catch (e) {
      die('Handoff integrity check failed for ' + h.file + ': ' + e.message);
    }
    const digest = createHash('sha256').update(buf).digest('hex');
    if (digest !== h.sha256) {
      die('Handoff integrity check failed for ' + h.file + ': sha256 mismatch');
    }
  }
  return { verified: true, count: handoffs.length };
}

export function stateRevision(state) {
  return state && Number.isInteger(state.revision) && state.revision >= 0 ? state.revision : 0;
}

export function loadStateWithMeta(dir) {
  const statePath = path.join(dir, 'state.json');
  let raw;
  try {
    raw = fs.readFileSync(statePath, 'utf8');
  } catch (e) {
    die('Cannot read run state: ' + e.message);
  }
  const state = safeJsonParse(raw, 'run state');
  validateState(state, dir);
  const manifest = verifyManifest(dir, state);
  verifyHandoffs(dir, state);
  return {
    state,
    revision: stateRevision(state),
    manifestDigest: manifest.digest || null,
    legacy: state.schemaVersion !== 1,
    manifestPresent: Boolean(manifest.present),
    manifestVerified: Boolean(manifest.verified)
  };
}

export function loadState(dir) {
  return loadStateWithMeta(dir).state;
}

// Increment revision for schemaVersion 1 states so every persisted write has a
// monotonically increasing revision usable for optimistic concurrency checks.
function bumpRevision(state) {
  if (state.schemaVersion === 1) {
    state.revision = stateRevision(state) + 1;
  }
  return state;
}

export function saveState(dir, state, redactor) {
  validateState(state, dir);
  bumpRevision(state);
  const data = redactor ? redactor.redactDeep(state) : state;
  const json = JSON.stringify(data, null, 2) + '\n';
  atomicWriteFile(path.join(dir, 'state.json'), json, { mode: 0o600 });
  return state;
}

function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// Verify lock ownership while the caller already holds the shared guard.
export function assertLockOwned(lockPath, lockInfo) {
  if (!lockInfo || typeof lockInfo.token !== 'string' || typeof lockInfo.runId !== 'string') {
    throw codedError('LOCK_LOST', 'Lock ownership is required to commit run state.');
  }
  let rawLock;
  try {
    rawLock = fs.readFileSync(lockPath, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') throw codedError('LOCK_LOST', 'Lock file is missing; refusing to commit state without lock ownership.');
    throw codedError('LOCK_LOST', 'Lock file cannot be read; refusing to commit state.');
  }
  let meta;
  try {
    meta = JSON.parse(rawLock);
  } catch {
    throw codedError('LOCK_LOST', 'Lock file is corrupt; refusing to commit state.');
  }
  if (!meta || meta.token !== lockInfo.token || meta.runId !== lockInfo.runId) {
    throw codedError('LOCK_LOST', 'Lock ownership was lost; refusing to commit state.');
  }
  return meta;
}

// Commit state while the caller already holds the shared critical-section guard.
// Never call this without the guard held (it does not acquire the guard).
export function commitStateLockedInGuard(dir, lockInfo, state, redactor, expectedRevision) {
  const lockPath = path.join(dir, 'active.lock');
  const statePath = path.join(dir, 'state.json');
  assertLockOwned(lockPath, lockInfo);
  let rawState;
  try {
    rawState = fs.readFileSync(statePath, 'utf8');
  } catch (e) {
    throw codedError('STALE_STATE', 'Cannot read on-disk run state: ' + (e && e.message ? e.message : String(e)));
  }
  let disk;
  try {
    disk = JSON.parse(rawState);
  } catch {
    throw codedError('STALE_STATE', 'On-disk run state is corrupt; refusing to overwrite.');
  }
  const diskRevision = stateRevision(disk);
  if (diskRevision !== expectedRevision) {
    throw codedError('STALE_STATE', 'On-disk run state revision ' + diskRevision + ' does not match expected revision ' + expectedRevision + '; refusing to overwrite.');
  }
  validateState(state, dir);
  state.revision = expectedRevision + 1;
  const data = redactor ? redactor.redactDeep(state) : state;
  atomicWriteFile(statePath, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  return state;
}

// Commit a state transition only while the caller still owns the run lock and
// the on-disk state revision still matches expectedRevision. The lock read,
// revision check, and write all happen inside the shared critical-section guard.
export function commitStateLocked(dir, lockInfo, state, redactor, expectedRevision) {
  const lockPath = path.join(dir, 'active.lock');
  return withLockGuard(lockPath, () =>
    commitStateLockedInGuard(dir, lockInfo, state, redactor, expectedRevision)
  );
}

// Orphan evidence detection: derived target artifacts that exist on disk for a
// (taskId, attempt) but are not referenced by state/results/attempts/handoffs.
// Only regular files are accepted; symlinks/directories fail closed.
export function referencedEvidenceNames(state) {
  const names = new Set();
  if (state && state.results && typeof state.results === 'object') {
    for (const r of Object.values(state.results)) {
      if (r && typeof r.log === 'string') names.add(r.log);
      if (r && typeof r.promptFile === 'string') names.add(r.promptFile);
    }
  }
  if (state && Array.isArray(state.attempts)) {
    for (const a of state.attempts) {
      if (a && typeof a.log === 'string') names.add(a.log);
      if (a && typeof a.promptFile === 'string') names.add(a.promptFile);
    }
  }
  if (state && Array.isArray(state.handoffs)) {
    for (const h of state.handoffs) {
      if (h && typeof h.file === 'string') names.add(h.file);
    }
  }
  return names;
}

export function collectOrphanEvidence(dir, state, taskId, attempt) {
  const referenced = referencedEvidenceNames(state);
  const candidates = [
    attemptPromptName(taskId, attempt),
    attemptLogName(taskId, attempt),
    handoffFileName(taskId, attempt)
  ];
  const orphans = [];
  for (const name of candidates) {
    if (referenced.has(name)) continue;
    const filePath = path.join(dir, name);
    let st;
    try {
      st = fs.lstatSync(filePath);
    } catch (e) {
      if (e && e.code === 'ENOENT') continue;
      die('Cannot inspect existing attempt artifact ' + name + ': ' + (e && e.message ? e.message : String(e)));
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      die('Existing attempt artifact ' + name + ' is not a regular file (symlink/directory/other); refusing to continue without manual review.');
    }
    orphans.push({ name, path: filePath });
  }
  return orphans;
}

// Preserve orphan evidence byte-for-byte via same-directory rename. Never
// overwrites an existing archive name.
export function archiveOrphanEvidence(orphan) {
  const archive = path.join(path.dirname(orphan.path), path.basename(orphan.path) + '.orphan.' + randomUUID());
  try {
    fs.renameSync(orphan.path, archive);
  } catch (e) {
    die('Failed to archive orphan attempt artifact ' + orphan.name + ': ' + (e && e.message ? e.message : String(e)));
  }
  return archive;
}
