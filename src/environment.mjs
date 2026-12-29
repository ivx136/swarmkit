import { spawnSync } from 'node:child_process';
import { effectiveAuthEnvName, die } from './config.mjs';
import { ADAPTER_ENV_ALLOWLIST, GIT_ENV_ALLOWLIST, isReservedEnvName } from './env-allowlist.mjs';

// Explicit child-process environment allowlist. Never copy process.env wholesale.
// Note: Pi's own shell tools and child processes can still read the authorized
// provider auth variable and user files, so this is an isolation boundary for
// unrelated ambient variables, not an OS sandbox.
// Proxy variables are intentionally excluded from the adapter allowlist.
export const ENV_ALLOWLIST = ADAPTER_ENV_ALLOWLIST;
export { GIT_ENV_ALLOWLIST };

// Case-insensitive lookup on Windows; exact lookup on POSIX.
export function lookupEnvValue(sourceEnv, name, platform = process.platform) {
  if (!sourceEnv || typeof sourceEnv !== 'object') return undefined;
  if (platform === 'win32') {
    const lower = name.toLowerCase();
    for (const key of Object.keys(sourceEnv)) {
      if (key.toLowerCase() === lower && sourceEnv[key] !== undefined) return sourceEnv[key];
    }
    return undefined;
  }
  return Object.hasOwn(sourceEnv, name) ? sourceEnv[name] : undefined;
}

function buildEnvFromAllowlist(allowlist, sourceEnv, platform) {
  const out = {};
  if (!sourceEnv || typeof sourceEnv !== 'object') return out;
  if (platform === 'win32') {
    const actualByLower = new Map();
    for (const key of Object.keys(sourceEnv)) actualByLower.set(key.toLowerCase(), key);
    const seen = new Set();
    for (const name of allowlist) {
      const lower = name.toLowerCase();
      if (seen.has(lower)) continue;
      const actual = actualByLower.get(lower);
      if (actual === undefined) continue;
      const value = sourceEnv[actual];
      if (value === undefined) continue;
      out[name] = value;
      seen.add(lower);
    }
    return out;
  }
  for (const name of allowlist) {
    if (Object.hasOwn(sourceEnv, name) && sourceEnv[name] !== undefined) out[name] = sourceEnv[name];
  }
  return out;
}

export function buildBaseEnv(sourceEnv = process.env, platform = process.platform) {
  return buildEnvFromAllowlist(ADAPTER_ENV_ALLOWLIST, sourceEnv, platform);
}

// Minimal local-only environment for Git preflight: no proxy or network CA vars.
export function buildGitEnv(sourceEnv = process.env, platform = process.platform) {
  return buildEnvFromAllowlist(GIT_ENV_ALLOWLIST, sourceEnv, platform);
}

export function collectSecretValues(cfg, { sourceEnv = process.env, platform = process.platform } = {}) {
  const name = effectiveAuthEnvName(cfg);
  if (!name) return [];
  const value = lookupEnvValue(sourceEnv, name, platform);
  if (typeof value !== 'string' || value.length === 0) return [];
  return [{ name, value }];
}

export function buildChildEnv(cfg, { sourceEnv = process.env, includeAuth = true, platform = process.platform } = {}) {
  const env = buildBaseEnv(sourceEnv, platform);
  const name = effectiveAuthEnvName(cfg);
  if (!name) return env;
  // Defense-in-depth: refuse to overwrite an allowlisted/reserved variable even
  // if the config bypassed validateConfig.
  if (isReservedEnvName(name)) {
    die('Invalid adapter.authEnv: variable name collides with a reserved environment variable name and is not allowed.');
  }
  if (!includeAuth) return env;
  const value = lookupEnvValue(sourceEnv, name, platform);
  if (typeof value !== 'string' || value.length === 0) {
    // Fail closed instead of silently launching without configured provider auth.
    die('Provider auth environment variable ' + name + ' is not set; configure it before live execution (value is never stored).');
  }
  env[name] = value;
  return env;
}

// Git preflight uses the minimal local-only allowlist and never receives provider auth.
export function git(cwd, ...args) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 10000,
    shell: false,
    windowsHide: true,
    env: buildGitEnv(process.env)
  });
  if (r.error || r.status !== 0) {
    die('Git preflight failed: ' + (r.error?.message || r.stderr?.trim() || args[0]));
  }
  return r.stdout.trim();
}
