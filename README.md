# SwarmKit

A dependency-free, local-first coding-agent orchestrator. Pi executes narrowly scoped tasks; a human or Codex reviews the evidence. Designed for Kenari + DeepSeek Flash, but the adapter is configurable.

**Status:** v0.1 starter with Sprint 1 orchestrator hardening and Sprint 1.1 reliability/security remediation. Readiness: **READY FOR CODEX REVIEW** (not release-approved; independent Codex re-verification is still required). Eight roles are definitions, not simultaneous agents. Offline demonstration is deterministic and costs no API tokens. Live execution is sequential: exactly one task per explicit command, with an explicit human review pause between launches.

## Quick start (Windows PowerShell or Linux/macOS)

Install Node.js 20+ and Git. No npm dependencies are required.

```sh
npm run plan
npm run demo
npm test
```

- `npm run plan` validates the config and task graph and prints JSON `{name, tasks, limits}`. It does not create run artifacts. It rejects invalid graphs and task counts above `limits.maxLaunches`.
- `npm run demo` creates a run ID and four mock task outputs under `.swarmkit/runs/<id>/`. The mock does not call Pi or modify another repo.
- `npm test` runs the dependency-free offline test suite with `node --test`.

```sh
npm run swarm -- status --id RUN_ID
npm run swarm -- report --id RUN_ID
```

`report` writes a redacted `REPORT.md` into the run directory and prints its path. `status` prints the redacted report to stdout.

## CLI

```text
SwarmKit v0.1
  plan [--config FILE --spec FILE]
  run --demo [--config FILE --spec FILE]
  run --execute --workspace DIR [--config FILE --spec FILE]
  resume --id RUN_ID [--execute] [--retry] [--handoff FILE] [--recover-lock]
  status --id RUN_ID
  report --id RUN_ID
```

- `run` requires exactly one of `--demo` (offline) or `--execute` (live). Live `run` also requires `--workspace`.
- `resume` on a live run requires `--execute`. A demo run cannot be converted to live. A live run executes one task per `resume --execute`; a demo `run` walks all pending tasks in one command.
- `--handoff FILE` is accepted only on live `resume`. It is rejected on demo runs and on all other commands.
- Duplicate, unknown, or value-less options are forbidden. Paths, prompts, and Unicode/space-containing paths are passed with `shell: false` and are not shell-interpreted.
- `--recover-lock` is accepted only with `resume`. It validates lock and sidecar metadata (version, runId, token, PID/group types, host identity, lock-sidecar identity match, recorded liveness) before modifying files, then archives a confirmed-dead run lock and its `cleanup-unconfirmed` sidecar and acquires a fresh lock. It refuses live, foreign-host, mismatched, or ambiguous metadata while preserving original evidence.
- Resume uses the validated checkpoint snapshot of config/limits/roles, not the current default config file. Editing the default config cannot reset `state.launches` or raise the stored launch cap.

## Configuration

The default config is `swarmkit.config.json` and the default spec is `examples/sprint-01.json`. `--config` and `--spec` select different files for `plan` and new `run` commands.

```json
{
  "adapter": {
    "command": "pi",
    "args": ["--print", "--no-session", "--provider", "kenari", "--model", "deepseek-v4-1-flash-1214"],
    "authEnv": "KENARI_API_KEY",
    "promptTransport": "stdin"
  },
  "limits": {
    "timeoutSeconds": 600,
    "maxLaunches": 8,
    "maxOutputBytes": 262144,
    "maxPromptBytes": 65536,
    "maxHandoffBytes": 8192
  },
  "roles": {
    "architect": "Design small, compatible changes and define acceptance criteria. Do not implement.",
    "backend": "Implement only the requested backend or CLI changes; keep dependencies minimal.",
    "frontend": "Implement the requested user interface or developer experience; avoid scope creep.",
    "data": "Build or validate data pipelines with licensed or synthetic data; protect personal data.",
    "qa": "Inspect behavior, exercise authorized checks, and report reproducible failures honestly.",
    "security": "Review secrets, injection, path traversal and access risks. Do not exfiltrate data.",
    "docs": "Document verified behavior, setup, limitations and examples. Do not invent metrics.",
    "reviewer": "Review the actual diff and evidence, identify blockers, and suggest minimal fixes. Do not merge or push."
  }
}
```

### Fields and validation

- `adapter.command` must be a non-empty string; `adapter.args` must be an array of strings.
- `adapter.env`, `adapter.apiKey`, and any `--api-key`/`--api-key=...` adapter argument are forbidden. Provider auth must come from the environment, never from stored config.
- `adapter.authEnv` is optional and must be a valid environment variable name (`[A-Za-z_][A-Za-z0-9_]*`). If absent and `adapter.args` contains `--provider kenari` or `--provider=kenari`, SwarmKit defaults to `KENARI_API_KEY`, matching `.env.example`. The variable's **value** is never stored in config or Git. Names colliding case-insensitively with the adapter/Git allowlists, proxy variable names, or `SWARMKIT_RUNS_DIR` are rejected.
- `adapter.promptTransport` is optional: `"stdin"` (default) or `"argv"` (legacy fallback).
- `limits.timeoutSeconds`: integer `1..3600`.
- `limits.maxLaunches`: integer `1..64`.
- `limits.maxOutputBytes`: integer `1024..10485760`.
- `limits.maxPromptBytes`: optional integer `1024..1048576`, default `65536` (measured in UTF-8 bytes before launch/state mutation).
- `limits.maxHandoffBytes`: optional integer `64..65536`, default `8192`.
- `roles` must be a non-empty object of role name to non-empty instruction string. Role names use the same identifier pattern as task IDs.
- Optional limit defaults are applied in code and are **not** injected into stored config or `plan` output.

### Config precedence and run state

- Flags `--config` / `--spec` choose the files for `plan` and new `run`; otherwise `ROOT/swarmkit.config.json` and `ROOT/examples/sprint-01.json` are used.
- `plan` and `run` validate config/spec/graph before writing anything.
- `resume` validates and uses the checkpoint's `state.config` snapshot (limits, roles, adapter). The current default config does not override an existing run, and `state.launches` is never reset. Retrying a failed/running task requires explicit `--retry`.
- `plan` and new `run` both enforce `tasks.length <= limits.maxLaunches`.
- The runs directory defaults to `ROOT/.swarmkit/runs`. The optional environment variable `SWARMKIT_RUNS_DIR` overrides it. It is never forwarded to child adapters.

## Kenari / Pi live mode

1. Use your existing Pi installation. Consult its `pi --help` and installed documentation; flags are version-dependent. The installed Sprint 0 package `@earendil-works/pi-coding-agent` reports version `1.12.0` and declares Node `>=22.19.0`, while this project targets Node 20+.
2. Confirm the exact model is in your **Indie** plan and check your provider dashboard. Never activate a PAYG variant by accident. Kenari documents the model ID `deepseek-v4-1-flash-1214` and OpenAI-compatible base URL `https://kenari.id/v1`.
3. Merge the **kenari provider only** from `examples/kenari-provider.example.json` into your existing Pi user config (typically `~/.pi/agent/models.json`). Do not overwrite other providers. The example uses environment interpolation (`"apiKey": "$KENARI_API_KEY"`) and is verified against Pi 1.12.0 documentation/source only; live auth was not tested. Set `KENARI_API_KEY` in your local environment/secret manager; do not paste its value into prompts, commits, config, or chat. SwarmKit does not change global Pi configuration.
4. Check the configured provider/model in Pi's model picker or documented model listing. This is configuration guidance, not proof that a live request works.
5. **Windows adapter:** if Pi is exposed only through an npm `.cmd` shim, the default adapter may fail. Create a local, gitignored JSON copy (for example `swarmkit.local.json`) with an executable command and argv: use `command` pointing at `node` (for example `C:\Program Files\nodejs\node.exe`) and insert your installed Pi JavaScript CLI entry path as the first arg. Find the exact entry using the installed package's `package.json` `bin` field (Sprint 0 recorded `...\@earendil-works\pi-coding-agent\dist\bundle\cli.js`). Do not use `shell=true` or interpolate shell commands. Pass the copy with `--config swarmkit.local.json` for new runs. Keep `swarmkit.local.json` out of Git; `.gitignore` already excludes it.
6. Create a separate clean, non-sensitive Git clone or worktree of a target project and create a dedicated branch, not `main`/`master` (the guard is case-insensitive). The target must be a clean Git repository root and must not be the SwarmKit checkout itself. Inspect the example spec and adjust it for that target. A real tool-enabled agent can make changes; only run against a disposable, reviewed workspace.

```sh
npm run swarm -- run --execute --workspace PATH_TO_TARGET_REPO --spec examples/sprint-01.json
npm run swarm -- status --id RUN_ID
```

Before proceeding, inspect the target's diff, the log, and any changes. The next task must be explicitly requested:

```sh
npm run swarm -- resume --id RUN_ID --execute
npm run swarm -- report --id RUN_ID
```

- On failure, inspect logs and changes before passing `--retry` to resume.
- To supply reviewed context to the next task, pass `--handoff FILE` to live `resume`. The file must be a regular, non-empty file (not a symlink, directory, or missing path) within `maxHandoffBytes`; it is redacted, re-checked for redacted size, stored as an attempt-named copy with recorded size/SHA-256, and only that reviewed text is included in the prompt, labeled untrusted evidence.
- If a crash or unconfirmed cleanup leaves `active.lock`, verify that all agent and descendant processes stopped before archiving or deleting it manually. A lock marked `cleanupUnconfirmed` (or accompanied by `active.lock.cleanup-unconfirmed`) refuses automatic reclaim and resume without an explicit flag. After confirming no process is running, use `resume --id RUN_ID --execute --recover-lock` (with `--retry` if the task needs a retry) or remove the files manually. Recovery archives the lock as `active.lock.recovered.<uuid>` and sidecar as `active.lock.cleanup-unconfirmed.recovered.<uuid>`. Do not blindly retry or delete locks without confirmation.
- The job refuses to resume if the target branch or HEAD changed.

**Live provider execution has not been verified in Sprint 1.** Live Pi stdin execution was not run; Pi stdin behavior was verified from public Pi documentation/source only. All automated tests use fake local Node adapters.

## How it works

- JSON task definitions form a dependency graph; duplicate IDs, cycles, unknown/duplicate dependencies, and out-of-range task counts are forbidden.
- Roles: architect, backend, frontend, data, QA, security, docs, reviewer (configurable).
- Prompts include role, role instruction, goal, scope/privacy constraints, and dependency context. Dependency prompts include only dependency ID, status, and private log filename inside a labeled untrusted metadata block (`<<<DEPENDENCY-METADATA ... DEPENDENCY-METADATA>>>`) with a note that raw output is not forwarded. Only validated enums and derived log names are interpolated; legacy preview fields are ignored.
- Prompt transport defaults to **stdin** (prompt not in argv). Optional `promptTransport: "argv"` appends the prompt as the final argument and enforces a conservative 30000 UTF-16 unit budget on Windows. Prompt size is checked in UTF-8 bytes (`maxPromptBytes`) before any launch or state mutation.
- Child processes receive an explicit adapter allowlist (PATH/system/runtime variables, CA cert variables, HOME unchanged). **Proxy variables are excluded by default** (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY` and lowercase variants). `NODE_OPTIONS`, npm config, ambient `PI_*`, cloud credentials, and unrelated `*_KEY`/`*_TOKEN`/`*_SECRET`/`PASSWORD` variables are excluded. Git preflight uses a separate minimal local-only allowlist with no proxy, network CA, or provider auth variables. An `adapter.authEnv` name that collides case-insensitively with any allowlisted, proxy, or reserved runtime-control variable (including `NODE_OPTIONS` and `SWARMKIT_RUNS_DIR`) is rejected. The authorized provider auth env variable is added only for live adapter spawn and fails closed if missing.
- Run state and prompts/logs are checkpointed locally with synced writes and a SHA-256 manifest over immutable run fields. Schema version 1 state also carries an optional non-negative integer `revision` (missing = 0); every guarded commit verifies lock ownership (token + runId) and expected on-disk revision before atomically writing, and fails closed with `LOCK_LOST`/`STALE_STATE` instead of overwriting on mismatch. State validation cross-checks results, attempts, task/dependency order, handoffs and derived artifact names; fabricated `completed` state without matching successful attempts is rejected by `status`, `report`, and `resume`. Every launch creates an attempt record and attempt-named prompt/log files that are never overwritten; unreferenced existing attempt artifacts are archived byte-for-byte as `<name>.orphan.<uuid>` before new evidence is written. Handoff copies are verified by size and SHA-256 on load. Inspect artifacts and sanitize before sharing.
- Authorization is bound to a snapshot (`id`, `mode`, manifest digest, revision) validated under the lock before any Git preflight, auth resolution, adapter spawn, or state mutation. Swapping the state/manifest between pre-load and advance is rejected as a snapshot mismatch.
- JSON input errors for config, spec, state, and manifest report only a fixed sanitized `(syntax error)` message for the target label; no parser message text, input snippets, or input-derived numeric positions are emitted or persisted.
- `active.lock` uses atomic hard-link publication, metadata (PID, host, timestamps, child PID/process group, optional process identity), a ~10-second heartbeat, ownership-safe release, and serialized stale-lock archival. All lock read-verify-write/unlink operations run inside a shared cross-process guard (`active.lock.reclaim` directory mutex, bounded retry, fail-closed manual-recovery error). Live/corrupt/foreign-host/`cleanupUnconfirmed` locks and locks with a cleanup sidecar are refused; stale locks require a dead owner and dead/absent child/group on the same host. Filesystems without hard links fail closed.
- A launch cap (8 by default), timeout (600 seconds), prompt/handoff limits, and output cap limit runner activity; they are **not** a provider token or billing ceiling. On timeout/interrupt SwarmKit sends POSIX SIGTERM to the spawned process group then SIGKILL after 5 seconds; on Windows it spawns `taskkill.exe /PID <pid> /T /F` asynchronously with `shell:false`, `windowsHide:true`, base env, and fallback `child.kill`, and never kills by process name or signals a direct child after observing it exit. Termination deadlines use monotonic `performance.now()` timers with a hard settle at termination start + 6 seconds even if pipes stay open or the terminator is slow/denied. Cleanup metadata (`attempted`, `method`, `confirmed`, `error`, `note`, `descendantsUnverified`) is recorded; on Windows `cleanup.confirmed` remains false and non-zero/failed `taskkill` results are recorded in `cleanup.error`. If live cleanup is unconfirmed, `active.lock` is retained (child metadata is not cleared), a synced `active.lock.cleanup-unconfirmed` sidecar is written and ownership-checked before marking `cleanupUnconfirmed: true`, and redacted recovery evidence `recovery-<taskId>-attempt-<n>-<uuid>.json` is written. If ownership is lost at any point, the runner refuses to finalize state, does not release another owner's lock, writes recovery evidence, and exits 1.
- Output exceeding `maxOutputBytes` sets `truncated: true`, `ok: false`, task status `failed`, and caps the log at the limit plus `\n[output capped]\n`.
- If the direct child exits normally while a descendant still holds stdout/stderr open, the runner settles after 1 second and destroys streams. On Windows it makes no signal after direct exit (PID reuse safety), sets `descendantsUnverified: true`, sets `ok: false` with an error explaining descendant cleanup is unconfirmed, and preserves `exitCode`/`signal`; on POSIX it attempts process-group SIGKILL escalation and confirms cleanup only when both the original process group is gone and inherited output pipes close. A descendant that left the group while retaining pipes keeps cleanup unconfirmed (`ok: false`, `descendantsUnverified: true`) and retains the lock.
- Redaction replaces exact occurrences of known authorized auth-env values (minimum 4 characters) with `[REDACTED:<ENV_NAME>]` before log writes, prompt writes/spawn, state saves, status/report output, `REPORT.md`, and error messages. A small capture tail reduces secret splitting at the output cap.
- Live mode runs exactly one task per explicit command. Success means the process returned exit code zero within limits, not that the work is correct. Always review the changes.
- The target is a dedicated Git branch/clone, not a security sandbox. Agents have their configured tool access and environment; prompts are guidance, not enforcement. Do not expose credentials or unrelated sensitive files beyond what is necessary.
- No autonomous merge, push, paid fallback, parallel execution, token metering, or external deployment is built in.

### Run artifacts

A run directory typically contains:

- `manifest.json` — immutable-field digest (`schemaVersion`, `id`, `mode`, `name`, `createdAt`, `config`, `tasks`, `workspace`, `branch`, `baseCommit`).
- `state.json` — schemaVersion 1 state: mode, config snapshot, task graph/results, launch counter, `revision`, append-only `attempts` (one per launch), `handoffs` metadata.
- `<task>-attempt-<n>.prompt.txt` and `<task>-attempt-<n>.log` — synced, redacted, exclusive-create evidence.
- `handoff-<task>-attempt-<n>.txt` — redacted reviewed handoff copy (live resume with `--handoff`).
- `active.lock` — present only while an advance holds the run; stale archives are `active.lock.stale.<uuid>`, recovery archives are `active.lock.recovered.<uuid>`. `active.lock.reclaim` is the transient cross-process guard directory. `active.lock.cleanup-unconfirmed` is a fail-safe sidecar written when cleanup is unconfirmed; its recovery archive is `active.lock.cleanup-unconfirmed.recovered.<uuid>`.
- `recovery-<taskId>-attempt-<n>-<uuid>.json` — redacted recovery evidence written on lock ownership loss or unconfirmed cleanup.
- `<name>.orphan.<uuid>` — archived unreferenced attempt evidence preserved byte-for-byte before new evidence is written.
- `REPORT.md` — generated on `report`; written atomically (replaced if regenerated).

Legacy Sprint 0 runs without `manifest.json` remain readable for `status`/`report`, but resuming them to execute work is refused; start a new run. Legacy manifests without `schemaVersion` are verified against legacy fields and migrated atomically when state is schemaVersion 1.

## Offline tests

Run the dependency-free suite with Node built-ins only:

```sh
npm test
# or: node --test
```

Recorded Sprint 1.1 remediation verification on Windows 11 / Node 24.16.0: `node --test` exit 0 with 129 tests, 124 pass, 0 fail, 5 skipped, 0 cancelled, 0 todo (`duration_ms` 25074.5714). Skipped on Windows: fake git shim with `shell:false` (14g), POSIX SIGKILL process-group escalation (10e), POSIX `childPgid` liveness (18d), Linux PID reuse `/proc` (18g), and symlink creation EPERM (15b). None are counted as pass. Offline tests use fake local Node adapters, temporary directories, synthetic secrets, no live provider, and no dependencies. Re-run the suite in your environment rather than relying on recorded numbers.

Also verified in Sprint 1.1 (orchestrator-run after the final patch): `SWARMKIT_RUNS_DIR=<temp> npm run plan` exit 0 with no run artifacts; `SWARMKIT_RUNS_DIR=<temp> npm run demo` exit 0 with run ID `20261227032935-0bd3d427` (mode demo, launches 4, attempts 4, all 4 completed, 10 files in temp only); and `SWARMKIT_RUNS_DIR=<temp> node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json` exit 0. Historical `.swarmkit/runs` directories remain exactly `20261226203847-69d19b41` and `20261226214627-7eed30bd`; no new repo artifacts were added. Earlier Sprint 1.1 development runs recorded 127 tests (122 pass, 0 fail, 5 skip, 23726.9342 ms) before follow-up C3 and guarded sidecar tests brought the total to 129. Detailed evidence is in `docs/SPRINT-01.1-TEST-EVIDENCE.md`.

## Known limitations

- **Not a sandbox:** Pi and its tools/child processes can still read the authorized auth env value, other inherited allowlisted vars, and user files. Restrict tools, use short-lived keys, run under a separate user/container, and monitor provider usage.
- **Redaction is exact-value only:** unknown, encoded, split, or provider-transformed secrets are not guaranteed to be redacted. Redaction is not DLP or a sandbox; provider/tools still see prompts/output, and old logs/artifacts are untouched.
- **Windows ACL limitation (F8):** mode `0600`/`0700` is advisory on Windows, not NTFS ACL enforcement. Privacy depends on inherited ACLs and file location.
- **Windows process cleanup:** descendant termination via `taskkill /T /F` cannot be independently verified; `cleanup.confirmed` remains false and unconfirmed cleanup retains `active.lock`, writes a cleanup sidecar and recovery evidence. Detached descendants that close all stdio remain undetectable.
- **POSIX runtime gaps on Windows:** POSIX SIGKILL process-group escalation, process-group liveness, and Linux PID reuse semantics are code-reviewed but their runtime tests are skipped on Windows.
- **Direct-exit descendant limitation:** a normal direct-child exit with descendants holding pipes is now treated as unconfirmed cleanup on Windows (`ok: false`, lock retained, no kill after direct exit). On POSIX it escalates process-group SIGKILL and requires both group disappearance and pipe close before success; a descendant that left the group while retaining pipes fails conservatively, while descendants that close all stdio remain undetectable.
- **Proxy variables excluded by default:** operators who require a proxy must configure it explicitly/protected; SwarmKit no longer forwards proxy variables to adapters or Git. Auth env names colliding with allowlisted/reserved/proxy names are rejected.
- **Durability (F6 partial):** synced temp/rename writes are used, but Windows directory fsync is skipped and rename power-loss durability is not guaranteed by the filesystem. `loadState`/first legacy manifest migration may need a writable run directory.
- **Integrity scope:** the manifest seals immutable fields only. Mutable results/attempts/handoffs are structurally validated and cross-checked against attempts and derived names, not cryptographically sealed; handoff files are verified by size and SHA-256.
- **Lock operations:** hard links are required (unsupported filesystems fail closed). All lock/state mutations run inside the `active.lock.reclaim` guard; a crashed guard directory blocks operations until manual verification/removal. Cleanup-unconfirmed recovery requires `--recover-lock` after the operator confirms no process is alive; `--recover-lock` validates lock/sidecar metadata and identity match and rejects live/ambiguous/foreign-host/mismatched records before modifying files.
- **Other residuals:** interrupt signal test gap, Windows symlink TOCTOU residual in handoff reads, Windows symlink test creation EPERM (so 15b skipped), and Node 20+ target vs installed Pi `>=22.19.0` requirement.
- **Live execution unverified:** no live provider request or live Pi stdin execution was tested in Sprint 1 or Sprint 1.1. Success exit code does not prove correctness; human/Codex review is required before integration. Token/API usage: UNKNOWN.
- **Project not a Git repository:** no diff-based verification of changes was possible; Sprint 1.1 change list is based on recorded workspace evidence.

See `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/SPRINT-01.1-REMEDIATION-REPORT.md`, `docs/SPRINT-01.1-FINDINGS-MATRIX.md`, `docs/SPRINT-01.1-TEST-EVIDENCE.md`, and `docs/SPRINT-01.1-HANDOFF.md` for remediation details. Sprint 1 evidence remains in `docs/SPRINT-01-REPORT.md`; Sprint 0 evidence in `docs/SPRINT-00-REPORT.md`; independent Codex review reports in `docs/reviews/` were not modified.

## Starter prompts and next steps

- `prompts/PI-SPRINT-01.md` — continue development using Pi.
- `prompts/CODEX-REVIEW.md` — review changes using Codex.
- `docs/ROADMAP.md` — phased build and benchmark plan.
- `docs/HANDOFF.md` — verification checklist, residual risks, and handoff notes for the next human/agent.
- `docs/SPRINT-01.1-HANDOFF.md` — Sprint 1.1 remediation handoff and Codex re-verification checklist.
- `docs/SPRINT-01.1-FINDINGS-MATRIX.md` — mapping of C1–C5, S1–S3, authorization race, recovery and fixture hygiene to files, tests, evidence and limitations.

Public documentation references:
- https://kenari.id/data/deepseek
- https://github.com/earendil-works/pi (Pi upstream repository; check current installed version)

This is an engineering portfolio foundation, not a revenue guarantee.
