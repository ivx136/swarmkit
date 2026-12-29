import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validateConfig, order } from '../../src/config.mjs';
import { writeManifest, saveState, loadState } from '../../src/checkpoint.mjs';
import { isProcessAlive } from '../../src/lock.mjs';

export const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(TEST_DIR, '..', '..');
export const CLI = path.join(REPO_ROOT, 'src', 'cli.mjs');
export const FIXTURES_DIR = TEST_DIR;
export const ADAPTER = path.join(FIXTURES_DIR, 'adapter.mjs');
export const LOCK_WORKER = path.join(FIXTURES_DIR, 'lock-worker.mjs');
export const LOCK_OWNER = path.join(FIXTURES_DIR, 'lock-owner.mjs');

export const SYNTHETIC_SECRET = 'SYNTHETIC_TEST_SECRET_VALUE_12345';
export const SYNTHETIC_OTHER_SECRET = 'SYNTHETIC_OTHER_SECRET_67890';

const HOST_ENV_KEYS = [
  'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'SystemDrive', 'ComSpec',
  'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'SHELL', 'USER',
  'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ'
];

// Copy only runtime-essential host variables by allowlist (never dump process.env).
export function baseSpawnEnv(extra = {}) {
  const out = {};
  for (const key of HOST_ENV_KEYS) {
    if (process.env[key] !== undefined) out[key] = process.env[key];
  }
  return { ...out, ...extra };
}

export function defaultConfig() {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'swarmkit.config.json'), 'utf8'));
}

export function makeConfig({ mode = 'echo-stdin', params = [], limits = {}, adapter = {}, provider = true } = {}) {
  const cfg = defaultConfig();
  const args = [ADAPTER, mode, ...params];
  if (provider) args.push('--provider', 'kenari');
  cfg.adapter = { command: process.execPath, args, ...adapter };
  cfg.limits = { ...cfg.limits, ...limits };
  return cfg;
}

export function makeSpec(tasks, name = 'Synthetic test spec') {
  return { name, tasks };
}

export function makeTempDir(t, prefix = 'swarmkit-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (t && typeof t.after === 'function') {
    t.after(() => rmrf(dir));
  }
  return dir;
}

export function rmrf(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  } catch {
    // Best-effort cleanup of temp directory after assertions.
  }
}

export function runCli(args, { cwd = REPO_ROOT, env = {}, timeout = 30000 } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: baseSpawnEnv(env),
    encoding: 'utf8',
    timeout,
    windowsHide: true
  });
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function listFiles(dir, prefix = '') {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? prefix + '/' + ent.name : ent.name;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listFiles(abs, rel));
    else if (ent.isFile()) out.push(rel);
  }
  return out;
}

export function readAllTextFiles(dir) {
  const result = {};
  for (const rel of listFiles(dir)) {
    try { result[rel] = fs.readFileSync(path.join(dir, rel), 'utf8'); } catch {}
  }
  return result;
}

export function createGitWorkspace(parentDir, dirName = 'work-space') {
  const dir = path.join(parentDir, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (r.error || r.status !== 0) {
      throw new Error('git ' + args.join(' ') + ' failed: ' + (r.error ? r.error.message : r.stderr));
    }
    return r.stdout.trim();
  };
  git('init', '-b', 'work');
  fs.writeFileSync(path.join(dir, 'README.md'), '# test target\n', 'utf8');
  git('add', '-A');
  git('-c', 'user.name=SwarmKit Test', '-c', 'user.email=swarmkit-test@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--no-gpg-sign', '-m', 'initial');
  git('checkout', '-b', 'feature/test');
  return {
    workspace: fs.realpathSync(dir),
    dir,
    branch: 'feature/test',
    baseCommit: git('rev-parse', 'HEAD'),
    git
  };
}

export function createRun({ runsDir, config, spec, mode = 'demo', workspaceInfo = null, id = null, redactor = null }) {
  validateConfig(config);
  const tasks = order(spec, config);
  const runId = id || ('run-' + Date.now() + '-' + Math.random().toString(16).slice(2, 10));
  const dir = path.join(runsDir, runId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const state = {
    schemaVersion: 1,
    id: runId,
    mode,
    name: spec.name,
    createdAt: new Date().toISOString(),
    config,
    tasks,
    launches: 0,
    ...(mode === 'live' && workspaceInfo
      ? { workspace: workspaceInfo.workspace, branch: workspaceInfo.branch, baseCommit: workspaceInfo.baseCommit }
      : {}),
    attempts: [],
    handoffs: [],
    results: Object.fromEntries(tasks.map(t => [t.id, { status: 'pending' }]))
  };
  writeManifest(dir, state, redactor);
  saveState(dir, state, redactor);
  return { dir, state: loadState(dir), id: runId };
}

export function isAlive(pid) {
  return isProcessAlive(pid);
}

export async function waitFor(predicate, timeoutMs = 5000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  return predicate();
}

export function killPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return { attempted: false, ok: false, status: null, error: 'invalid pid' };
  let status = null;
  let error = '';
  if (process.platform === 'win32') {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    status = r.status;
    if (r.error) error = r.error.message;
    else if (r.status !== 0) error = 'taskkill status ' + r.status;
    if (r.status !== 0) {
      try { process.kill(pid, 'SIGKILL'); } catch (e) { if (!error) error = e.message; }
    }
  } else {
    try { process.kill(pid, 'SIGKILL'); status = 0; } catch (e) { error = e.message; }
    try { process.kill(-pid, 'SIGKILL'); } catch {}
  }
  return { attempted: true, ok: !isProcessAlive(pid), status, error };
}

// Wait until a PID is no longer alive (bounded). Returns true if confirmed dead.
export async function waitForProcessExit(pid, timeoutMs = 5000) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  return waitFor(() => !isProcessAlive(pid), timeoutMs, 25);
}

// Best-effort terminate + verified bounded wait. Never assumes OS permission.
export async function killPidVerified(pid, timeoutMs = 6000) {
  const result = killPid(pid);
  const dead = await waitForProcessExit(pid, timeoutMs);
  return { ...result, dead };
}

export function getDeadPid() {
  const r = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
  if (Number.isInteger(r.pid) && r.pid > 0) return r.pid;
  const r2 = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
  return r2.pid;
}

export function setProcessEnv(t, entries) {
  const saved = new Map();
  for (const [k, v] of Object.entries(entries)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}
