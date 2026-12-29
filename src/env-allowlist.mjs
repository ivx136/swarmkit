// Shared environment allowlist policy for adapter children and Git preflight.
// Kept dependency-free so both config.mjs and environment.mjs can import it
// without creating a cycle.

// Adapter allowlist: runtime essentials only. Proxy variables are intentionally
// excluded so credential-bearing proxy URLs are not forwarded by default.
export const ADAPTER_ENV_ALLOWLIST = [
  'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'SystemDrive', 'ComSpec',
  'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'SHELL', 'USER',
  'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'
];

// Minimal local-only Git preflight allowlist: no proxy variables and no network
// CA variables. Git preflight only needs local filesystem/process essentials.
export const GIT_ENV_ALLOWLIST = [
  'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'SystemDrive', 'ComSpec',
  'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ'
];

// Proxy variable names are excluded from forwarding and are also reserved so
// an authEnv configured with one of these names cannot be injected into a child.
export const EXCLUDED_PROXY_ENV_NAMES = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy'
];

// Runtime-control variables must never be supplied as an explicit authEnv.
// Setting one of these in the adapter environment could alter process startup,
// module loading, certificate validation or SwarmKit's own runtime controls.
export const RESERVED_RUNTIME_ENV_NAMES = [
  'SWARMKIT_RUNS_DIR',
  'NODE_OPTIONS',
  'NODE_PATH', 'NODE_DEBUG', 'NODE_V8_COVERAGE', 'NODE_COMPILE_CACHE',
  'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY', 'NODE_NO_WARNINGS',
  'NODE_PENDING_DEPRECATION', 'NODE_PRESERVE_SYMLINKS', 'NODE_REPL_EXTERNAL_MODULE',
  'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH',
  'PYTHONPATH', 'PYTHONSTARTUP',
  'BASH_ENV', 'IFS', 'PS4',
  'GIT_SSH_COMMAND', 'GIT_EXEC_PATH', 'GIT_CONFIG_COUNT'
];

const RESERVED_RUNTIME_PREFIXES = ['npm_config_', 'pi_', 'git_config_'];

const RESERVED_LOWER = new Set(
  [...ADAPTER_ENV_ALLOWLIST, ...GIT_ENV_ALLOWLIST, ...EXCLUDED_PROXY_ENV_NAMES, ...RESERVED_RUNTIME_ENV_NAMES].map(k => k.toLowerCase())
);

// True when an environment variable name collides (case-insensitively) with a
// variable managed by the base adapter/Git allowlists, a proxy variable, or a
// SwarmKit/runtime-control namespace.
export function isReservedEnvName(name) {
  if (typeof name !== 'string' || !name) return false;
  const lower = name.toLowerCase();
  if (RESERVED_LOWER.has(lower)) return true;
  return RESERVED_RUNTIME_PREFIXES.some(prefix => lower.startsWith(prefix));
}
