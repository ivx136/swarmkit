import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  runProcess, assertArgvBudget, argvBudgetLength
} from '../src/execution.mjs';
import { createRedactor } from '../src/privacy.mjs';
import { buildPrompt } from '../src/cli.mjs';
import { DEFAULT_AUTH_ENV } from '../src/config.mjs';
import {
  ADAPTER, makeConfig, makeSpec, makeTempDir, createRun, runCli, baseSpawnEnv,
  waitFor, killPid, killPidVerified, waitForProcessExit, isAlive, SYNTHETIC_SECRET, readJson
} from './.fixtures/helpers.mjs';

const CAP_MARKER = '\n[output capped]\n';

function directConfig(overrides = {}) {
  const cfg = makeConfig({
    mode: overrides.mode || 'echo-stdin',
    params: overrides.params || [],
    limits: { timeoutSeconds: 10, maxOutputBytes: 8192, ...(overrides.limits || {}) },
    adapter: overrides.adapter || {},
    provider: false
  });
  return cfg;
}

test('7. successful fake adapter execution over stdin transport with Unicode prompt', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'task-attempt-1.log');
  const cfg = directConfig({ mode: 'echo-stdin' });
  const prompt = 'You are SwarmKit role: backend\n\nUnicode: café 測試 🚀\nLine two & | < > $HOME';
  const result = await runProcess(cfg, tmp, prompt, logPath, { env: baseSpawnEnv() });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.truncated, false);
  assert.equal(result.error, '');
  assert.equal(result.interrupted, false);
  assert.ok(result.elapsedMs >= 0);
  assert.ok(fs.existsSync(logPath));
  const log = fs.readFileSync(logPath, 'utf8');
  assert.match(log, /STDIN_TEXT_BEGIN\n/);
  assert.ok(log.includes(prompt), 'prompt must arrive on stdin');
  assert.match(log, /STDIN_TEXT_END/);
  const argvLine = log.split(/\r?\n/).find(l => l.startsWith('ARGV_JSON='));
  assert.ok(argvLine, 'adapter argv line expected');
  const argv = JSON.parse(argvLine.slice('ARGV_JSON='.length));
  assert.equal(argv.some(a => a.includes(prompt)), false, 'stdin transport must not pass prompt via argv');
  const cwdLine = log.split(/\r?\n/).find(l => l.startsWith('CWD='));
  assert.ok(cwdLine, 'cwd line expected');
  const observed = cwdLine.slice('CWD='.length);
  const norm = p => process.platform === 'win32' ? fs.realpathSync(p).toLowerCase() : fs.realpathSync(p);
  assert.equal(norm(observed), norm(tmp));
});

test('7b. argv prompt transport passes the prompt as the final argument', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({
    mode: 'echo-argv',
    adapter: { promptTransport: 'argv' }
  });
  const prompt = 'ARGV_PROMPT_MARKER ünïcode line';
  const result = await runProcess(cfg, tmp, prompt, logPath, { env: baseSpawnEnv() });
  assert.equal(result.ok, true, JSON.stringify(result));
  const log = fs.readFileSync(logPath, 'utf8');
  const argv = JSON.parse(log.split(/\r?\n/).find(l => l.startsWith('ARGV_JSON=')).slice('ARGV_JSON='.length));
  assert.equal(argv[argv.length - 1], prompt);
  assert.match(log, /STDIN_BYTES=0/);
});

test('7c. shell:false preserves shell metacharacter arguments literally', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({ mode: 'echo-args', params: ['plain', '& echo INJECTED_MARKER', 'üni code', '; echo BAD_MARKER'] });
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  assert.equal(result.ok, true, JSON.stringify(result));
  const log = fs.readFileSync(logPath, 'utf8');
  const argsLine = log.split(/\r?\n/).find(l => l.startsWith('ARGS_JSON='));
  const args = JSON.parse(argsLine.slice('ARGS_JSON='.length));
  assert.deepEqual(args, ['plain', '& echo INJECTED_MARKER', 'üni code', '; echo BAD_MARKER']);
  assert.equal(/(^|\r?\n)INJECTED_MARKER(\r?\n|$)/.test(log), false, 'shell must not execute injected command');
  assert.equal(/(^|\r?\n)BAD_MARKER(\r?\n|$)/.test(log), false, 'shell must not execute injected command');

  // A command string containing shell metacharacters is not interpreted by a shell.
  const missing = directConfig({ adapter: { command: process.execPath + ' & echo INJECTED_MARKER', args: [] } });
  const res2 = await runProcess(missing, tmp, 'prompt', path.join(tmp, 'attempt2.log'), { env: baseSpawnEnv() });
  assert.equal(res2.ok, false);
  assert.match(res2.error, /ENOENT/);
});

test('13. Unicode fixture path, Unicode workspace path and command path with spaces work', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const unicodeDir = path.join(tmp, 'adapter dir ü 測試');
  const workDir = path.join(tmp, 'work space ü 測試');
  fs.mkdirSync(unicodeDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  const copiedFixture = path.join(unicodeDir, 'adapter fixture ü 測試.mjs');
  fs.copyFileSync(ADAPTER, copiedFixture);
  const logPath = path.join(tmp, 'attempt.log');
  // process.execPath has spaces on this machine ("Program Files"); the fixture path and cwd are Unicode.
  assert.ok(process.execPath.length > 0);
  const cfg = {
    adapter: { command: process.execPath, args: [copiedFixture, 'echo-stdin'] },
    limits: { timeoutSeconds: 10, maxOutputBytes: 8192 }
  };
  const result = await runProcess(cfg, workDir, 'unicode path prompt 測試', logPath, { env: baseSpawnEnv() });
  assert.equal(result.ok, true, 'result=' + JSON.stringify(result));
  const log = fs.readFileSync(logPath, 'utf8');
  const cwdLine = log.split(/\r?\n/).find(l => l.startsWith('CWD='));
  const observed = cwdLine.slice('CWD='.length);
  const norm = p => process.platform === 'win32' ? fs.realpathSync(p).toLowerCase() : fs.realpathSync(p);
  assert.equal(norm(observed), norm(workDir));
  assert.ok(log.includes('unicode path prompt 測試'));
});

test('13b. adapter executable path with spaces and Unicode', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const unicodeDir = path.join(tmp, 'adapter bin ü 測試');
  const workDir = path.join(tmp, 'work dir ü 測試');
  fs.mkdirSync(unicodeDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  const logPath = path.join(tmp, 'attempt.log');

  if (process.platform === 'win32') {
    // Hard links/symlinks to the running node.exe are blocked (EPERM) on this
    // account, so copy a small stdin-filtering system executable into a
    // Unicode/space path to verify the adapter command path itself.
    const systemExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'findstr.exe');
    if (!fs.existsSync(systemExe)) {
      t.skip('System32 findstr.exe not available for Unicode executable path test');
      return;
    }
    const copiedExe = path.join(unicodeDir, 'adapter findstr ü 測試.exe');
    try {
      fs.copyFileSync(systemExe, copiedExe);
    } catch (e) {
      t.skip('cannot copy executable into Unicode/space temp path: ' + e.code);
      return;
    }
    const cfg = {
      adapter: { command: copiedExe, args: ['.'] },
      limits: { timeoutSeconds: 10, maxOutputBytes: 8192 }
    };
    const result = await runProcess(cfg, workDir, 'C\nA\nB\n', logPath, { env: baseSpawnEnv() });
    assert.equal(result.ok, true, 'result=' + JSON.stringify(result));
    const lines = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/);
    assert.deepEqual(lines, ['C', 'A', 'B']);
    return;
  }

  const exeName = 'node adapter';
  const linkedExe = path.join(unicodeDir, exeName);
  let linkMethod = null;
  try {
    fs.linkSync(process.execPath, linkedExe);
    linkMethod = 'hardlink';
  } catch (e1) {
    try {
      fs.symlinkSync(process.execPath, linkedExe);
      linkMethod = 'symlink';
    } catch (e2) {
      t.skip('cannot create executable link/copy with spaces/Unicode in this temp filesystem: ' + e1.code + '/' + e2.code);
      return;
    }
  }
  const copiedFixture = path.join(unicodeDir, 'adapter fixture ü 測試.mjs');
  fs.copyFileSync(ADAPTER, copiedFixture);
  const cfg = {
    adapter: { command: linkedExe, args: [copiedFixture, 'echo-stdin'] },
    limits: { timeoutSeconds: 10, maxOutputBytes: 8192 }
  };
  const result = await runProcess(cfg, workDir, 'linked adapter prompt 測試', logPath, { env: baseSpawnEnv() });
  assert.equal(result.ok, true, 'link=' + linkMethod + ' result=' + JSON.stringify(result));
  const log = fs.readFileSync(logPath, 'utf8');
  assert.ok(log.includes('linked adapter prompt 測試'));
  const cwdLine = log.split(/\r?\n/).find(l => l.startsWith('CWD='));
  const norm = p => fs.realpathSync(p);
  assert.equal(norm(cwdLine.slice('CWD='.length)), norm(workDir));
});

test('8. non-zero child exit status is reported as failure with exit code preserved', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({ mode: 'exit-code', params: ['7'] });
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 7);
  assert.equal(result.signal, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.truncated, false);
  assert.equal(result.error, '');
  const log = fs.readFileSync(logPath, 'utf8');
  assert.match(log, /EXIT_MODE/);
  assert.match(log, /STDERR_EXIT/);
});

test('9. missing executable fails with bounded spawn error', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const missing = path.join(tmp, 'does-not-exist-veil-adapter');
  const cfg = directConfig({ adapter: { command: missing, args: [] } });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, null);
  assert.match(result.error, /ENOENT/);
  assert.match(result.cleanup.note, /Spawn error/);
  assert.ok(Date.now() - started < 5000);
  assert.ok(fs.existsSync(logPath));
});

test('10. execution timeout is hard bounded without descendants', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({ mode: 'sleep', params: ['30000'], limits: { timeoutSeconds: 1 } });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.equal(result.ok, false);
  assert.equal(result.cleanup.attempted, true);
  if (process.platform === 'win32') assert.equal(result.cleanup.method, 'windows-taskkill');
  else assert.equal(result.cleanup.method, 'posix-process-group-sigterm');
  assert.ok(elapsed < 9000, 'timeout must be hard bounded, elapsed=' + elapsed);
  assert.ok(fs.existsSync(logPath));
});

test('10b. timeout remains hard bounded when a descendant holds stdout/stderr open', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const pidFile = path.join(tmp, 'descendant.pid');
  const cfg = directConfig({ mode: 'tree-timeout', params: [pidFile], limits: { timeoutSeconds: 1 } });
  t.after(async () => {
    if (fs.existsSync(pidFile)) await killPidVerified(Number(fs.readFileSync(pidFile, 'utf8')), 6000);
  });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.equal(result.ok, false);
  assert.equal(result.cleanup.attempted, true);
  assert.ok(elapsed < 10000, 'timeout with descendant must be hard bounded, elapsed=' + elapsed);
  assert.ok(fs.existsSync(pidFile), 'descendant pid file should exist');
  const descPid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(Number.isInteger(descPid) && descPid > 0);
  const dead = await waitFor(() => !isAlive(descPid), 3000);
  assert.equal(dead, true, 'descendant holding pipes must be terminated after timeout');
  if (process.platform === 'win32') {
    assert.equal(result.cleanup.method, 'windows-taskkill');
    assert.equal(result.cleanup.confirmed, false);
    assert.match(result.cleanup.note, /taskkill/);
  } else {
    assert.match(result.cleanup.method, /^posix-process-group-sig/);
    assert.equal(result.cleanup.confirmed, true);
  }
});

test('10c. C1 direct child exit with descendant holding pipes reports unverified cleanup and fails', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const pidFile = path.join(tmp, 'descendant.pid');
  const cfg = directConfig({ mode: 'descendant-hold', params: [pidFile, '3000'], limits: { timeoutSeconds: 10 } });
  let descPid = null;
  t.after(async () => { if (descPid) await killPidVerified(descPid, 6000); });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  const elapsed = Date.now() - started;
  descPid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.truncated, false);
  if (process.platform === 'win32') {
    assert.equal(result.cleanup.confirmed, false);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.error, /descendant cleanup is unconfirmed/i);
    assert.equal(result.cleanup.attempted, false, 'Windows must not signal after direct child exit');
    assert.equal(result.cleanup.descendantsUnverified, true);
    assert.match(result.cleanup.note, /PID reuse|streams stayed open/i);
  } else {
    assert.equal(result.cleanup.attempted, true);
    assert.equal(result.cleanup.method, 'posix-process-group-sigkill');
    assert.equal(result.cleanup.confirmed, true);
    assert.equal(result.cleanup.descendantsUnverified, false);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.error, '');
  }
  assert.ok(elapsed < 6000, 'runner must settle after direct child exit, elapsed=' + elapsed);
  const log = fs.readFileSync(logPath, 'utf8');
  assert.match(log, /PARENT_DONE/);
  assert.ok(Number.isInteger(descPid) && descPid > 0);
});

test('10d. timeout race after direct child exit with descendant holding pipes still times out (Windows)', { timeout: 25000 }, async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows-specific no-signal-after-exit semantics; POSIX SIGKILL group escalation is covered by 10e');
    return;
  }
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const pidFile = path.join(tmp, 'descendant.pid');
  const cfg = directConfig({ mode: 'descendant-hold', params: [pidFile, '9000'], limits: { timeoutSeconds: 1 } });
  let descPid = null;
  t.after(async () => { if (descPid) await killPidVerified(descPid, 12000); });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  const elapsed = Date.now() - started;
  descPid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.equal(result.timedOut, true);
  assert.equal(result.error, 'Timed out after 1000ms');
  assert.equal(result.ok, false);
  assert.ok(elapsed < 12000, 'timeout must settle after bounded termination grace, elapsed=' + elapsed);
  assert.equal(result.cleanup.attempted, false, 'Windows must not signal after direct child exit to avoid PID reuse');
  assert.equal(result.cleanup.confirmed, false);
  assert.match(result.cleanup.note, /Direct child already exited; no signal sent to avoid PID reuse; descendant cleanup not confirmed/);
  assert.equal(isAlive(descPid), true, 'descendant is not killed after direct exit on Windows');
  assert.match(fs.readFileSync(logPath, 'utf8'), /PARENT_DONE/);
});

test('10e. POSIX timeout escalation reaches SIGKILL when parent and descendant ignore SIGTERM', { timeout: 30000 }, async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX SIGKILL process-group escalation is not verifiable on Windows; Windows exitCloseTimer/timeout race is covered by 10d');
    return;
  }
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const pidFile = path.join(tmp, 'descendant.pid');
  const cfg = directConfig({ mode: 'tree-ignore-term', params: [pidFile, '20000'], limits: { timeoutSeconds: 1 } });
  let descPid = null;
  t.after(async () => { if (descPid) await killPidVerified(descPid, 8000); });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  const elapsed = Date.now() - started;
  descPid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(Number.isInteger(descPid) && descPid > 0);
  assert.equal(result.timedOut, true);
  assert.equal(result.ok, false);
  assert.equal(result.cleanup.attempted, true);
  assert.equal(result.cleanup.method, 'posix-process-group-sigkill');
  assert.equal(result.cleanup.confirmed, true);
  assert.equal(result.cleanup.descendantsUnverified, false);
  assert.ok(elapsed >= 4500, 'SIGKILL escalation must wait the TERM grace, elapsed=' + elapsed);
  assert.ok(elapsed < 12000, 'SIGKILL escalation must remain bounded, elapsed=' + elapsed);
  assert.equal(await waitFor(() => !isAlive(descPid), 3000), true, 'descendant must be terminated by SIGKILL escalation');
});

test('10f. POSIX escaped descendant retaining inherited pipes fails cleanup conservatively', { timeout: 30000 }, async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX process-group escape semantics are POSIX-only; Windows descendant pipe retention is covered by 10c/10d');
    return;
  }
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const pidFile = path.join(tmp, 'descendant.pid');
  const cfg = directConfig({ mode: 'descendant-escape-hold', params: [pidFile, '8000'], limits: { timeoutSeconds: 10 } });
  let descPid = null;
  t.after(async () => { if (descPid) await killPidVerified(descPid, 8000); });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  const elapsed = Date.now() - started;
  descPid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(Number.isInteger(descPid) && descPid > 0);
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.cleanup.attempted, true);
  assert.equal(result.cleanup.method, 'posix-process-group-sigkill');
  assert.equal(result.cleanup.confirmed, false);
  assert.equal(result.cleanup.descendantsUnverified, true);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.match(result.error, /descendant cleanup is unconfirmed/i);
  assert.match(result.cleanup.note, /left the process group|outside the group/i);
  assert.ok(elapsed < 7000, 'escaped descendant cleanup check must be bounded, elapsed=' + elapsed);
  assert.equal(isAlive(descPid), true, 'escaped descendant remains alive outside the original process group');
  await killPidVerified(descPid, 8000);
});

test('C5 Windows slow taskkill settles within absolute deadline and cleans up taskkill helper', { timeout: 30000 }, async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows async taskkill seam is Windows-specific');
    return;
  }
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const tkPidFile = path.join(tmp, 'taskkill.pid');
  const cfg = directConfig({ mode: 'sleep', params: ['30000'], limits: { timeoutSeconds: 1 } });
  let tkPid = null;
  t.after(async () => { if (tkPid) await killPidVerified(tkPid, 6000); });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, {
    env: baseSpawnEnv(),
    taskkill: { command: process.execPath, prefixArgs: [ADAPTER, 'slow-taskkill', '8000', '0', tkPidFile] }
  });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.equal(result.ok, false);
  assert.equal(result.cleanup.method, 'windows-taskkill');
  assert.equal(result.cleanup.confirmed, false);
  assert.ok(elapsed < 9000, 'slow taskkill must not extend settlement past absolute deadline, elapsed=' + elapsed);
  if (fs.existsSync(tkPidFile)) tkPid = Number(fs.readFileSync(tkPidFile, 'utf8'));
  if (tkPid) {
    assert.equal(await waitForProcessExit(tkPid, 6000), true, 'taskkill helper must not be left running');
  }
});

test('C5 Windows denied taskkill records cleanup error and falls back to bounded child kill', { timeout: 30000 }, async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows taskkill failure seam is Windows-specific');
    return;
  }
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({ mode: 'sleep', params: ['30000'], limits: { timeoutSeconds: 1 } });
  const started = Date.now();
  const result = await runProcess(cfg, tmp, 'prompt', logPath, {
    env: baseSpawnEnv(),
    taskkill: { command: process.execPath, prefixArgs: [ADAPTER, 'slow-taskkill', '0', '1'] }
  });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.equal(result.ok, false);
  assert.equal(result.cleanup.method, 'windows-taskkill');
  assert.equal(result.cleanup.confirmed, false);
  assert.match(result.cleanup.error, /taskkill exit status 1/);
  assert.ok(elapsed < 9000, 'denied taskkill must remain bounded, elapsed=' + elapsed);
  assert.ok(fs.existsSync(logPath));
});

test('11. excessive output sets truncated, fails the task and caps the log with marker', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({ mode: 'spam', params: ['5000', '0'], limits: { maxOutputBytes: 1024 } });
  const result = await runProcess(cfg, tmp, 'prompt', logPath, { env: baseSpawnEnv() });
  assert.equal(result.truncated, true);
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 0);
  assert.equal(result.error, '');
  const log = fs.readFileSync(logPath, 'utf8');
  assert.equal(Buffer.byteLength(log, 'utf8'), 1024 + Buffer.byteLength(CAP_MARKER, 'utf8'));
  assert.equal(log.endsWith(CAP_MARKER), true);
  assert.equal(log.slice(0, 1024), 'A'.repeat(1024));

  const tmp2 = makeTempDir(t);
  const logPath2 = path.join(tmp2, 'attempt.log');
  const cfg2 = directConfig({ mode: 'spam', params: ['600', '600'], limits: { maxOutputBytes: 1024 } });
  const result2 = await runProcess(cfg2, tmp2, 'prompt', logPath2, { env: baseSpawnEnv() });
  assert.equal(result2.truncated, true);
  assert.equal(result2.ok, false);
  const log2 = fs.readFileSync(logPath2, 'utf8');
  assert.equal(Buffer.byteLength(log2, 'utf8'), 1024 + Buffer.byteLength(CAP_MARKER, 'utf8'));
  assert.equal(log2.endsWith(CAP_MARKER), true);
});

test('12. oversized prompt (UTF-8 bytes) is rejected before launch or state mutation', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const cfg = makeConfig({ mode: 'marker', params: [path.join(tmp, 'marker.txt')], limits: { maxPromptBytes: 1024, maxLaunches: 4 } });
  const probeTask = { id: 'task-a', role: 'backend', dependsOn: [], goal: '' };
  const probeState = { config: cfg, results: {} };
  const baseBytes = Buffer.byteLength(buildPrompt(probeState, probeTask), 'utf8');
  const n = Math.ceil((1024 - baseBytes) / 2) + 1;
  const goal = 'é'.repeat(n);
  const promptText = buildPrompt(probeState, { ...probeTask, goal });
  assert.ok(Buffer.byteLength(promptText, 'utf8') > 1024, 'prompt must exceed byte limit');
  assert.ok(promptText.length < 1024, 'prompt must stay below limit in UTF-16 code units to prove byte counting');
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal }]);
  const run = createRun({ runsDir: runs, config: cfg, spec, mode: 'demo' });
  const r = runCli(['resume', '--id', run.id], { env: { SWARMKIT_RUNS_DIR: runs } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /exceeds maxPromptBytes limit 1024/);
  const state = readJson(path.join(run.dir, 'state.json'));
  assert.equal(state.launches, 0);
  assert.equal(state.attempts.length, 0);
  assert.equal(state.results['task-a'].status, 'pending');
  assert.equal(fs.existsSync(path.join(run.dir, 'active.lock')), false);
  assert.deepEqual(fs.readdirSync(run.dir).filter(f => f.endsWith('.log') || f.includes('.prompt.')), []);
});

test('EPIPE / closed child stdin resolves gracefully without crashing the runner', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({ mode: 'close-stdin', limits: { timeoutSeconds: 10, maxOutputBytes: 4096 } });
  const result = await runProcess(cfg, tmp, 'X'.repeat(300000), logPath, { env: baseSpawnEnv() });
  assert.equal(typeof result, 'object');
  if (!result.ok) {
    assert.match(result.error, /stdin write failed/);
  }
  assert.ok(fs.existsSync(logPath));
});

test('argv transport budget helpers enforce Windows limit boundaries', () => {
  assert.equal(argvBudgetLength('node', ['a'], 'bc'), 10);
  assert.equal(argvBudgetLength('node', [], 'x'), 7);
  // node(4)+1 + input(N)+1 <= 30000 => N <= 29994
  assert.doesNotThrow(() => assertArgvBudget('node', [], 'x'.repeat(29994), 'win32'));
  assert.throws(() => assertArgvBudget('node', [], 'x'.repeat(29995), 'win32'), /exceeds the conservative Windows limit of 30000/);
  assert.doesNotThrow(() => assertArgvBudget('node', [], 'x'.repeat(100000), 'linux'));
});

test('argv transport budget rejects oversized prompt before spawn on Windows', { timeout: 30000 }, async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows argv budget enforcement is platform-limited to win32');
    return;
  }
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({
    mode: 'echo-argv',
    adapter: { promptTransport: 'argv' },
    limits: { timeoutSeconds: 5, maxOutputBytes: 4096 }
  });
  const result = await runProcess(cfg, tmp, 'x'.repeat(30001), logPath, { env: baseSpawnEnv() });
  assert.equal(result.ok, false);
  assert.match(result.error, /exceeds the conservative Windows limit/);
  assert.match(result.cleanup.note, /Argv budget check failed before spawn/);
  assert.ok(fs.existsSync(logPath));
});

test('redaction across the output cap boundary never leaks secret bytes into the log', { timeout: 30000 }, async (t) => {
  const tmp = makeTempDir(t);
  const logPath = path.join(tmp, 'attempt.log');
  const cfg = directConfig({ mode: 'leak-split', params: [DEFAULT_AUTH_ENV, '1024'], limits: { maxOutputBytes: 1024 } });
  const redactor = createRedactor([{ name: DEFAULT_AUTH_ENV, value: SYNTHETIC_SECRET }]);
  const result = await runProcess(cfg, tmp, 'prompt', logPath, {
    env: baseSpawnEnv({ [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET }),
    redactor
  });
  assert.equal(result.truncated, true);
  assert.equal(result.ok, false);
  const log = fs.readFileSync(logPath, 'utf8');
  assert.equal(log.includes(SYNTHETIC_SECRET), false, 'full secret must not persist');
  assert.equal(log.includes(SYNTHETIC_SECRET.slice(0, 8)), false, 'secret prefix must not leak across cap boundary');
  assert.equal(log.includes(SYNTHETIC_SECRET.slice(7)), false, 'secret suffix must not leak across cap boundary');
  assert.match(log, /\[REDACT/);
  assert.equal(Buffer.byteLength(log, 'utf8'), 1024 + Buffer.byteLength(CAP_MARKER, 'utf8'));
});
