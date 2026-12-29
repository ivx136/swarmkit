import path from 'node:path';
import { isReservedEnvName } from './env-allowlist.mjs';

export const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const AUTH_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const DEFAULT_AUTH_ENV = 'KENARI_API_KEY';
export const DEFAULT_MAX_PROMPT_BYTES = 65536;
export const DEFAULT_MAX_HANDOFF_BYTES = 8192;

export const die = m => { throw new Error(m); };

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// Derived artifact names: artifact identity must be verifiable from task/attempt.
export function attemptLogName(taskId, attempt) {
  return taskId + '-attempt-' + attempt + '.log';
}

export function attemptPromptName(taskId, attempt) {
  return taskId + '-attempt-' + attempt + '.prompt.txt';
}

export function handoffFileName(taskId, attempt) {
  return 'handoff-' + taskId + '-attempt-' + attempt + '.txt';
}

// Safe JSON parsing: never surface the raw parser message (which can include
// input snippets) or any input-derived text/number. JSON.parse in supported
// Node versions exposes no structured location field, so only a fixed
// sanitized syntax-error message is reported.
export function safeJsonParse(raw, label, { prefix = null } = {}) {
  try {
    return JSON.parse(raw);
  } catch {
    die((prefix || ('Invalid ' + label + ' JSON')) + ': (syntax error)');
  }
}

// Optional limits have defaults in code; they are never injected into the stored config/plan.
export function effectiveLimits(cfg) {
  const limits = cfg && isPlainObject(cfg.limits) ? cfg.limits : {};
  return {
    maxPromptBytes: Object.hasOwn(limits, 'maxPromptBytes') && limits.maxPromptBytes !== undefined
      ? limits.maxPromptBytes : DEFAULT_MAX_PROMPT_BYTES,
    maxHandoffBytes: Object.hasOwn(limits, 'maxHandoffBytes') && limits.maxHandoffBytes !== undefined
      ? limits.maxHandoffBytes : DEFAULT_MAX_HANDOFF_BYTES
  };
}

export function effectiveAuthEnvName(cfg) {
  const adapter = cfg && isPlainObject(cfg.adapter) ? cfg.adapter : null;
  if (!adapter) return null;
  if (Object.hasOwn(adapter, 'authEnv') && typeof adapter.authEnv === 'string') return adapter.authEnv;
  const args = Array.isArray(adapter.args) ? adapter.args : [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--provider' && args[i + 1] === 'kenari') return DEFAULT_AUTH_ENV;
    if (args[i] === '--provider=kenari') return DEFAULT_AUTH_ENV;
  }
  return null;
}

export function validateConfig(cfg) {
  if (!isPlainObject(cfg)) die('Invalid config');
  const adapter = cfg.adapter;
  if (!isPlainObject(adapter)) die('Invalid adapter');
  if (Object.hasOwn(adapter, 'env')) die('Invalid adapter: adapter.env is not allowed; secrets must not be stored in config.');
  if (Object.hasOwn(adapter, 'apiKey')) die('Invalid adapter: adapter.apiKey is not allowed; configure provider auth via environment.');
  if (typeof adapter.command !== 'string' || !adapter.command.trim()) die('Invalid adapter command/args');
  if (!Array.isArray(adapter.args) || adapter.args.some(x => typeof x !== 'string')) die('Invalid adapter command/args');
  for (const arg of adapter.args) {
    if (/^--api-key(?:=|$)/i.test(arg)) die('Invalid adapter args: --api-key is not allowed in config; use environment-based auth.');
  }
  if (Object.hasOwn(adapter, 'authEnv')) {
    if (typeof adapter.authEnv !== 'string' || !AUTH_ENV_NAME.test(adapter.authEnv)) {
      die('Invalid adapter.authEnv: must be an environment variable name.');
    }
  }
  const effAuthEnv = effectiveAuthEnvName(cfg);
  if (effAuthEnv && isReservedEnvName(effAuthEnv)) {
    die('Invalid adapter.authEnv: variable name collides with a reserved environment variable name and is not allowed.');
  }
  if (Object.hasOwn(adapter, 'promptTransport')) {
    if (adapter.promptTransport !== 'stdin' && adapter.promptTransport !== 'argv') {
      die('Invalid adapter.promptTransport: use "stdin" or "argv".');
    }
  }
  const limits = cfg.limits;
  if (!isPlainObject(limits)) die('Invalid limits');
  for (const [key, min, max] of [['timeoutSeconds', 1, 3600], ['maxLaunches', 1, 64], ['maxOutputBytes', 1024, 10485760]]) {
    const n = limits[key];
    if (!Number.isInteger(n) || n < min || n > max) die('Invalid limit: ' + key);
  }
  if (Object.hasOwn(limits, 'maxPromptBytes')) {
    const n = limits.maxPromptBytes;
    if (!Number.isInteger(n) || n < 1024 || n > 1048576) die('Invalid limit: maxPromptBytes');
  }
  if (Object.hasOwn(limits, 'maxHandoffBytes')) {
    const n = limits.maxHandoffBytes;
    if (!Number.isInteger(n) || n < 64 || n > 65536) die('Invalid limit: maxHandoffBytes');
  }
  if (!isPlainObject(cfg.roles)) die('Invalid roles');
  for (const [key, val] of Object.entries(cfg.roles)) {
    if (!ID.test(key) || typeof val !== 'string' || !val.trim()) die('Invalid role: ' + key);
  }
  return cfg;
}

export function validateTaskList(tasks, cfg) {
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 64) {
    die('Invalid spec or state: tasks must be an array of 1..64 tasks');
  }
  const map = new Map();
  for (const t of tasks) {
    if (!isPlainObject(t)) die('Invalid task');
    if (typeof t.id !== 'string' || !ID.test(t.id)) die('Invalid task id: ' + String(t.id ?? ''));
    if (map.has(t.id)) die('Duplicate task id: ' + t.id);
    if (typeof t.role !== 'string' || !Object.hasOwn(cfg.roles, t.role)) die('Invalid task role for ' + t.id);
    if (typeof t.goal !== 'string' || !t.goal.trim()) die('Invalid task goal for ' + t.id);
    if (!Array.isArray(t.dependsOn) || t.dependsOn.some(d => typeof d !== 'string')) {
      die('Invalid task dependsOn for ' + t.id);
    }
    if (new Set(t.dependsOn).size !== t.dependsOn.length) die('Duplicate dependency in task ' + t.id);
    map.set(t.id, t);
  }
  for (const t of tasks) {
    for (const d of t.dependsOn) if (!map.has(d)) die('Unknown task dependency: ' + d);
  }
  const done = new Set();
  const visiting = new Set();
  function visit(id) {
    if (done.has(id)) return;
    if (visiting.has(id)) die('Dependency cycle at ' + id);
    visiting.add(id);
    for (const d of map.get(id).dependsOn) visit(d);
    visiting.delete(id);
    done.add(id);
  }
  for (const t of tasks) visit(t.id);
  return map;
}

export function orderTasks(tasks, cfg) {
  const map = validateTaskList(tasks, cfg);
  const done = new Set();
  const out = [];
  function visit(id) {
    if (done.has(id)) return;
    const t = map.get(id);
    for (const d of t.dependsOn) visit(d);
    done.add(id);
    out.push(t);
  }
  for (const t of tasks) visit(t.id);
  return out;
}

export function validateSpec(spec, cfg) {
  if (!isPlainObject(spec)) die('Invalid spec');
  if (typeof spec.name !== 'string' || !spec.name.trim()) die('Invalid spec: name required');
  const tasks = orderTasks(spec.tasks, cfg);
  return { name: spec.name, tasks };
}

export function order(spec, cfg) {
  return validateSpec(spec, cfg).tasks;
}

const RESULT_STATUSES = new Set(['pending', 'running', 'completed', 'failed']);
const RESULT_KEYS = new Set([
  'status', 'attempt', 'startedAt', 'finishedAt', 'log', 'promptFile',
  'exitCode', 'signal', 'timedOut', 'truncated', 'error', 'elapsedMs',
  'ok', 'preview', 'cleanup', 'interrupted'
]);
const ATTEMPT_KEYS = new Set([
  'taskId', 'attempt', 'status', 'startedAt', 'finishedAt', 'exitCode',
  'signal', 'timedOut', 'truncated', 'error', 'elapsedMs', 'log',
  'promptFile', 'interrupted'
]);
const HANDOFF_KEYS = new Set(['taskId', 'attempt', 'bytes', 'sha256', 'file', 'createdAt']);
const CLEANUP_KEYS = new Set(['attempted', 'method', 'confirmed', 'error', 'note', 'descendantsUnverified']);

function isIsoTimestamp(v) {
  return typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v) &&
    !Number.isNaN(Date.parse(v));
}

function isSafeBasename(v) {
  if (typeof v !== 'string' || !v || v === '.' || v === '..') return false;
  if (v.includes('..') || v.includes('/') || v.includes('\\')) return false;
  if (/[\x00-\x1f\x7f]/.test(v)) return false;
  return path.basename(v) === v;
}

function isNullableInteger(v) {
  return v === null || Number.isInteger(v);
}

function validateCleanup(c, label) {
  if (!isPlainObject(c)) die('Invalid cleanup metadata for ' + label);
  for (const k of Object.keys(c)) if (!CLEANUP_KEYS.has(k)) die('Unknown cleanup field ' + k + ' for ' + label);
  if (Object.hasOwn(c, 'attempted') && typeof c.attempted !== 'boolean') die('Invalid cleanup.attempted for ' + label);
  if (Object.hasOwn(c, 'method') && !(c.method === null || typeof c.method === 'string')) die('Invalid cleanup.method for ' + label);
  if (Object.hasOwn(c, 'confirmed') && typeof c.confirmed !== 'boolean') die('Invalid cleanup.confirmed for ' + label);
  if (Object.hasOwn(c, 'error') && typeof c.error !== 'string') die('Invalid cleanup.error for ' + label);
  if (Object.hasOwn(c, 'note') && typeof c.note !== 'string') die('Invalid cleanup.note for ' + label);
  if (Object.hasOwn(c, 'descendantsUnverified') && typeof c.descendantsUnverified !== 'boolean') {
    die('Invalid cleanup.descendantsUnverified for ' + label);
  }
}

function validateResultEntry(r, taskId, state) {
  if (!isPlainObject(r)) die('Invalid result for task ' + taskId);
  for (const k of Object.keys(r)) if (!RESULT_KEYS.has(k)) die('Unknown result field ' + k + ' for task ' + taskId);
  if (!RESULT_STATUSES.has(r.status)) die('Invalid result status for task ' + taskId);
  if (Object.hasOwn(r, 'attempt')) {
    if (!Number.isInteger(r.attempt) || r.attempt < 1 || r.attempt > state.launches) {
      die('Invalid result attempt for task ' + taskId);
    }
  }
  if (Object.hasOwn(r, 'startedAt') && !isIsoTimestamp(r.startedAt)) die('Invalid result startedAt for task ' + taskId);
  if (Object.hasOwn(r, 'finishedAt') && !isIsoTimestamp(r.finishedAt)) die('Invalid result finishedAt for task ' + taskId);
  if (Object.hasOwn(r, 'log') && !isSafeBasename(r.log)) die('Invalid result log for task ' + taskId);
  if (Object.hasOwn(r, 'promptFile') && !isSafeBasename(r.promptFile)) die('Invalid result promptFile for task ' + taskId);
  if (Object.hasOwn(r, 'exitCode') && !isNullableInteger(r.exitCode)) die('Invalid result exitCode for task ' + taskId);
  if (Object.hasOwn(r, 'signal') && !(r.signal === null || (typeof r.signal === 'string' && r.signal.length > 0))) {
    die('Invalid result signal for task ' + taskId);
  }
  for (const k of ['timedOut', 'truncated', 'ok', 'interrupted']) {
    if (Object.hasOwn(r, k) && typeof r[k] !== 'boolean') die('Invalid result ' + k + ' for task ' + taskId);
  }
  if (Object.hasOwn(r, 'error') && typeof r.error !== 'string') die('Invalid result error for task ' + taskId);
  if (Object.hasOwn(r, 'elapsedMs') && (typeof r.elapsedMs !== 'number' || !Number.isFinite(r.elapsedMs) || r.elapsedMs < 0)) {
    die('Invalid result elapsedMs for task ' + taskId);
  }
  if (Object.hasOwn(r, 'preview') && typeof r.preview !== 'string') die('Invalid result preview for task ' + taskId);
  if (Object.hasOwn(r, 'cleanup')) validateCleanup(r.cleanup, 'task ' + taskId);
}

function validateAttemptRecord(rec, state, index) {
  if (!isPlainObject(rec)) die('Invalid attempt record at index ' + index);
  for (const k of Object.keys(rec)) if (!ATTEMPT_KEYS.has(k)) die('Unknown attempt field ' + k + ' at index ' + index);
  const taskIds = new Set(state.tasks.map(t => t.id));
  if (typeof rec.taskId !== 'string' || !taskIds.has(rec.taskId)) die('Invalid attempt taskId at index ' + index);
  if (!Number.isInteger(rec.attempt) || rec.attempt < 1 || rec.attempt > state.launches) {
    die('Invalid attempt number at index ' + index);
  }
  if (!RESULT_STATUSES.has(rec.status)) die('Invalid attempt status at index ' + index);
  if (!isIsoTimestamp(rec.startedAt)) die('Invalid attempt startedAt at index ' + index);
  if (Object.hasOwn(rec, 'finishedAt') && !(rec.finishedAt === null || isIsoTimestamp(rec.finishedAt))) {
    die('Invalid attempt finishedAt at index ' + index);
  }
  if (Object.hasOwn(rec, 'exitCode') && !isNullableInteger(rec.exitCode)) die('Invalid attempt exitCode at index ' + index);
  if (Object.hasOwn(rec, 'signal') && !(rec.signal === null || (typeof rec.signal === 'string' && rec.signal.length > 0))) {
    die('Invalid attempt signal at index ' + index);
  }
  for (const k of ['timedOut', 'truncated', 'interrupted']) {
    if (Object.hasOwn(rec, k) && typeof rec[k] !== 'boolean') die('Invalid attempt ' + k + ' at index ' + index);
  }
  if (Object.hasOwn(rec, 'error') && typeof rec.error !== 'string') die('Invalid attempt error at index ' + index);
  if (Object.hasOwn(rec, 'elapsedMs') &&
      !(rec.elapsedMs === null || (typeof rec.elapsedMs === 'number' && Number.isFinite(rec.elapsedMs) && rec.elapsedMs >= 0))) {
    die('Invalid attempt elapsedMs at index ' + index);
  }
  if (!isSafeBasename(rec.log)) die('Invalid attempt log at index ' + index);
  if (!isSafeBasename(rec.promptFile)) die('Invalid attempt promptFile at index ' + index);
  if (rec.log !== attemptLogName(rec.taskId, rec.attempt)) {
    die('Invalid attempt log at index ' + index + ': must equal derived name ' + attemptLogName(rec.taskId, rec.attempt));
  }
  if (rec.promptFile !== attemptPromptName(rec.taskId, rec.attempt)) {
    die('Invalid attempt promptFile at index ' + index + ': must equal derived name ' + attemptPromptName(rec.taskId, rec.attempt));
  }
}

function validateAttempts(state) {
  if (!Array.isArray(state.attempts)) die('Schema version 1 run requires an attempts array');
  if (state.attempts.length !== state.launches) die('Attempts count must equal launches');
  const seen = new Set();
  state.attempts.forEach((rec, i) => {
    validateAttemptRecord(rec, state, i);
    if (seen.has(rec.attempt)) die('Duplicate attempt number ' + rec.attempt);
    seen.add(rec.attempt);
  });
  for (let n = 1; n <= state.launches; n++) if (!seen.has(n)) die('Missing attempt record ' + n);
}

function validateHandoffs(handoffs, state) {
  if (!Array.isArray(handoffs)) die('Invalid handoffs metadata: must be an array');
  const taskIds = new Set(state.tasks.map(t => t.id));
  handoffs.forEach((h, i) => {
    if (!isPlainObject(h)) die('Invalid handoff metadata at index ' + i);
    for (const k of Object.keys(h)) if (!HANDOFF_KEYS.has(k)) die('Unknown handoff field ' + k + ' at index ' + i);
    if (typeof h.taskId !== 'string' || !taskIds.has(h.taskId)) die('Invalid handoff taskId at index ' + i);
    if (!Number.isInteger(h.attempt) || h.attempt < 1 || h.attempt > state.launches) {
      die('Invalid handoff attempt at index ' + i);
    }
    if (!Number.isInteger(h.bytes) || h.bytes < 1) die('Invalid handoff bytes at index ' + i);
    if (typeof h.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(h.sha256)) die('Invalid handoff sha256 at index ' + i);
    if (!isSafeBasename(h.file)) die('Invalid handoff file at index ' + i);
    if (h.file !== handoffFileName(h.taskId, h.attempt)) {
      die('Invalid handoff file at index ' + i + ': must equal derived name ' + handoffFileName(h.taskId, h.attempt));
    }
    if (!isIsoTimestamp(h.createdAt)) die('Invalid handoff createdAt at index ' + i);
  });
}

function isSuccessfulAttempt(a) {
  return a.status === 'completed' &&
    a.exitCode === 0 &&
    a.signal === null &&
    a.timedOut === false &&
    a.truncated === false &&
    a.interrupted !== true &&
    a.error === '' &&
    isIsoTimestamp(a.startedAt) &&
    isIsoTimestamp(a.finishedAt) &&
    typeof a.elapsedMs === 'number' && Number.isFinite(a.elapsedMs) && a.elapsedMs >= 0;
}

function isRunningAttempt(a) {
  return a.status === 'running' &&
    a.finishedAt === null &&
    a.exitCode === null &&
    a.signal === null &&
    a.timedOut === false &&
    a.truncated === false &&
    a.interrupted !== true &&
    a.error === '' &&
    a.elapsedMs === null;
}

function cleanupUnconfirmedResult(result) {
  const c = result && result.cleanup;
  if (!c) return false;
  if (c.attempted === true && c.confirmed !== true) return true;
  if (c.descendantsUnverified === true && c.confirmed !== true) return true;
  if ((result.timedOut === true || result.interrupted === true) && c.confirmed !== true) return true;
  return false;
}

export function validateLegacyConsistency(state) {
  let nonPending = 0;
  for (const task of state.tasks) {
    const res = state.results[task.id];
    if (Object.hasOwn(res, 'attempt') && Number.isInteger(res.attempt) && res.attempt > state.launches) {
      die('Legacy result attempt ' + res.attempt + ' exceeds launches ' + state.launches + ' for task ' + task.id);
    }
    if (res.status === 'pending') continue;
    nonPending += 1;
    if (state.launches < 1) {
      die('Legacy run state has a non-pending result with launches 0 for task ' + task.id);
    }
    if (res.status === 'completed') {
      if (res.ok === false) die('Legacy completed result has ok === false for task ' + task.id);
      if (Object.hasOwn(res, 'exitCode') && res.exitCode !== 0) {
        die('Legacy completed result has non-zero exitCode for task ' + task.id);
      }
      if (res.timedOut === true) die('Legacy completed result has timedOut true for task ' + task.id);
      if (res.truncated === true) die('Legacy completed result has truncated true for task ' + task.id);
      if (typeof res.error === 'string' && res.error !== '') {
        die('Legacy completed result has non-empty error for task ' + task.id);
      }
      if (res.interrupted === true) {
        die('Legacy completed result is marked interrupted for task ' + task.id);
      }
      if (cleanupUnconfirmedResult(res)) {
        die('Legacy completed result has unconfirmed cleanup for task ' + task.id);
      }
    }
  }
  if (nonPending > state.launches) {
    die('Legacy non-pending result count ' + nonPending + ' exceeds launches ' + state.launches);
  }
}

export function validateStateConsistency(state) {
  const taskList = state.tasks;
  const taskIds = new Set(taskList.map(t => t.id));
  const taskIndex = new Map(taskList.map((t, i) => [t.id, i]));
  const attempts = state.attempts;

  // 1. Attempt numbers exactly 1..launches in ascending array order.
  attempts.forEach((rec, i) => {
    if (rec.attempt !== i + 1) {
      die('Attempt records must be numbered 1..launches in ascending order (index ' + i + ')');
    }
  });

  const successfulAttemptFor = (taskId, beforeAttempt) => attempts.some(a =>
    a.taskId === taskId && a.attempt < beforeAttempt && isSuccessfulAttempt(a)
  );
  const successfulTerminalTasks = new Set();

  let runningCount = 0;
  let lastTaskIdx = -1;
  attempts.forEach((rec, i) => {
    const idx = taskIndex.get(rec.taskId);
    if (idx === undefined) die('Invalid attempt taskId at index ' + i);
    if (successfulTerminalTasks.has(rec.taskId)) {
      die('Attempt for task ' + rec.taskId + ' at index ' + i + ' occurs after a successful terminal attempt');
    }
    if (idx < lastTaskIdx) {
      die('Attempt records must follow task ordering (task ' + rec.taskId + ' at index ' + i + ')');
    }
    if (idx > lastTaskIdx) {
      // First attempt for a later task: every earlier task and every dependency
      // must already have a completed successful attempt with a smaller number.
      for (let j = 0; j < idx; j++) {
        const earlierId = taskList[j].id;
        if (!successfulAttemptFor(earlierId, rec.attempt)) {
          die('Task ' + rec.taskId + ' has attempts before earlier task ' + earlierId + ' completed successfully');
        }
      }
      for (const dep of taskList[idx].dependsOn) {
        if (!successfulAttemptFor(dep, rec.attempt)) {
          die('Task ' + rec.taskId + ' has attempts before dependency ' + dep + ' completed successfully');
        }
      }
      lastTaskIdx = idx;
    }

    if (rec.status === 'completed') {
      if (!isSuccessfulAttempt(rec)) {
        die('Completed attempt record at index ' + i + ' is inconsistent with success criteria');
      }
      successfulTerminalTasks.add(rec.taskId);
    } else if (rec.status === 'running') {
      runningCount += 1;
      if (!isRunningAttempt(rec)) {
        die('Running attempt record at index ' + i + ' has inconsistent terminal fields');
      }
      if (rec.attempt !== state.launches) {
        die('Running attempt record at index ' + i + ' must be the latest attempt (attempt === launches)');
      }
    } else if (rec.status === 'failed') {
      if (!isIsoTimestamp(rec.finishedAt)) {
        die('Failed attempt record at index ' + i + ' requires a valid finishedAt timestamp');
      }
      if (isSuccessfulAttempt(rec)) {
        die('Failed attempt record at index ' + i + ' must not satisfy success criteria');
      }
      if (Object.hasOwn(rec, 'exitCode') && !isNullableInteger(rec.exitCode)) {
        die('Invalid attempt exitCode at index ' + i);
      }
      if (Object.hasOwn(rec, 'signal') && !(rec.signal === null || (typeof rec.signal === 'string' && rec.signal.length > 0))) {
        die('Invalid attempt signal at index ' + i);
      }
      for (const k of ['timedOut', 'truncated']) {
        if (typeof rec[k] !== 'boolean') die('Invalid attempt ' + k + ' at index ' + i);
      }
      if (typeof rec.error !== 'string') die('Invalid attempt error at index ' + i);
      if (!(rec.elapsedMs === null || (typeof rec.elapsedMs === 'number' && Number.isFinite(rec.elapsedMs) && rec.elapsedMs >= 0))) {
        die('Invalid attempt elapsedMs at index ' + i);
      }
    } else {
      die('Invalid attempt status at index ' + i);
    }
  });
  if (runningCount > 1) die('At most one attempt may be running');

  if (Object.hasOwn(state, 'handoffs') && Array.isArray(state.handoffs)) {
    state.handoffs.forEach((h, i) => {
      const found = attempts.some(a => a.taskId === h.taskId && a.attempt === h.attempt);
      if (!found) die('Handoff metadata at index ' + i + ' references a nonexistent attempt');
    });
  }

  // 4. Each task result mirrors its latest attempt and status invariants.
  const mirrorFields = ['finishedAt', 'exitCode', 'signal', 'timedOut', 'truncated', 'error', 'elapsedMs'];
  for (const task of taskList) {
    const res = state.results[task.id];
    const taskAttempts = attempts.filter(a => a.taskId === task.id);
    const latest = taskAttempts.length > 0 ? taskAttempts[taskAttempts.length - 1] : null;

    if (res.status === 'pending') {
      if (taskAttempts.length > 0) {
        die('Pending result for task ' + task.id + ' must not have attempt records');
      }
      for (const key of ['attempt', 'startedAt', 'finishedAt', 'log', 'promptFile', 'exitCode', 'signal', 'timedOut', 'truncated', 'error', 'elapsedMs', 'ok', 'preview', 'cleanup', 'interrupted']) {
        if (Object.hasOwn(res, key)) {
          die('Pending result for task ' + task.id + ' must not contain attempt or evidence field ' + key);
        }
      }
      continue;
    }

    if (!latest) {
      die('Result for task ' + task.id + ' has status ' + res.status + ' but no attempt record');
    }
    if (res.status !== latest.status) {
      die('Result status does not match latest attempt for task ' + task.id);
    }
    if (res.attempt !== latest.attempt) {
      die('Result attempt does not match latest attempt for task ' + task.id);
    }
    if (res.startedAt !== latest.startedAt) {
      die('Result startedAt does not match latest attempt for task ' + task.id);
    }
    if (res.log !== latest.log) {
      die('Result log does not match latest attempt for task ' + task.id);
    }
    if (res.promptFile !== latest.promptFile) {
      die('Result promptFile does not match latest attempt for task ' + task.id);
    }
    if (res.log !== attemptLogName(task.id, latest.attempt)) {
      die('Result log for task ' + task.id + ' must equal derived name ' + attemptLogName(task.id, latest.attempt));
    }
    if (res.promptFile !== attemptPromptName(task.id, latest.attempt)) {
      die('Result promptFile for task ' + task.id + ' must equal derived name ' + attemptPromptName(task.id, latest.attempt));
    }

    for (const field of mirrorFields) {
      if (Object.hasOwn(res, field)) {
        if (res[field] !== latest[field]) {
          die('Result ' + field + ' does not match latest attempt for task ' + task.id);
        }
      } else if (res.status === 'running') {
        const def = field === 'timedOut' || field === 'truncated' ? false : (field === 'error' ? '' : null);
        if (latest[field] !== def) {
          die('Running result for task ' + task.id + ' does not match latest attempt field ' + field);
        }
      } else {
        die('Result is missing ' + field + ' for task ' + task.id);
      }
    }

    const resultInterruptedDeclared = Object.hasOwn(res, 'interrupted');
    const latestInterruptedDeclared = Object.hasOwn(latest, 'interrupted');
    if (resultInterruptedDeclared && latestInterruptedDeclared && res.interrupted !== latest.interrupted) {
      die('Result interrupted does not match latest attempt for task ' + task.id);
    }
    if (!resultInterruptedDeclared && latestInterruptedDeclared && latest.interrupted === true) {
      die('Result is missing interrupted=true recorded on latest attempt for task ' + task.id);
    }
    if (resultInterruptedDeclared && !latestInterruptedDeclared && res.interrupted === true && res.status !== 'failed') {
      die('Result is marked interrupted but latest attempt does not record interruption for task ' + task.id);
    }

    if (res.status === 'completed') {
      if (res.ok !== true) die('Completed result requires ok === true for task ' + task.id);
      if (res.interrupted === true) die('Completed result must not be marked interrupted for task ' + task.id);
      if (!isSuccessfulAttempt(latest)) die('Completed result requires a successful latest attempt for task ' + task.id);
      if (cleanupUnconfirmedResult(res)) die('Completed result has unconfirmed cleanup for task ' + task.id);
      if (res.cleanup && res.cleanup.confirmed === true &&
          (res.cleanup.attempted !== true || res.cleanup.descendantsUnverified === true)) {
        die('Completed result cleanup metadata is contradictory for task ' + task.id);
      }
      for (const dep of task.dependsOn) {
        if (state.results[dep].status !== 'completed') {
          die('Completed task ' + task.id + ' requires completed dependency ' + dep);
        }
        const depSuccess = attempts.some(a =>
          a.taskId === dep && a.attempt < latest.attempt && isSuccessfulAttempt(a)
        );
        if (!depSuccess) {
          die('Completed task ' + task.id + ' requires dependency ' + dep + ' with a successful prior attempt');
        }
      }
    } else if (res.status === 'failed') {
      if (res.ok !== false) die('Failed result requires ok === false for task ' + task.id);
    } else if (res.status === 'running') {
      if (!isRunningAttempt(latest)) die('Running result requires a running latest attempt for task ' + task.id);
      if (Object.hasOwn(res, 'ok')) die('Running result must not contain ok for task ' + task.id);
    }
  }
  return state;
}

export function validateState(state, dir) {
  if (!isPlainObject(state)) die('Invalid run state: not an object');
  if (Object.hasOwn(state, 'schemaVersion') && state.schemaVersion !== 1) {
    die('Unsupported state schemaVersion: ' + String(state.schemaVersion));
  }
  const schemaV1 = state.schemaVersion === 1;
  if (typeof state.id !== 'string' || !ID.test(state.id)) die('Invalid state id');
  if (dir && state.id !== path.basename(path.resolve(dir))) die('State id does not match run directory name');
  if (state.mode !== 'demo' && state.mode !== 'live') die('Invalid run mode');
  if (typeof state.name !== 'string' || !state.name.trim()) die('Invalid run name');
  if (!isIsoTimestamp(state.createdAt)) die('Invalid createdAt timestamp');
  validateConfig(state.config);
  validateTaskList(state.tasks, state.config);
  if (!Number.isInteger(state.launches) || state.launches < 0 || state.launches > state.config.limits.maxLaunches) {
    die('Invalid launches counter');
  }
  if (Object.hasOwn(state, 'revision')) {
    if (!Number.isInteger(state.revision) || state.revision < 0) die('Invalid state revision');
  }
  if (!isPlainObject(state.results)) die('Invalid results');
  const taskIds = new Set(state.tasks.map(t => t.id));
  const resultKeys = Object.keys(state.results);
  if (resultKeys.length !== taskIds.size) die('Results must contain exactly one entry per task');
  for (const id of taskIds) {
    if (!Object.hasOwn(state.results, id)) die('Missing result for task ' + id);
    validateResultEntry(state.results[id], id, state);
  }
  for (const k of resultKeys) if (!taskIds.has(k)) die('Unknown result task: ' + k);
  if (state.mode === 'live') {
    if (typeof state.workspace !== 'string' || !path.isAbsolute(state.workspace)) {
      die('Live run requires an absolute workspace path');
    }
    if (typeof state.branch !== 'string' || !state.branch.trim() || ['main', 'master'].includes(state.branch.toLowerCase())) {
      die('Live run requires a dedicated branch (not main/master)');
    }
    if (typeof state.baseCommit !== 'string' || !state.baseCommit.trim()) die('Live run requires a baseCommit');
  } else {
    for (const k of ['workspace', 'branch', 'baseCommit']) {
      if (Object.hasOwn(state, k) && state[k] !== undefined && typeof state[k] !== 'string') {
        die('Invalid ' + k + ' field for demo run');
      }
    }
  }
  if (schemaV1) {
    validateAttempts(state);
    if (Object.hasOwn(state, 'handoffs')) validateHandoffs(state.handoffs, state);
    validateStateConsistency(state);
  } else {
    if (Object.hasOwn(state, 'handoffs')) validateHandoffs(state.handoffs, state);
    validateLegacyConsistency(state);
  }
  return state;
}
