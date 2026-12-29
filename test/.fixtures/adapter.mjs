import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const rawArgs = process.argv.slice(2);
const mode = rawArgs[0] || 'echo-stdin';
const params = rawArgs.slice(1).filter(a => a !== '--provider' && a !== 'kenari');

function readStdin() {
  return new Promise(resolve => {
    const chunks = [];
    process.stdin.on('data', c => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const argvInfo = () => JSON.stringify(process.argv.slice(2));

switch (mode) {
  case 'echo-stdin': {
    const text = await readStdin();
    console.log('ARGV_JSON=' + argvInfo());
    console.log('STDIN_TEXT_BEGIN');
    process.stdout.write(text);
    console.log('\nSTDIN_TEXT_END');
    console.log('CWD=' + process.cwd());
    break;
  }
  case 'echo-argv': {
    const text = await readStdin();
    console.log('ARGV_JSON=' + argvInfo());
    console.log('STDIN_BYTES=' + Buffer.byteLength(text));
    break;
  }
  case 'echo-args': {
    await readStdin();
    console.log('ARGS_JSON=' + JSON.stringify(params));
    break;
  }
  case 'exit-code': {
    await readStdin();
    console.log('EXIT_MODE');
    console.error('STDERR_EXIT');
    process.exitCode = Number(params[0] || 1);
    break;
  }
  case 'sleep': {
    console.log('SLEEP_START');
    const ms = Math.min(Number(params[0] || 30000), 8000);
    await sleep(ms);
    console.log('SLEEP_DONE');
    break;
  }
  case 'hold-pipes': {
    // Bounded lifetime so a denied OS kill cannot leave a fixture running.
    const lifetime = Math.min(Number(params[0] || 6000), 20000);
    if (params.includes('ignore-term')) {
      try { process.on('SIGTERM', () => {}); } catch {}
    }
    const timer = setTimeout(() => process.exit(0), lifetime);
    timer.unref?.();
    setInterval(() => {}, 1000);
    break;
  }
  case 'tree-timeout': {
    const pidFile = params[0];
    const lifetime = Math.min(Number(params[1] || 2500), 15000);
    const d = spawn(process.execPath, [self, 'hold-pipes', String(lifetime)], { stdio: ['ignore', 'inherit', 'inherit'] });
    fs.writeFileSync(pidFile, String(d.pid));
    console.log('TREE_PARENT_STARTED');
    await sleep(lifetime);
    process.exit(0);
    break;
  }
  case 'descendant-hold': {
    const pidFile = params[0];
    const lifetime = Math.min(Number(params[1] || 9000), 20000);
    const d = spawn(process.execPath, [self, 'hold-pipes', String(lifetime)], {
      stdio: ['ignore', 'inherit', 'inherit'],
      detached: process.platform === 'win32',
      windowsHide: true
    });
    fs.writeFileSync(pidFile, String(d.pid));
    console.log('PARENT_DONE');
    process.exit(0);
    break;
  }
  case 'descendant-escape-hold': {
    // POSIX escaped descendant: leaves the parent's process group/session but
    // keeps inherited stdout/stderr pipes open. Bounded lifetime for teardown.
    const pidFile = params[0];
    const lifetime = Math.min(Number(params[1] || 8000), 20000);
    const d = spawn(process.execPath, [self, 'hold-pipes', String(lifetime)], {
      stdio: ['ignore', 'inherit', 'inherit'],
      detached: true,
      windowsHide: true
    });
    fs.writeFileSync(pidFile, String(d.pid));
    console.log('PARENT_DONE');
    process.exit(0);
    break;
  }
  case 'tree-ignore-term': {
    // Parent and inherited-pipe descendant ignore SIGTERM so the runner must
    // genuinely reach SIGKILL escalation before the bounded lifetime ends.
    const pidFile = params[0];
    const lifetime = Math.min(Number(params[1] || 20000), 20000);
    try { process.on('SIGTERM', () => {}); } catch {}
    const d = spawn(process.execPath, [self, 'hold-pipes', String(lifetime), 'ignore-term'], {
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true
    });
    fs.writeFileSync(pidFile, String(d.pid));
    console.log('TREE_PARENT_STARTED');
    await sleep(lifetime);
    process.exit(0);
    break;
  }
  case 'env-probe': {
    await readStdin();
    const out = {};
    const values = {};
    for (const n of params) {
      out[n] = Boolean(process.env[n]);
      values[n] = process.env[n] === undefined ? null : process.env[n];
    }
    console.log('ENV_PRESENCE=' + JSON.stringify(out));
    console.log('ENV_VALUES=' + JSON.stringify(values));
    break;
  }
  case 'leak-secret': {
    await readStdin();
    const secret = process.env[params[0]] || '';
    process.stdout.write('LEAD ' + secret + ' TAIL\n');
    process.stderr.write('ERR ' + secret + '\n');
    break;
  }
  case 'leak-split': {
    const secret = process.env[params[0]] || '';
    const cap = Number(params[1] || 1024);
    await readStdin();
    process.stdout.write('A'.repeat(Math.max(0, cap - 7)) + secret.slice(0, 7));
    await sleep(20);
    process.stdout.write(secret.slice(7) + 'B'.repeat(200));
    await sleep(20);
    break;
  }
  case 'close-stdin': {
    try { process.stdin.destroy(); } catch {}
    console.log('STDIN_CLOSED');
    await sleep(150);
    break;
  }
  case 'fail-once': {
    const counter = params[0];
    const text = await readStdin();
    if (text.includes('FAIL_ONCE') && !fs.existsSync(counter)) {
      fs.writeFileSync(counter, 'seen');
      console.log('FIRST_ATTEMPT_FAILURE');
      process.exitCode = 3;
    } else {
      console.log('SUCCESS_OUTPUT');
    }
    break;
  }
  case 'two-task': {
    const dumpFile = params[0];
    const text = await readStdin();
    if (text.includes('TASK_ONE_RAW_MARKER')) {
      console.log('RAW_PREDECESSOR_OUTPUT_DO_NOT_FORWARD');
    } else {
      fs.writeFileSync(dumpFile, text, 'utf8');
      console.log('SECOND_TASK_OK');
    }
    break;
  }
  case 'drop-lock': {
    const lockPath = params[0];
    const counter = params[1] || null;
    await readStdin();
    if (counter && fs.existsSync(counter)) {
      console.log('LOCK_KEPT_ON_RETRY');
      break;
    }
    if (counter) fs.writeFileSync(counter, 'dropped');
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try {
        const meta = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (Number.isInteger(meta.childPid) && meta.childPid > 0) break;
      } catch {}
      await sleep(10);
    }
    try { fs.unlinkSync(lockPath); console.log('LOCK_DROPPED'); }
    catch (e) { console.log('LOCK_UNLINK_ERROR=' + e.code); }
    break;
  }
  case 'descendant-hold-once': {
    const pidFile = params[0];
    const counter = params[1];
    const lifetime = Math.min(Number(params[2] || 2000), 15000);
    await readStdin();
    if (!fs.existsSync(counter)) {
      fs.writeFileSync(counter, 'seen');
      const d = spawn(process.execPath, [self, 'hold-pipes', String(lifetime)], {
        stdio: ['ignore', 'inherit', 'inherit'],
        detached: process.platform === 'win32',
        windowsHide: true
      });
      fs.writeFileSync(pidFile, String(d.pid));
      console.log('PARENT_DONE_WITH_DESCENDANT');
      process.exit(0);
    } else {
      console.log('SECOND_ATTEMPT_SUCCESS');
    }
    break;
  }
  case 'slow-taskkill': {
    // Fake terminator seam for C5: sleeps then exits with a chosen status.
    const ms = Number(params[0] || 0);
    const code = Number(params[1] || 0);
    const marker = params[2] || '';
    if (marker) fs.writeFileSync(marker, String(process.pid));
    if (ms > 0) await sleep(ms);
    process.exit(code);
  }
  case 'cleanup-leak': {
    // Prints a synthetic proxy/auth credential and secret marker for S1 checks.
    await readStdin();
    process.stdout.write('PROXY=' + (process.env.HTTPS_PROXY || '(absent)') + '\n');
    process.stdout.write('AUTH=' + (process.env[params[0] || 'KENARI_API_KEY'] || '(absent)') + '\n');
    break;
  }
  case 'spam': {
    const outN = Number(params[0] || 10000);
    const errN = Number(params[1] || 0);
    process.stdout.write('A'.repeat(outN));
    if (errN > 0) process.stderr.write('B'.repeat(errN));
    break;
  }
  case 'marker': {
    await readStdin();
    fs.appendFileSync(params[0], 'INVOKED\n');
    console.log('MARKER_OK');
    break;
  }
  default: {
    await readStdin();
    console.log('UNKNOWN_MODE=' + mode);
    process.exitCode = 2;
  }
}
