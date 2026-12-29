import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeFileSynced } from './checkpoint.mjs';
import { buildBaseEnv } from './environment.mjs';

const IS_WIN = process.platform === 'win32';
const TERM_GRACE_MS = 5000;
const HARD_SETTLE_MS = 6000; // termination start + 5s force grace + 1s settle
const EXIT_CLOSE_GRACE_MS = 1000;
const MAX_WIN_ARGV_UTF16 = 30000;
const REDACTION_TAIL_CAP = 8192;

const mono = () => performance.now();

export function argvBudgetLength(command, args, input) {
  const parts = [command, ...(Array.isArray(args) ? args : []), input];
  return parts.reduce((sum, part) => sum + String(part).length + 1, 0);
}

export function assertArgvBudget(command, args, input, platform = process.platform) {
  if (platform !== 'win32') return;
  const length = argvBudgetLength(command, args, input);
  if (length > MAX_WIN_ARGV_UTF16) {
    throw new Error('Prompt argv length ' + length + ' UTF-16 units exceeds the conservative Windows limit of ' + MAX_WIN_ARGV_UTF16 + '; use promptTransport "stdin" or shorten the prompt.');
  }
}

// Cross-platform child runner with hard bounded lifetime.
// POSIX: spawn detached so the child leads its own process group; signals target
// only this spawn's group (-child.pid), SIGTERM then SIGKILL after grace.
// Windows: not detached; taskkill.exe /PID <pid> /T /F is spawned asynchronously
// with a hard absolute settle deadline, then child.kill fallback. Descendant
// termination cannot be independently verified on Windows, so cleanup.confirmed
// stays false there.
// We never signal a PID after observing direct child exit (PID reuse safety).
export function runProcess(cfg, cwd, input, logPath, options = {}) {
  return new Promise(resolve => {
    const startMono = mono();
    const maxOutputBytes = cfg.limits.maxOutputBytes;
    const timeoutMs = cfg.limits.timeoutSeconds * 1000;
    const timeoutDeadline = startMono + timeoutMs;
    const redactor = options.redactor || null;
    const abortSignal = options.signal || null;
    const transport = cfg.adapter.promptTransport === 'argv' ? 'argv' : 'stdin';
    const tail = redactor && Number.isFinite(redactor.tailBytes)
      ? Math.min(Math.max(0, redactor.tailBytes), REDACTION_TAIL_CAP)
      : 0;
    const captureLimit = maxOutputBytes + tail;

    let child = null;
    let childPid = null;
    let settled = false;
    let directExited = false;
    let exitInfo = null;
    let closeSeen = false;
    let terminating = false;
    let timedOut = false;
    let truncated = false;
    let interrupted = false;
    let error = '';
    let totalBytes = 0;
    let capturedBytes = 0;
    const chunks = [];
    const cleanup = { attempted: false, method: null, confirmed: false, error: '', note: '', descendantsUnverified: false };
    let timeoutTimer = null;
    let forceTimer = null;
    let settleTimer = null;
    let exitCloseTimer = null;
    let closeWaitTimer = null;
    let abortListener = null;
    const taskkillChildren = [];

    function destroyStreams() {
      if (!child) return;
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
      try { child.stdin?.destroy(); } catch {}
    }

    function onData(chunk) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += b.length;
      if (totalBytes > maxOutputBytes) truncated = true;
      const remaining = captureLimit - capturedBytes;
      if (remaining > 0) {
        const part = b.length > remaining ? b.subarray(0, remaining) : b;
        chunks.push(part);
        capturedBytes += part.length;
      }
    }

    function cleanupGroupAlive() {
      if (!Number.isInteger(childPid) || childPid <= 0) return true;
      try {
        process.kill(-childPid, 0);
        return true;
      } catch (e) {
        if (e && e.code === 'ESRCH') return false;
        return true;
      }
    }

    function confirmCleanup() {
      if (!cleanup.attempted) {
        cleanup.confirmed = false;
        return;
      }
      if (IS_WIN) {
        cleanup.confirmed = false;
        if (!cleanup.note) {
          cleanup.note = 'Windows taskkill /T /F used; descendant termination cannot be independently verified.';
        }
        return;
      }
      if (!Number.isInteger(childPid) || childPid <= 0) {
        cleanup.confirmed = false;
        return;
      }
      // POSIX cleanup is confirmed only when the original process group is
      // gone AND no inherited stdout/stderr pipe remains open. A descendant that
      // left the process group while retaining pipes keeps the close event from
      // firing, so disappearing group membership alone is not sufficient.
      const groupAlive = cleanupGroupAlive();
      cleanup.confirmed = !groupAlive && closeSeen;
      if (cleanup.confirmed) cleanup.descendantsUnverified = false;
    }

    function waitForCleanupAfterKill(code, sig) {
      const deadline = mono() + EXIT_CLOSE_GRACE_MS;
      const check = () => {
        closeWaitTimer = null;
        if (settled) return;
        const groupAlive = cleanupGroupAlive();
        const finalCode = exitInfo ? exitInfo.code : code;
        const finalSig = exitInfo ? exitInfo.signal : sig;
        if (!groupAlive && closeSeen) {
          cleanup.confirmed = true;
          cleanup.descendantsUnverified = false;
          finish(finalCode, finalSig);
          return;
        }
        if (mono() >= deadline) {
          cleanup.confirmed = false;
          cleanup.descendantsUnverified = true;
          if (!groupAlive) {
            if (!error) error = 'Direct child exited but output streams stayed open after process group termination; descendant cleanup is unconfirmed (a descendant may have left the process group).';
            if (!cleanup.note) cleanup.note = 'POSIX process group is gone but output streams remained open; a descendant outside the group may still be running. Descendant cleanup is unconfirmed.';
          } else {
            if (!error) error = 'Process group remained alive after SIGKILL grace; descendant cleanup is unconfirmed.';
            if (!cleanup.note) cleanup.note = 'POSIX process group still has live members after SIGKILL grace; descendant cleanup is unconfirmed.';
          }
          finish(finalCode, finalSig);
          return;
        }
        closeWaitTimer = setTimeout(check, 20);
      };
      check();
    }

    function fallbackChildKill() {
      if (settled || directExited || !child) return;
      try {
        child.kill('SIGKILL');
      } catch (e) {
        const msg = 'child.kill failed: ' + (e && e.message ? e.message : String(e));
        cleanup.error = cleanup.error ? cleanup.error + '; ' + msg : msg;
      }
    }

    function spawnWindowsTaskkill() {
      if (!Number.isInteger(childPid) || childPid <= 0) return;
      cleanup.attempted = true;
      cleanup.method = 'windows-taskkill';
      if (!cleanup.note) {
        cleanup.note = 'Windows process tree termination uses taskkill /T /F; descendant termination is not independently verifiable.';
      }
      // Avoid stacking multiple taskkill processes if a previous one is still running.
      const active = taskkillChildren.find(t => t && t.exitCode === null && t.killed !== true);
      if (active) return;
      const seam = options.taskkill;
      const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
      const command = seam && seam.command ? seam.command : path.join(systemRoot, 'System32', 'taskkill.exe');
      const prefixArgs = seam && Array.isArray(seam.prefixArgs) ? seam.prefixArgs.map(String) : [];
      const args = [...prefixArgs, '/PID', String(childPid), '/T', '/F'];
      let tk;
      try {
        tk = spawn(command, args, {
          shell: false,
          windowsHide: true,
          stdio: 'ignore',
          env: buildBaseEnv(process.env)
        });
      } catch (e) {
        const reason = 'taskkill spawn failed: ' + (e && e.message ? e.message : String(e));
        cleanup.error = cleanup.error ? cleanup.error + '; ' + reason : reason;
        fallbackChildKill();
        return;
      }
      taskkillChildren.push(tk);
      tk.on('error', (e) => {
        const reason = 'taskkill error: ' + (e && e.message ? e.message : String(e));
        cleanup.error = cleanup.error ? cleanup.error + '; ' + reason : reason;
        fallbackChildKill();
      });
      tk.on('exit', (code, sig) => {
        if (settled) return;
        if (code !== 0) {
          const reason = 'taskkill exit status ' + (code === null ? 'null' : code) + (sig ? ' signal ' + sig : '');
          cleanup.error = cleanup.error ? cleanup.error + '; ' + reason : reason;
          fallbackChildKill();
        }
      });
    }

    function terminateTree(sig) {
      if (!child || !Number.isInteger(childPid) || childPid <= 0) {
        if (!cleanup.note) cleanup.note = 'No child process to terminate.';
        return;
      }
      if (IS_WIN && directExited) {
        cleanup.descendantsUnverified = true;
        if (!cleanup.note) cleanup.note = 'Direct child already exited; no signal sent to avoid PID reuse; descendant cleanup not confirmed.';
        return;
      }
      if (IS_WIN) {
        spawnWindowsTaskkill();
        return;
      }
      cleanup.attempted = true;
      cleanup.method = sig === 'SIGKILL' ? 'posix-process-group-sigkill' : 'posix-process-group-sigterm';
      try {
        process.kill(-childPid, sig);
      } catch (e) {
        if (e && e.code === 'ESRCH') {
          // Group already gone.
        } else {
          cleanup.error = e.message;
          // Avoid child.kill fallback after direct exit (PID reuse); group signal is still attempted.
          if (!directExited) {
            try {
              child.kill(sig);
            } catch (e2) {
              cleanup.error += '; child.kill failed: ' + e2.message;
            }
          }
        }
      }
      confirmCleanup();
      if (!cleanup.confirmed) cleanup.descendantsUnverified = true;
    }

    function beginTermination(kind, message) {
      if (settled || terminating) return;
      terminating = true;
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (exitCloseTimer) {
        clearTimeout(exitCloseTimer);
        exitCloseTimer = null;
      }
      if (kind === 'timeout') {
        timedOut = true;
        if (!error) error = 'Timed out after ' + timeoutMs + 'ms';
      }
      if (kind === 'interrupt') {
        interrupted = true;
        if (!error) error = message || 'Interrupted';
      }
      const termStart = mono();
      const forceAt = termStart + TERM_GRACE_MS;
      const settleAt = termStart + HARD_SETTLE_MS;
      terminateTree('SIGTERM');
      forceTimer = setTimeout(() => {
        if (settled) return;
        if (IS_WIN && directExited) {
          cleanup.descendantsUnverified = true;
          return;
        }
        terminateTree('SIGKILL');
        if (!IS_WIN) {
          waitForCleanupAfterKill(exitInfo ? exitInfo.code : null, exitInfo ? exitInfo.signal : null);
        }
      }, Math.max(1, forceAt - mono()));
      settleTimer = setTimeout(() => {
        if (settled) return;
        if (IS_WIN) {
          if (!directExited) {
            // Hard settle: stop waiting for taskkill; attempt direct child kill fallback.
            fallbackChildKill();
          }
          cleanup.descendantsUnverified = true;
        }
        confirmCleanup();
        if (cleanup.attempted && !cleanup.confirmed) cleanup.descendantsUnverified = true;
        if (!cleanup.note) {
          cleanup.note = cleanup.attempted
            ? 'Bounded settle after termination grace; child close event did not arrive.'
            : 'Bounded settle after termination grace; direct child did not exit.';
        }
        destroyStreams();
        finish(exitInfo ? exitInfo.code : null, exitInfo ? exitInfo.signal : null);
      }, Math.max(1, settleAt - mono()));
    }

    function forceKillNow() {
      if (settled) return;
      if (IS_WIN && directExited) {
        cleanup.descendantsUnverified = true;
        if (!cleanup.note) cleanup.note = 'Direct child already exited; force kill skipped to avoid PID reuse.';
        return;
      }
      terminateTree('SIGKILL');
    }

    function finish(code, sig) {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceTimer) clearTimeout(forceTimer);
      if (settleTimer) clearTimeout(settleTimer);
      if (exitCloseTimer) clearTimeout(exitCloseTimer);
      if (closeWaitTimer) clearTimeout(closeWaitTimer);
      if (abortSignal && abortListener) {
        try { abortSignal.removeEventListener('abort', abortListener); } catch {}
      }
      if (cleanup.attempted) {
        confirmCleanup();
        if (!cleanup.confirmed) cleanup.descendantsUnverified = true;
        if (!cleanup.confirmed && !cleanup.note) {
          cleanup.note = 'Process group may still have live members; cleanup not confirmed.';
        }
      }
      // Never leave our own taskkill helper processes or handles running.
      for (const tk of taskkillChildren) {
        try { tk.kill('SIGKILL'); } catch {}
        try { tk.removeAllListeners?.(); } catch {}
        try { tk.unref?.(); } catch {}
      }
      taskkillChildren.length = 0;
      destroyStreams();
      if (child) {
        try { child.removeAllListeners?.(); } catch {}
        if (typeof child.unref === 'function') {
          try { child.unref(); } catch {}
        }
      }
      let text = Buffer.concat(chunks).toString('utf8');
      if (redactor) text = redactor.redact(text);
      let out = Buffer.from(text, 'utf8');
      if (out.length > maxOutputBytes) {
        truncated = true;
        out = out.subarray(0, maxOutputBytes);
      }
      let output = out.toString('utf8');
      if (truncated) output += '\n[output capped]\n';
      let logWriteError = '';
      try {
        writeFileSynced(logPath, output, { mode: 0o600, flag: 'wx' });
      } catch (e) {
        logWriteError = 'Failed to write attempt log: ' + e.message;
      }
      const rawError = error || logWriteError || (timedOut ? 'Timed out after ' + timeoutMs + 'ms' : '');
      const finalError = redactor ? redactor.redact(rawError) : rawError;
      const exitCode = code === undefined ? null : code;
      const cleanupUnconfirmed = cleanup.descendantsUnverified ||
        (cleanup.attempted && !cleanup.confirmed);
      resolve({
        exitCode,
        signal: sig || null,
        timedOut,
        truncated,
        error: finalError,
        elapsedMs: Math.max(0, Math.round(mono() - startMono)),
        ok: code === 0 && !finalError && !timedOut && !truncated && !interrupted && !cleanupUnconfirmed,
        interrupted,
        cleanup: { ...cleanup }
      });
    }

    if (abortSignal && abortSignal.aborted) {
      interrupted = true;
      const reason = abortSignal.reason;
      error = reason instanceof Error ? reason.message : (typeof reason === 'string' && reason ? reason : 'Interrupted');
      cleanup.note = 'Interrupted before spawn.';
      finish(null, null);
      return;
    }

    if (transport === 'argv') {
      try {
        assertArgvBudget(cfg.adapter.command, cfg.adapter.args, input);
      } catch (e) {
        error = e.message;
        cleanup.note = 'Argv budget check failed before spawn.';
        finish(null, null);
        return;
      }
    }

    const args = transport === 'argv' ? [...cfg.adapter.args, input] : [...cfg.adapter.args];
    const stdio = transport === 'stdin' ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'];
    const childEnv = options.env || buildBaseEnv(process.env);

    try {
      child = spawn(cfg.adapter.command, args, {
        cwd,
        shell: false,
        windowsHide: true,
        detached: !IS_WIN,
        stdio,
        env: childEnv
      });
    } catch (e) {
      error = e.message;
      cleanup.note = 'Spawn failed synchronously.';
      finish(null, null);
      return;
    }

    childPid = Number.isInteger(child.pid) && child.pid > 0 ? child.pid : null;

    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});

    child.on('error', (e) => {
      if (settled) return;
      if (!error) error = e.message;
      if (!cleanup.note) cleanup.note = 'Spawn error event received.';
      finish(null, null);
    });

    child.on('exit', (code, sig) => {
      directExited = true;
      exitInfo = { code: code === undefined ? null : code, signal: sig || null };
      if (settled) return;
      if (terminating) {
        // Keep forceTimer for POSIX group SIGKILL escalation; never settle early via exitCloseTimer.
        return;
      }
      if (forceTimer) {
        clearTimeout(forceTimer);
        forceTimer = null;
      }
      if (closeSeen) return;
      if (exitCloseTimer) clearTimeout(exitCloseTimer);
      exitCloseTimer = setTimeout(() => {
        if (settled || terminating) return;
        if (IS_WIN) {
          destroyStreams();
          // Never signal/taskkill after direct child exit (PID reuse safety).
          cleanup.descendantsUnverified = true;
          if (!error) error = 'Direct child exited but output streams stayed open; descendant cleanup is unconfirmed';
          if (!cleanup.note) cleanup.note = 'Direct child exited while output streams stayed open; no signal sent after direct exit to avoid PID reuse; descendant cleanup is unconfirmed.';
          finish(exitInfo ? exitInfo.code : null, exitInfo ? exitInfo.signal : null);
          return;
        }
        // POSIX: escalate process-group SIGKILL and confirm cleanup asynchronously.
        terminating = true;
        cleanup.attempted = true;
        cleanup.method = 'posix-process-group-sigkill';
        if (Number.isInteger(childPid) && childPid > 0) {
          try {
            process.kill(-childPid, 'SIGKILL');
          } catch (e) {
            if (!(e && e.code === 'ESRCH')) cleanup.error = e.message;
          }
          cleanup.confirmed = false;
          cleanup.descendantsUnverified = true;
          waitForCleanupAfterKill(exitInfo ? exitInfo.code : null, exitInfo ? exitInfo.signal : null);
        } else {
          cleanup.confirmed = false;
          cleanup.descendantsUnverified = true;
          if (!error) error = 'Direct child exited but output streams stayed open; descendant cleanup is unconfirmed';
          if (!cleanup.note) cleanup.note = 'POSIX process group cleanup could not be attempted without a valid child PID.';
          finish(exitInfo ? exitInfo.code : null, exitInfo ? exitInfo.signal : null);
        }
      }, EXIT_CLOSE_GRACE_MS);
    });

    child.on('close', (code, sig) => {
      closeSeen = true;
      if (settled) return;
      if (exitCloseTimer) {
        clearTimeout(exitCloseTimer);
        exitCloseTimer = null;
      }
      const finalCode = code !== undefined && code !== null ? code : (exitInfo ? exitInfo.code : null);
      const finalSig = sig || (exitInfo ? exitInfo.signal : null);
      if (terminating && !IS_WIN) {
        confirmCleanup();
        if (cleanup.attempted && !cleanup.confirmed) {
          // Wait for the forced SIGKILL stage against the process group.
          return;
        }
      }
      finish(finalCode, finalSig);
    });

    if (transport === 'stdin' && child.stdin) {
      // Attach error handler before writing; EPIPE/closed stdin must not crash the runner.
      child.stdin.on('error', (e) => {
        if (settled) return;
        if (!error) error = 'stdin write failed: ' + (e && e.message ? e.message : String(e));
      });
      try {
        child.stdin.write(Buffer.from(input, 'utf8'));
        child.stdin.end();
      } catch (e) {
        if (!error) error = 'stdin write failed: ' + (e && e.message ? e.message : String(e));
      }
    }

    const timeoutDelay = Math.max(1, timeoutDeadline - mono());
    timeoutTimer = setTimeout(() => { beginTermination('timeout'); }, timeoutDelay);

    if (abortSignal) {
      abortListener = () => {
        const reason = abortSignal.reason;
        const msg = reason instanceof Error ? reason.message : (typeof reason === 'string' && reason ? reason : 'Interrupted');
        beginTermination('interrupt', msg);
      };
      if (abortSignal.aborted) abortListener();
      else {
        try { abortSignal.addEventListener('abort', abortListener, { once: true }); } catch {}
      }
    }

    // onControl must run before onSpawn so onSpawn can abort/force-kill if lock metadata update fails.
    if (typeof options.onControl === 'function') {
      try {
        options.onControl({ forceKill: forceKillNow });
      } catch {}
    }
    if (typeof options.onSpawn === 'function') {
      try {
        options.onSpawn({ pid: childPid, pgid: IS_WIN ? null : childPid });
      } catch {}
    }
  });
}
