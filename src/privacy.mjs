import fs from 'node:fs';
import { createHash } from 'node:crypto';

const SAFE_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Build an in-memory redactor from authorized provider auth env values.
// Values shorter than 4 chars are ignored to avoid nonsensical replacements.
// Limitation: only exact known secret values can be redacted; derived/encoded
// forms, provider-side transformations, or secrets unknown to this process
// cannot be detected. Secret values are never logged or persisted.
export function createRedactor(secrets = []) {
  const entries = [];
  const seen = new Set();
  for (const s of Array.isArray(secrets) ? secrets : []) {
    if (!s || typeof s.value !== 'string') continue;
    if (s.value.length < 4) continue;
    if (seen.has(s.value)) continue;
    seen.add(s.value);
    const name = typeof s.name === 'string' && SAFE_ENV_NAME.test(s.name) ? s.name : 'SECRET';
    entries.push({ value: s.value, placeholder: '[REDACTED:' + name + ']' });
  }
  entries.sort((a, b) => b.value.length - a.value.length);
  let tailBytes = 0;
  for (const e of entries) tailBytes = Math.max(tailBytes, Buffer.byteLength(e.value, 'utf8'));

  function redact(input) {
    if (typeof input !== 'string') return input;
    if (!input || entries.length === 0) return input;
    let out = input;
    for (const e of entries) {
      if (out.includes(e.value)) out = out.split(e.value).join(e.placeholder);
    }
    return out;
  }

  function redactDeep(value) {
    if (typeof value === 'string') return redact(value);
    if (Array.isArray(value)) return value.map(v => redactDeep(v));
    if (value !== null && typeof value === 'object') {
      const out = {};
      for (const key of Object.keys(value)) out[key] = redactDeep(value[key]);
      return out;
    }
    return value;
  }

  return {
    redact,
    redactDeep,
    tailBytes,
    hasSecrets: entries.length > 0
  };
}

// Read a reviewed handoff file with bounded/validated reads.
// Rejects symlinks, non-regular files, empty files and oversize files before reading.
export function readHandoff(filePath, maxBytes) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (e) {
    throw new Error('Handoff file cannot be read: ' + e.message);
  }
  if (st.isSymbolicLink()) throw new Error('Handoff file must not be a symbolic link: ' + filePath);
  if (!st.isFile()) throw new Error('Handoff path must be a regular file: ' + filePath);
  if (st.size === 0) throw new Error('Handoff file is empty: ' + filePath);
  if (st.size > maxBytes) {
    throw new Error('Handoff file size ' + st.size + ' bytes exceeds maxHandoffBytes limit ' + maxBytes + ': ' + filePath);
  }
  let fd;
  try {
    const noFollow = process.platform !== 'win32' && fs.constants.O_NOFOLLOW ? fs.constants.O_NOFOLLOW : 0;
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow);
    const fst = fs.fstatSync(fd);
    if (!fst.isFile()) throw new Error('Handoff path must be a regular file: ' + filePath);
    if (fst.size === 0) throw new Error('Handoff file is empty: ' + filePath);
    if (fst.size > maxBytes) {
      throw new Error('Handoff file size ' + fst.size + ' bytes exceeds maxHandoffBytes limit ' + maxBytes + ': ' + filePath);
    }
    const buf = Buffer.alloc(fst.size);
    let offset = 0;
    while (offset < buf.length) {
      const n = fs.readSync(fd, buf, offset, buf.length - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    if (offset !== buf.length) throw new Error('Handoff file changed while reading: ' + filePath);
    const content = buf.toString('utf8');
    return {
      content,
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex')
    };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}
