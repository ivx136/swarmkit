import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildBaseEnv, buildGitEnv, buildChildEnv, collectSecretValues, lookupEnvValue, git, ENV_ALLOWLIST, GIT_ENV_ALLOWLIST
} from '../src/environment.mjs';
import { effectiveAuthEnvName, DEFAULT_AUTH_ENV } from '../src/config.mjs';
import {
  defaultConfig, makeConfig, makeSpec, makeTempDir, createRun, createGitWorkspace,
  runCli, baseSpawnEnv, SYNTHETIC_SECRET, SYNTHETIC_OTHER_SECRET, readAllTextFiles, readJson
} from './.fixtures/helpers.mjs';

test('14a. buildBaseEnv copies only allowlisted variables and excludes ambient secrets', () => {
  const source = {
    PATH: '/usr/bin',
    HOME: '/home/tester',
    SystemRoot: 'C:\\Windows',
    AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET,
    'VEIL_FAKE_AUTH': SYNTHETIC_SECRET,
    UNRELATED_TOKEN: 'VEIL_SECRET_0K1P2M3N',
    Path: '/windows/path'
  };
  const posix = buildBaseEnv(source, 'linux');
  assert.equal(posix.PATH, '/usr/bin');
  assert.equal(posix.HOME, '/home/tester');
  assert.equal(Object.hasOwn(posix, 'AMBIENT_UNRELATED_SECRET'), false);
  assert.equal(Object.hasOwn(posix, 'VEIL_FAKE_AUTH'), false);
  assert.equal(Object.hasOwn(posix, 'UNRELATED_TOKEN'), false);
  for (const key of Object.keys(posix)) assert.ok(ENV_ALLOWLIST.includes(key), 'unexpected env key ' + key);
  assert.equal(JSON.stringify(posix).includes(SYNTHETIC_SECRET), false);

  const win = buildBaseEnv(source, 'win32');
  assert.equal(win.PATH, '/windows/path'); // case-insensitive lookup of Path -> canonical PATH
  assert.equal(win.SystemRoot, 'C:\\Windows');
  assert.equal(Object.hasOwn(win, 'AMBIENT_UNRELATED_SECRET'), false);
  assert.equal(Object.hasOwn(win, 'VEIL_FAKE_AUTH'), false);
  assert.deepEqual(buildBaseEnv(null, 'linux'), {});
});

test('14b. lookupEnvValue respects platform case sensitivity', () => {
  const source = { Path: 'C:\\bin', Veil_Secret_Test: 'x' };
  assert.equal(lookupEnvValue(source, 'PATH', 'win32'), 'C:\\bin');
  assert.equal(lookupEnvValue(source, 'PATH', 'linux'), undefined);
  assert.equal(lookupEnvValue(source, 'Path', 'linux'), 'C:\\bin');
  assert.equal(lookupEnvValue(source, 'VEIL_SECRET_TEST', 'win32'), 'x');
  assert.equal(lookupEnvValue(source, 'VEIL_SECRET_TEST', 'linux'), undefined);
  assert.equal(lookupEnvValue(undefined, 'PATH', 'linux'), undefined);
});

test('14c. collectSecretValues returns only configured auth env values', () => {
  const cfg = defaultConfig();
  assert.equal(effectiveAuthEnvName(cfg), DEFAULT_AUTH_ENV);
  const source = { [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET, AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET };
  assert.deepEqual(collectSecretValues(cfg, { sourceEnv: source, platform: 'linux' }), [
    { name: DEFAULT_AUTH_ENV, value: SYNTHETIC_SECRET }
  ]);
  assert.deepEqual(collectSecretValues(cfg, { sourceEnv: { AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET } }), []);
  const noAuth = { ...cfg, adapter: { command: 'node', args: ['x.mjs'] } };
  assert.deepEqual(collectSecretValues(noAuth, { sourceEnv: source }), []);
  const explicit = { ...cfg, adapter: { ...cfg.adapter, authEnv: 'SWARMKIT_TEST_AUTH' } };
  assert.deepEqual(collectSecretValues(explicit, { sourceEnv: { SWARMKIT_TEST_AUTH: SYNTHETIC_SECRET } }), [
    { name: 'SWARMKIT_TEST_AUTH', value: SYNTHETIC_SECRET }
  ]);
});

test('14d. buildChildEnv includes authorized auth only when requested and fails closed when missing', () => {
  const cfg = defaultConfig();
  const source = {
    PATH: '/bin',
    HOME: '/home/tester',
    [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET,
    AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET
  };
  const withAuth = buildChildEnv(cfg, { sourceEnv: source, includeAuth: true, platform: 'linux' });
  assert.equal(withAuth[DEFAULT_AUTH_ENV], SYNTHETIC_SECRET);
  assert.equal(withAuth.PATH, '/bin');
  assert.equal(Object.hasOwn(withAuth, 'AMBIENT_UNRELATED_SECRET'), false);
  assert.equal(JSON.stringify(withAuth).includes(SYNTHETIC_OTHER_SECRET), false);

  const noAuth = buildChildEnv(cfg, { sourceEnv: source, includeAuth: false, platform: 'linux' });
  assert.equal(Object.hasOwn(noAuth, DEFAULT_AUTH_ENV), false);
  assert.equal(Object.hasOwn(noAuth, 'AMBIENT_UNRELATED_SECRET'), false);

  assert.throws(
    () => buildChildEnv(cfg, { sourceEnv: { PATH: '/bin', AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET }, includeAuth: true, platform: 'linux' }),
    /Provider auth environment variable .* is not set/
  );

  const noAuthCfg = { ...cfg, adapter: { command: 'node', args: ['x.mjs'] } };
  const env = buildChildEnv(noAuthCfg, { sourceEnv: source, includeAuth: true, platform: 'linux' });
  assert.equal(Object.hasOwn(env, DEFAULT_AUTH_ENV), false);

  // Windows-style case-insensitive auth lookup.
  const winSource = { Path: 'C:\\Windows\\System32', [DEFAULT_AUTH_ENV.toLowerCase()]: SYNTHETIC_SECRET };
  const winEnv = buildChildEnv(cfg, { sourceEnv: winSource, includeAuth: true, platform: 'win32' });
  assert.equal(winEnv[DEFAULT_AUTH_ENV], SYNTHETIC_SECRET);
  assert.equal(winEnv.PATH, 'C:\\Windows\\System32');
});

test('14e. git helper enforces preflight and git env excludes auth vars', (t) => {
  const tmp = makeTempDir(t);
  const ws = createGitWorkspace(tmp);
  assert.equal(git(ws.workspace, 'rev-parse', '--is-inside-work-tree'), 'true');
  const baseEnv = buildBaseEnv({ PATH: process.env.PATH, [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET, AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET });
  assert.equal(Object.hasOwn(baseEnv, DEFAULT_AUTH_ENV), false);
  assert.equal(Object.hasOwn(baseEnv, 'AMBIENT_UNRELATED_SECRET'), false);
  assert.equal(Object.values(baseEnv).includes(SYNTHETIC_SECRET), false);
  assert.throws(() => git(ws.workspace, 'status', '--definitely-not-a-git-flag'), /Git preflight failed/);
});

test('14f. CLI live adapter sees authorized auth env and no unrelated ambient secret', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const config = makeConfig({
    mode: 'env-probe',
    params: [DEFAULT_AUTH_ENV, 'AMBIENT_UNRELATED_SECRET', 'PATH'],
    limits: { maxLaunches: 2, maxOutputBytes: 4096 }
  });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'probe environment' }]);
  const run = createRun({ runsDir: runs, config, spec, mode: 'live', workspaceInfo: ws });
  const r = runCli(['resume', '--id', run.id, '--execute'], {
    env: {
      SWARMKIT_RUNS_DIR: runs,
      [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET,
      AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET
    }
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const state = JSON.parse(fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8'));
  assert.equal(state.results['task-a'].status, 'completed');
  const log = fs.readFileSync(path.join(run.dir, state.results['task-a'].log), 'utf8');
  const match = log.match(/ENV_PRESENCE=(\{.*\})/);
  assert.ok(match, 'adapter env probe output expected: ' + log);
  const presence = JSON.parse(match[1]);
  assert.equal(presence[DEFAULT_AUTH_ENV], true, 'authorized auth env must be present for adapter');
  assert.equal(presence.AMBIENT_UNRELATED_SECRET, false, 'unrelated ambient secret must be absent for adapter');
  assert.equal(presence.PATH, true);
  const files = readAllTextFiles(run.dir);
  for (const [name, text] of Object.entries(files)) {
    assert.equal(text.includes(SYNTHETIC_SECRET), false, 'auth secret leaked in ' + name);
    assert.equal(text.includes(SYNTHETIC_OTHER_SECRET), false, 'unrelated secret leaked in ' + name);
  }
});

test('14g. git preflight subprocess does not receive authorized auth env', (t) => {
  if (process.platform === 'win32') {
    t.skip('fake git shim cannot be executed with shell:false on Windows; buildBaseEnv isolation is covered by 14a/14e');
    return;
  }
  const tmp = makeTempDir(t);
  const binDir = path.join(tmp, 'fakebin');
  fs.mkdirSync(binDir);
  const logFile = path.join(tmp, 'git-env.log');
  const which = spawnSync('which', ['git'], { encoding: 'utf8' });
  assert.equal(which.status, 0, 'real git must be discoverable');
  const realGit = which.stdout.trim();
  const script = '#!/bin/sh\n' +
    'if [ -n "${' + DEFAULT_AUTH_ENV + ':-}" ]; then echo PRESENT >> "' + logFile + '"; else echo ABSENT >> "' + logFile + '"; fi\n' +
    'if [ -n "${AMBIENT_UNRELATED_SECRET:-}" ]; then echo PRESENT_UNRELATED >> "' + logFile + '"; else echo ABSENT_UNRELATED >> "' + logFile + '"; fi\n' +
    'if [ -n "${VEIL_SECRET_9XGJWVE0:-}" ]; then echo PRESENT_PROXY >> "' + logFile + '"; else echo ABSENT_PROXY >> "' + logFile + '"; fi\n' +
    'if [ -n "${NODE_EXTRA_CA_CERTS:-}" ]; then echo PRESENT_CA >> "' + logFile + '"; else echo ABSENT_CA >> "' + logFile + '"; fi\n' +
    'exec "' + realGit + '" "$@"\n';
  fs.writeFileSync(path.join(binDir, 'git'), script, { mode: 0o755 });
  fs.chmodSync(path.join(binDir, 'git'), 0o755);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const marker = path.join(tmp, 'marker.txt');
  const config = makeConfig({ mode: 'marker', params: [marker], limits: { maxLaunches: 2 } });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'marker task' }]);
  const run = createRun({ runsDir: runs, config, spec, mode: 'live', workspaceInfo: ws });
  const hostPath = process.env.PATH || '';
  const r = runCli(['resume', '--id', run.id, '--execute'], {
    env: {
      SWARMKIT_RUNS_DIR: runs,
      PATH: binDir + path.delimiter + hostPath,
      [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET,
      AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET,
      VEIL_SECRET_9XGJWVE0: 'http://proxyuser:VEIL_PASSWORD_SHIM4T2K@proxy.invalid:8080',
      NODE_EXTRA_CA_CERTS: '/tmp/synthetic-ca.pem'
    }
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(marker), true, 'adapter should run');
  const lines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/);
  assert.ok(lines.length >= 2, 'git wrapper should be invoked for branch/HEAD preflight');
  assert.equal(lines.includes('PRESENT'), false, 'auth env must not reach git preflight');
  assert.equal(lines.includes('PRESENT_UNRELATED'), false, 'ambient secret must not reach git preflight');
  assert.equal(lines.includes('PRESENT_PROXY'), false, 'proxy env must not reach git preflight');
  assert.equal(lines.includes('PRESENT_CA'), false, 'CA env must not reach git preflight');
  assert.ok(lines.every(l => l === 'ABSENT' || l === 'ABSENT_UNRELATED' || l === 'ABSENT_PROXY' || l === 'ABSENT_CA'));
});

test('14h. explicit authEnv accepts default and normal names and injects only for adapter', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const names = [DEFAULT_AUTH_ENV, 'SWARMKIT_TEST_AUTH'];
  for (const name of names) {
    const config = makeConfig({
      mode: 'env-probe',
      params: [name, 'AMBIENT_UNRELATED_SECRET', 'PATH'],
      provider: false,
      adapter: { authEnv: name },
      limits: { maxLaunches: 2, maxOutputBytes: 4096 }
    });
    const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'probe explicit auth env' }]);
    const run = createRun({ runsDir: runs, config, spec, mode: 'live', workspaceInfo: ws });
    const r = runCli(['resume', '--id', run.id, '--execute'], {
      env: {
        SWARMKIT_RUNS_DIR: runs,
        [name]: SYNTHETIC_SECRET,
        AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET
      }
    });
    assert.equal(r.status, 0, name + ': ' + r.stdout + r.stderr);
    const state = JSON.parse(fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8'));
    assert.equal(state.results['task-a'].status, 'completed', name);
    const log = fs.readFileSync(path.join(run.dir, state.results['task-a'].log), 'utf8');
    const match = log.match(/ENV_PRESENCE=(\{.*\})/);
    assert.ok(match, name + ' env probe output expected: ' + log);
    const presence = JSON.parse(match[1]);
    assert.equal(presence[name], true, name + ' must be present for adapter');
    assert.equal(presence.AMBIENT_UNRELATED_SECRET, false, name + ' unrelated secret must be absent');
    assert.equal(presence.PATH, true, name);
    const files = readAllTextFiles(run.dir);
    for (const [file, text] of Object.entries(files)) {
      assert.equal(text.includes(SYNTHETIC_SECRET), false, name + ' secret leaked in ' + file);
      assert.equal(text.includes(SYNTHETIC_OTHER_SECRET), false, name + ' unrelated secret leaked in ' + file);
    }
  }
});

test('S1 proxy variables with synthetic credentials are excluded from adapter and Git environments', () => {
  const proxyUrl = 'http://proxyuser:SYNTH_PROXY_PASS_4R7Q@proxy.invalid:8080';
  const source = {
    PATH: '/usr/bin',
    HOME: '/home/tester',
    SystemRoot: 'C:\\Windows',
    HTTPS_PROXY: proxyUrl,
    https_proxy: proxyUrl,
    HTTP_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    NO_PROXY: 'proxy.invalid',
    no_proxy: 'proxy.invalid',
    ALL_PROXY: proxyUrl,
    all_proxy: proxyUrl,
    NODE_EXTRA_CA_CERTS: '/tmp/ca.pem',
    SSL_CERT_FILE: '/tmp/ca.pem',
    SSL_CERT_DIR: '/tmp/certs',
    [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET,
    AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET
  };
  for (const platform of ['linux', 'win32']) {
    const adapter = buildBaseEnv(source, platform);
    const gitEnv = buildGitEnv(source, platform);
    for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'ALL_PROXY', 'all_proxy']) {
      assert.equal(Object.keys(adapter).some(k => k.toLowerCase() === key.toLowerCase()), false, platform + ' adapter proxy ' + key);
      assert.equal(Object.keys(gitEnv).some(k => k.toLowerCase() === key.toLowerCase()), false, platform + ' git proxy ' + key);
    }
    for (const key of ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
      assert.equal(Object.hasOwn(gitEnv, key), false, platform + ' git CA var ' + key);
    }
    assert.equal(JSON.stringify(adapter).includes('SYNTH_PROXY_PASS_4R7Q'), false);
    assert.equal(JSON.stringify(gitEnv).includes('SYNTH_PROXY_PASS_4R7Q'), false);
    assert.equal(JSON.stringify(gitEnv).includes(SYNTHETIC_SECRET), false);
    assert.equal(JSON.stringify(gitEnv).includes('NODE_EXTRA_CA_CERTS'), false);
  }
  // Windows case-insensitive proxy exclusion.
  const win = buildBaseEnv({ Path: 'C:\\bin', Https_Proxy: proxyUrl, https_proxy: proxyUrl }, 'win32');
  assert.equal(win.PATH, 'C:\\bin');
  assert.equal(JSON.stringify(win).includes('SYNTH_PROXY_PASS_4R7Q'), false);
});

test('S1 buildChildEnv refuses authEnv collision even if validateConfig was bypassed', () => {
  const cfg = {
    adapter: { command: process.execPath, args: ['x.mjs'], authEnv: 'HTTPS_PROXY' },
    limits: { timeoutSeconds: 10, maxLaunches: 2, maxOutputBytes: 4096 },
    roles: { backend: 'x' }
  };
  assert.throws(
    () => buildChildEnv(cfg, { sourceEnv: { PATH: '/bin', HTTPS_PROXY: 'http://u:SECRET_PROXY_VALUE@proxy.invalid' }, includeAuth: true, platform: 'linux' }),
    /reserved environment variable name/
  );
  let err = null;
  try { buildChildEnv(cfg, { sourceEnv: { PATH: '/bin' }, platform: 'linux' }); } catch (e) { err = e; }
  assert.ok(err);
  assert.equal(err.message.includes('SECRET_PROXY_VALUE'), false);
});

test('S1 adapter probe cannot see proxy values and run artifacts contain no synthetic proxy/auth credentials', (t) => {
  const tmp = makeTempDir(t);
  const runs = path.join(tmp, 'runs');
  const ws = createGitWorkspace(tmp);
  const proxyUrl = 'http://proxyuser:SYNTH_PROXY_PASS_4R7Q@proxy.invalid:8080';
  const config = makeConfig({
    mode: 'env-probe',
    params: ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'NODE_EXTRA_CA_CERTS', DEFAULT_AUTH_ENV, 'PATH'],
    limits: { maxLaunches: 2, maxOutputBytes: 4096 }
  });
  const spec = makeSpec([{ id: 'task-a', role: 'backend', dependsOn: [], goal: 'probe proxy isolation' }]);
  const run = createRun({ runsDir: runs, config, spec, mode: 'live', workspaceInfo: ws });
  const r = runCli(['resume', '--id', run.id, '--execute'], {
    env: {
      SWARMKIT_RUNS_DIR: runs,
      HTTPS_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      HTTP_PROXY: proxyUrl,
      NODE_EXTRA_CA_CERTS: '/tmp/synthetic-ca.pem',
      [DEFAULT_AUTH_ENV]: SYNTHETIC_SECRET,
      AMBIENT_UNRELATED_SECRET: SYNTHETIC_OTHER_SECRET
    }
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const state = JSON.parse(fs.readFileSync(path.join(run.dir, 'state.json'), 'utf8'));
  const log = fs.readFileSync(path.join(run.dir, state.results['task-a'].log), 'utf8');
  const valuesMatch = log.match(/ENV_VALUES=(\{.*\})/);
  assert.ok(valuesMatch, 'adapter env values expected: ' + log);
  const values = JSON.parse(valuesMatch[1]);
  assert.equal(values.HTTPS_PROXY, null);
  assert.equal(values.https_proxy, null);
  assert.equal(values.HTTP_PROXY, null);
  assert.equal(values.NODE_EXTRA_CA_CERTS, '/tmp/synthetic-ca.pem', 'adapter allowlist retains non-credential CA path; Git allowlist excludes it');
  assert.equal(values[DEFAULT_AUTH_ENV], '[REDACTED:' + DEFAULT_AUTH_ENV + ']', 'adapter receives authorized auth env (redacted in log)');
  assert.ok(values.PATH);
  const files = readAllTextFiles(run.dir);
  for (const [name, text] of Object.entries(files)) {
    assert.equal(text.includes('SYNTH_PROXY_PASS_4R7Q'), false, 'proxy credential leaked in ' + name);
    assert.equal(text.includes(proxyUrl), false, 'proxy URL leaked in ' + name);
    assert.equal(text.includes(SYNTHETIC_SECRET), false, 'auth secret leaked in ' + name);
    assert.equal(text.includes(SYNTHETIC_OTHER_SECRET), false, 'unrelated secret leaked in ' + name);
  }
});

test('S4 buildChildEnv refuses runtime-control authEnv names case-insensitively and accepts provider auth names', () => {
  const sourceEnv = {
    PATH: '/bin',
    NODE_OPTIONS: 'SYNTHETIC_RUNTIME_VALUE_9Q2M',
    'KENARI_API_KEY': 'SYNTHETIC_PROVIDER_VALUE_7K3P'
  };
  const badNames = ['NODE_OPTIONS', 'NODE_OPTIONS'.toLowerCase(), 'node_options', 'Node_Options', 'NODE_PATH', 'ld_preload'];
  for (const name of badNames) {
    const cfg = {
      adapter: { command: process.execPath, args: ['x.mjs'], authEnv: name },
      limits: { timeoutSeconds: 10, maxLaunches: 2, maxOutputBytes: 4096 },
      roles: { backend: 'x' }
    };
    let error = null;
    try { buildChildEnv(cfg, { sourceEnv, includeAuth: true, platform: 'linux' }); } catch (e) { error = e; }
    assert.ok(error, 'runtime-control authEnv must be refused even if validateConfig was bypassed: ' + name);
    assert.match(error.message, /reserved environment variable name/);
    assert.equal(error.message.includes('SYNTHETIC_RUNTIME_VALUE_9Q2M'), false);
    assert.equal(error.message.includes(name), false);
  }
  const goodCfg = {
    adapter: { command: process.execPath, args: ['x.mjs'], authEnv: 'KENARI_API_KEY' },
    limits: { timeoutSeconds: 10, maxLaunches: 2, maxOutputBytes: 4096 },
    roles: { backend: 'x' }
  };
  const env = buildChildEnv(goodCfg, { sourceEnv, includeAuth: true, platform: 'linux' });
  assert.equal(env['KENARI_API_KEY'], 'SYNTHETIC_PROVIDER_VALUE_7K3P');
  assert.equal(Object.hasOwn(env, 'NODE_OPTIONS'), false);
});
