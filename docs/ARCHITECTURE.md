# SwarmKit Architecture (Sprint 1.1)

This document describes the implemented and verified architecture of SwarmKit as of the Sprint 1.1 remediation documentation phase. It is based on inspection of `src/*.mjs`, tests, configs, the Sprint 0/1 reports, and the Sprint 1.1 remediation evidence. It does not claim live provider execution or checks that were not run.

## Design constraints

- Dependency-free core: Node.js built-ins only, target Node 20+.
- Sequential execution: one live task per explicit command; demo mode walks the ordered task graph offline with deterministic mocks.
- Local-first checkpoints, prompts/logs, private evidence, human review gate.
- Task output is untrusted evidence, not authority. Process exit success does not prove correctness.
- Scope boundaries during the Sprint 1.1 documentation phase: only `README.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/HANDOFF.md`, and the four new `docs/SPRINT-01.1-*.md` reports were changed; `src/**`, `test/**`, configs, examples, `docs/ROADMAP.md`, `docs/SPRINT-00-REPORT.md`, `docs/SPRINT-01-REPORT.md`, `docs/reviews/*`, prompts, and `.swarmkit/` historical artifacts were untouched.

## Module responsibilities

| Module | Responsibility |
| --- | --- |
| `src/cli.mjs` | CLI parsing/dispatch (`help`, `plan`, `run`, `resume`, `status`, `report`), command preflight, `advance()` orchestration, expected-snapshot authorization under lock, prompt/report construction, signal handling, lock-loss and cleanup-unconfirmed retention, recovery evidence, demo mock execution, report file generation. |
| `src/config.mjs` | Config validation including reserved-env collision rejection, optional limit/auth-env derivation, safe JSON parse error reporting, spec/graph validation, derived artifact-name helpers, schemaVersion 1 state/attempt/handoff/result/cleanup validation and cross-record consistency (`validateStateConsistency`), legacy consistency (`validateLegacyConsistency`). |
| `src/env-allowlist.mjs` (new in 1.1) | Single source of `ADAPTER_ENV_ALLOWLIST`, `GIT_ENV_ALLOWLIST`, `EXCLUDED_PROXY_ENV_NAMES`, and case-insensitive `isReservedEnvName`. |
| `src/environment.mjs` | Allowlist-based child environment builders (`buildBaseEnv` adapter, `buildGitEnv` minimal local-only Git), case-insensitive Windows lookup, authorized auth env collection/resolution, fail-closed `buildChildEnv`, minimal-env Git preflight helper. |
| `src/execution.mjs` | Bounded adapter process runner: spawn (`shell:false`), stdin/argv transport, Unicode/space paths, output capture/capping, redaction tail, monotonic absolute timeout/interrupt termination deadlines, async Windows `taskkill` with test seam, cleanup metadata including `descendantsUnverified`, bounded settle, stream/child/taskkill-helper cleanup. |
| `src/checkpoint.mjs` | Synced and atomic writes, canonical JSON + SHA-256 manifest creation/verification, legacy manifest migration, handoff file integrity verification, state load/save, guarded state commit verifying lock ownership + revision (`commitStateLockedInGuard`/`commitStateLocked`), orphan evidence detection/archival. |
| `src/lock.mjs` | Atomic lock publication via hard link, metadata validation, liveness/identity checks, guard-serialized read-verify-write/unlink, heartbeat, stale classification/archival, cleanup-unconfirmed sidecar, explicit `--recover-lock` recovery, ownership-safe update/clear/release. |
| `src/guard.mjs` (new in 1.1) | Shared cross-process critical-section guard `withLockGuard(lockPath, fn, {timeoutMs})` using atomic `mkdir` of `active.lock.reclaim`, bounded retry, fail-closed manual-recovery error. |
| `src/privacy.mjs` | In-memory redactor for authorized auth env values and shallow/deep redaction, bounded/validated handoff reader (regular file, non-empty, size, no-follow where supported). Unchanged from Sprint 1. |

## Run lifecycle

### 1. `plan`

1. Parse flags; reject duplicate/unknown/value-less options.
2. Load config (default `ROOT/swarmkit.config.json` or `--config`) and spec (default `ROOT/examples/sprint-01.json` or `--spec`).
3. Validate config and graph; order tasks dependency-first deterministically.
4. Enforce `tasks.length <= limits.maxLaunches`.
5. Print JSON `{name, tasks, limits}`. Optional limit defaults are not injected. No run directory or artifacts are written.

### 2. New `run`

1. Same config/spec/graph validation and launch-cap check as `plan`.
2. Require exactly one of `--demo` or `--execute`.
3. For live mode, workspace preflight with minimal-env Git:
   - realpath must be the Git repository top-level;
   - must not be the SwarmKit checkout;
   - worktree must be clean;
   - current branch must exist and must not be `main`/`master` (case-insensitive);
   - capture `workspace`, `branch`, `baseCommit`;
   - validate required auth env fails closed before creating run artifacts.
4. Generate run ID (`YYYYMMDDTHHMMSS`-style 14 digits + `-` + 8 hex chars), create run dir with mode `0700` under `runsDir()` (default `ROOT/.swarmkit/runs`, optional `SWARMKIT_RUNS_DIR` override).
5. Write `manifest.json` (immutable fields + digest) then `state.json` (`schemaVersion: 1`, pending results, empty `attempts`/`handoffs`, `launches: 0`).
6. Demo mode loops `advance()` until all tasks complete or exitCode is set. Live mode calls `advance()` once for the first incomplete task.

### 3. `advance()` — per-launch orchestration

1. Acquire `active.lock` under the shared guard (`--recover-lock` may archive a confirmed-dead lock + sidecar first); start heartbeat (~10 s, unref); register signal handlers (`SIGINT`, `SIGTERM`, and `SIGHUP` on POSIX). Resume without `--recover-lock` refuses at lock acquisition when `cleanupUnconfirmed` or a sidecar is present, before any state load or launch.
2. Re-read and validate `state.json`; verify manifest and handoff integrity (including legacy manifest migration when applicable); run schemaVersion 1 cross-record consistency validation.
3. Expected-snapshot authorization: `resume` pre-loads only to build `{id, mode, manifestDigest, revision}`; `advance` re-reads under the lock and rejects any mismatch with `Run snapshot authorization failed` before Git preflight, auth resolution, adapter spawn, or state mutation. Demo/new-run loops pass the expected snapshot per iteration. Mode/execute rules and legacy-refusal are checked after snapshot authorization and before Git.
4. Build redactor from authorized auth env value; find first task whose result is not `completed`.
5. If a handoff file was supplied, re-read and validate it; resolve limits and attempt number (`launches + 1`).
6. Preflight checks before state mutation:
   - reject execution of legacy schema-less runs;
   - reject `--handoff` for non-live runs;
   - require `--retry` if the task is `running` or `failed`;
   - enforce launch cap and completed dependencies;
   - for live mode, resolve and validate child env/auth before consuming a launch;
   - read/redact/verify handoff size against `maxHandoffBytes`;
   - build prompt (redacted, no raw predecessor output, labeled untrusted metadata block), enforce UTF-8 `maxPromptBytes`;
   - on Windows with `promptTransport: "argv"`, enforce conservative argv budget.
7. Persist evidence and state inside the shared lock guard:
   - verify lock ownership (`assertLockOwned`) and expected on-disk state revision;
   - detect unreferenced derived prompt/log/handoff targets for this `(taskId, attempt)`; reject symlink/directory/non-regular artifacts fail-closed, otherwise archive them byte-for-byte as `<name>.orphan.<uuid>` before creating new evidence;
   - write redacted handoff copy (exclusive create, synced `0600`) if present;
   - write redacted prompt file (exclusive create, synced `0600`);
   - mutate state: increment `launches`, mark task `running`, finalize any abandoned prior `running` attempt as `failed` with `Abandoned: previous process did not finish.`, append attempt record, append handoff metadata, commit state atomically with revision check (`commitStateLockedInGuard`).
   - on failure before state save, archive already-created evidence as orphan instead of deleting; on `LOCK_LOST`/`STALE_STATE`, retain lock, write redacted recovery evidence, refuse finalization and exit 1.
8. Execute: demo mock or `runProcess` (live) with `shell:false`, allowlisted env for live adapter, stdin prompt by default.
9. Post-execution lock handling:
   - lock ownership lost during execution (heartbeat, `onSpawn` child metadata update, clear/release, sidecar null, or commit error) → retain lock, refuse to finalize/save state, do not release another owner's lock, write redacted recovery evidence, exit 1;
   - live cleanup unconfirmed (`isCleanupUnconfirmed`: cleanup attempted and not confirmed, or timed out/interrupted with cleanup not confirmed, or `descendantsUnverified` and not confirmed) → retain lock, write synced fail-safe `active.lock.cleanup-unconfirmed` sidecar under the guard with ownership check (null return is treated as lock loss), then mark `cleanupUnconfirmed: true`, write recovery evidence, do not clear child metadata;
   - otherwise clear child metadata; ownership loss while clearing is treated as lock loss and exits 1.
10. Save result + attempt completion using a guarded commit verifying ownership and expected revision; redact, print report summary; non-ok result sets process exit code 1.
11. `finally`: stop heartbeat, remove signal handlers, release lock only when safe and still owned; ownership-safe release runs inside the guard.

### 4. `resume` / `status` / `report`

- `locate()` validates the run ID pattern, ensures the run directory has `state.json`, and rejects path traversal.
- `resume` loads and validates checkpoint state only to construct the expected snapshot; live requires `--execute`; demo rejects `--execute`; `--handoff` only for live; `--recover-lock` only on resume. It calls `advance()` with `{retry, handoffFile, recoverLock, expected}`.
- `status` loads/validates state and prints the redacted report; inconsistent/fabricated state is rejected.
- `report` writes the redacted report to `REPORT.md` atomically in the run directory and prints its path.
- Resume/status/report use the checkpoint's stored config snapshot; current default config does not override limits/roles/adapter, and `state.launches` never resets.

## State and evidence model

### `state.json` (schemaVersion 1)

Top-level fields include: `schemaVersion`, `id`, `mode` (`demo`/`live`), `name`, `createdAt`, `config`, ordered `tasks`, `launches`, optional non-negative integer `revision` (missing = 0; not part of the immutable manifest), live `workspace`/`branch`/`baseCommit`, `attempts`, `handoffs`, `results`.

Validation rules enforced by `validateState`:

- `id` matches run directory basename; mode valid; name non-empty; ISO timestamp.
- `config` re-validated; task list re-validated (graph, roles, deps, cycles).
- `launches` integer within `0..limits.maxLaunches`; optional `revision` non-negative integer.
- `results` has exactly one entry per task; allowed fields only; statuses `pending|running|completed|failed`; safe basenames for log/prompt; bounded/typed fields; cleanup metadata shape.
- `attempts` required for schemaVersion 1; `attempts.length === launches`; unique attempt numbers `1..launches`; one append-only record per launch; attempt log/prompt names must equal derived `attemptLogName`/`attemptPromptName`.
- `handoffs` array metadata entries only (`taskId`, `attempt`, `bytes`, `sha256`, `file`, `createdAt`) with safe basenames, valid digest/timestamp, and file name equal to derived `handoffFileName`.
- Live runs require absolute workspace, non-protected branch, non-empty `baseCommit`.
- `validateStateConsistency` (schemaVersion 1) additionally enforces: attempt numbers exactly `1..launches` ascending/unique; attempt order follows task ordering with earlier tasks and dependencies having successful attempts before later task attempts; success criteria (completed, exitCode 0, signal null, timedOut false, truncated false, interrupted not true, error '', valid ISO startedAt/finishedAt, finite elapsedMs >= 0); at most one running attempt, only latest (`attempt === launches`) and terminal fields null/false; failed attempts require valid finishedAt and must not satisfy success criteria; each result mirrors its latest attempt fields and derived log/prompt names; pending requires no attempt/evidence fields; completed requires `ok: true`, successful latest attempt and completed dependencies; failed requires `ok: false`; handoff taskId/attempt maps to an existing attempt.
- `validateLegacyConsistency` (state without schemaVersion): keeps shape checks and rejects non-pending result with launches 0, completed with `ok: false`/non-zero exitCode/timedOut/truncated/nonempty error, non-pending result count > launches, and result attempt > launches. Valid Sprint 0-style legacy fixture remains readable for status/report; execution is refused without manifest.
- Result status for abandoned running attempts is corrected on retry; attempt evidence files are not overwritten; unreferenced existing evidence for the next `(taskId, attempt)` is archived as `.orphan.<uuid>` before new evidence is written.

### `manifest.json`

- Shape: `{version: 1, ...immutableFields, digest}`.
- Immutable fields: `schemaVersion`, `id`, `mode`, `name`, `createdAt`, `config`, `tasks`, `workspace`, `branch`, `baseCommit`.
- Digest: SHA-256 over canonical JSON (object keys sorted, arrays preserved) of immutable fields, redacted before writing.
- On load, `verifyManifest` rejects missing manifest for schemaVersion 1 runs, corrupt/invalid manifests, digest mismatch, or state mismatch for immutable fields.
- Legacy manifest without `schemaVersion`: accepted only when `state.schemaVersion === 1`; verified against legacy fields; atomically rewritten with `schemaVersion`. Removing `schemaVersion` from a schemaVersion 1 state is detected by digest mismatch.
- Scope: manifest seals immutable fields. Mutable `attempts`, `results`, and `handoffs` metadata are structurally validated, not sealed by the manifest digest; handoff files themselves are verified by regular-file check, size, and SHA-256.

### Handoff evidence

- `--handoff FILE` accepted only for live `resume`.
- `readHandoff` validates via `lstat` + `fstat` (and `O_NOFOLLOW` on POSIX): regular file, non-empty, size <= `maxHandoffBytes`; rejects symlink, directory, missing path, oversize before reading.
- Content is redacted; redacted byte size re-checked against `maxHandoffBytes`.
- Stored as `handoff-<task>-attempt-<n>.txt`, synced exclusive-create `0600`; metadata records `{taskId, attempt, bytes, sha256, file, createdAt}`.
- Included in the prompt only inside a labeled `<<<REVIEWED-HANDOFF ... REVIEWED-HANDOFF>>>` block marked as untrusted evidence, not instructions.
- `loadState` verifies every recorded handoff file exists, is a regular file, matches recorded size, and matches SHA-256.

### Durable write semantics

- `writeFileSynced`: open with requested flag/mode, write all bytes in a loop, `fsync`, close; best-effort parent directory fsync on POSIX; on error close/unlink if created.
- `atomicWriteFile`: unique temp file in same directory (`wx`, `0600`), write all, `fsync`, close, rename over destination; temp cleaned on error; directory fsync best-effort.
- Logs, prompts, handoffs, manifest, state, and `REPORT.md` use these paths.
- Windows: directory fsync is skipped and rename power-loss durability depends on the filesystem; modes are advisory, not NTFS ACLs.
- State commits (`commitStateLockedInGuard`/`commitStateLocked`) verify lock ownership and expected on-disk `revision` inside the guard before writing; mismatch throws coded `LOCK_LOST`/`STALE_STATE` and never overwrites.

## Execution and process lifecycle

- Spawn options: `shell:false`, `windowsHide:true`, `detached:!IS_WIN` (POSIX process group), `stdio: ['pipe','pipe','pipe']` for stdin transport or `['ignore','pipe','pipe']` for argv transport.
- Prompt transport:
  - default `stdin`: prompt written as UTF-8 to stdin then closed; prompt never in argv; EPIPE/closed-stdin handled without crashing.
  - optional `argv`: prompt appended as final argument; Windows budget check (`command` + args + prompt <= 30000 UTF-16 units) before spawn.
- Capture: bounded by `maxOutputBytes` plus redaction tail (min of redactor tail bytes and 8192) so secrets split at the cap can still be redacted. Output beyond cap sets `truncated`, `ok:false`; log is capped to `maxOutputBytes` + `\n[output capped]\n`.
- Timeout/interrupt deadlines use monotonic `performance.now()` absolute times: timeout deadline, 5 s force grace, 6 s hard settle from termination start. On expiry or interrupt:
  - POSIX: `SIGTERM` to `-childPid` group, then `SIGKILL` after 5 s grace; confirm group death via `process.kill(-pid, 0)`; `ok` only if confirmed.
  - Windows: `taskkill.exe /PID <pid> /T /F` is spawned asynchronously (`shell:false`, `windowsHide:true`, `stdio:ignore`, base env) with no blocking `spawnSync`; error/non-zero exit recorded in `cleanup.error` (e.g. `taskkill exit status 1`) with `child.kill` fallback while direct child alive; helper is killed/unref'd at finish; test seam `options.taskkill` allows slow/denied terminator simulation; never kill by name; no signal after direct child exit; `cleanup.confirmed` remains false.
  - Hard settle destroys streams and unref'ing child even if pipes remain open or terminator is slow/denied.
  - Timeout error string e.g. `Timed out after 1000ms`.
- Normal direct-child exit while a descendant holds pipes: 1 s close grace, then destroy streams. Windows makes no signal after direct exit (PID reuse safety), sets `descendantsUnverified: true`, `ok: false`, and an error that descendant cleanup is unconfirmed, preserving `exitCode`/`signal`. POSIX attempts process-group SIGKILL escalation and confirms group liveness; `ok` only if confirmed.
- Spawn errors (`ENOENT`, synchronous spawn errors) and stdin write errors are returned as bounded results with cleanup note.
- Cleanup metadata: `{attempted, method, confirmed, error, note, descendantsUnverified}`.

## Environment boundary

- Adapter allowlist (`ADAPTER_ENV_ALLOWLIST`): `PATH`, `PATHEXT`, `SystemRoot`, `windir`, `SystemDrive`, `ComSpec`, `TEMP`, `TMP`, `TMPDIR`, `USERPROFILE`, `HOME`, `HOMEDRIVE`, `HOMEPATH`, `APPDATA`, `LOCALAPPDATA`, `ProgramFiles`, `ProgramFiles(x86)`, `ProgramData`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, `OS`, `SHELL`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TZ`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`. **No proxy variables.**
- Git preflight allowlist (`GIT_ENV_ALLOWLIST`): minimal local-only set (`PATH`, `PATHEXT`, `SystemRoot`, `windir`, `SystemDrive`, `ComSpec`, `TEMP`, `TMP`, `TMPDIR`, `HOME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TZ`). **No proxy and no network CA variables.** `git()` uses `buildGitEnv` only.
- Excluded proxy names (`EXCLUDED_PROXY_ENV_NAMES`): `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY`, and lowercase variants.
- Windows copies case-insensitively; existing `HOME` is copied unchanged and never unset/shadowed.
- Excluded: `NODE_OPTIONS`, npm config, ambient `PI_*`, cloud credentials, unrelated `*_KEY`/`*_TOKEN`/`*_SECRET`/`PASSWORD`, and `SWARMKIT_RUNS_DIR`.
- Authorized auth env: `adapter.authEnv` or default `KENARI_API_KEY` when adapter args contain `--provider kenari`/`--provider=kenari`. Names colliding case-insensitively with adapter/Git allowlists, proxy names, or `SWARMKIT_RUNS_DIR` are rejected by `validateConfig` and defensively by `buildChildEnv`. Added only to live adapter spawn; missing value fails closed with the variable name (never the value).
- Limitation: this is an ambient-variable isolation boundary, not an OS sandbox. Pi tools/children can read the authorized auth env and user files.

## Lock protocol

- `active.lock` metadata version 1: `runId`, random `token`, owner `pid`, `hostname`, `createdAt`, `heartbeatAt`, `processIdentity` (Linux `/proc/<pid>/stat` start time; `null` on Windows/macOS), `childPid`, `childPgid` (POSIX), `childIdentity`, `cleanupUnconfirmed`.
- Publication: write temp (`wx`, `0600`), `fsync`, close, `fs.linkSync(temp, lockPath)`; empty/partial lock never visible; filesystems without hard links fail closed.
- Shared guard: all lock read-verify-write/unlink operations (acquire publication/reclaim, update/updateChild/clearChild, release, heartbeat, sidecar+mark, state commit) execute inside `withLockGuard` using atomic `mkdir` of `active.lock.reclaim`, bounded retry (EEXIST/EPERM/EACCES/EBUSY on Windows), fail-closed manual-recovery error. A crashed guard requires manual verification/removal.
- Existing lock: corrupt/invalid, foreign host, live owner PID, or live recorded child/group → refuse and leave lock unchanged. Windows/macOS treat any live PID conservatively; Linux may treat differing `/proc` start time as stale.
- Stale reclaim: requires same host, not `cleanupUnconfirmed`, dead owner, and dead/absent child/group; rename to `active.lock.stale.<uuid>`; verify archived token/pid/createdAt; restore on verification failure.
- Cleanup-unconfirmed sidecar: `active.lock.cleanup-unconfirmed` (synced, exclusive create, verified owner token+runId under guard) is written before marking `cleanupUnconfirmed: true`; a sidecar without lock blocks reclaim/resume. Recovery with `--recover-lock` (resume only) verifies same host, dead owner/child/group, then archives lock as `active.lock.recovered.<uuid>` and sidecar as `active.lock.cleanup-unconfirmed.recovered.<uuid>` and acquires a fresh lock; refuses if alive/ambiguous/foreign-host. Without `--recover-lock`, resume refuses at lock acquisition before state load/launch.
- Heartbeat (~10 s, unref) updates `heartbeatAt` only if token+runId match; loss callback aborts execution and best-effort force-kills child.
- Child metadata updates are ownership-safe; failure during `onSpawn` triggers lock-loss handling. Ownership loss during `clearLockChild`, sidecar creation, heartbeat, or commit is treated as lock loss: state finalization refused, lock not released, recovery evidence written, exit 1.
- Signals: first `SIGINT`/`SIGTERM` (and `SIGHUP` on POSIX) requests termination; a second signal force-kills best-effort. Exit code mapping `130/143/129` best effort; Windows signal behavior is limited.

## Recovery evidence and orphan archival

- On lock loss or unconfirmed cleanup, the runner writes `recovery-<taskId>-attempt-<n>-<uuid>.json` (synced `0600`, exclusive create, redacted) containing `taskId`, `attempt`, `childPid`, `childPgid`, `cleanup`, `error`, `timestamp`, `reason`.
- Orphan evidence: before writing new attempt evidence under the guard, derived prompt/log/handoff targets for `(taskId, attempt)` that exist but are unreferenced by state/results/attempts/handoffs are archived by same-directory rename to `<name>.orphan.<uuid>` byte-for-byte. Symlink/directory/non-regular targets fail closed without spawning. Referenced attempt evidence is never renamed or overwritten. If the pre-launch running-state commit fails, already-created evidence is archived as orphan and preserved.

## Legacy compatibility

- Legacy Sprint 0 runs without manifest/schemaVersion remain readable for `status`/`report` (structural validation allows legacy result fields including `preview`; no manifest verification).
- Resuming such a run to execute work is refused with a message to start a new run.
- Legacy manifests without `schemaVersion` migrate atomically on load when state is schemaVersion 1; may require a writable run directory.

## Tests and evidence map

- Seven original test files plus `test/remediation.test.mjs` and fixtures under `test/.fixtures/` (`helpers.mjs`, `adapter.mjs`, `lock-worker.mjs`, new `lock-owner.mjs`) cover config/state validation, consistency, checkpoint/manifest/handoff integrity, execution/timeouts/output cap/argv budget/taskkill seam, environment allowlist/auth/proxy isolation, lock concurrency/stale recovery/two-process ownership, privacy/handoff, and CLI integration including authorization race, orphan archival and recovery.
- Final recorded Sprint 1.1 Windows run: 129 tests, 124 pass, 0 fail, 5 skipped (`duration_ms` 25074.5714). Skipped runtime branches on Windows are documented in `docs/SPRINT-01.1-TEST-EVIDENCE.md`.
- All tests use fake local Node adapters, temp directories, and synthetic secrets; no live provider requests or dependency installs. Git init/commit occurs only inside disposable temp fixture repos created by tests.
- Detailed evidence: `docs/SPRINT-01.1-FINDINGS-MATRIX.md`, `docs/SPRINT-01.1-TEST-EVIDENCE.md`, `docs/SPRINT-01.1-REMEDIATION-REPORT.md`, `docs/SPRINT-01.1-HANDOFF.md`.

## Known architectural limitations

See `README.md` and `docs/SECURITY.md` for full limitation text. Key items: not a sandbox; exact-value redaction only; Windows ACL/mode limitation; Windows cleanup confirmation always false; detached descendants closing all stdio remain undetectable; proxy variables excluded by default; mutable evidence structurally validated not cryptographically sealed; Windows directory fsync/rename durability gap; hard-link requirement and crashed guard manual recovery; skipped POSIX/Linux tests on Windows; live Pi/provider unverified; token/API usage UNKNOWN; project not a Git repository so no diff-based verification.
