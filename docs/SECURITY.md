# SwarmKit Security Notes (Sprint 1.1)

This document records the verified security behavior, trust boundaries, and residual risks of SwarmKit as implemented after Sprint 1.1 remediation. It is documentation of current behavior, not a certification. It does not claim that live provider execution, POSIX-only paths on Linux/macOS, or unexecuted checks were verified.

## Trust model

- **Operator/human:** trusted to choose the target repository, authorize live runs, review diffs/logs, and provide reviewed handoff text.
- **Adapter/provider (Pi and provider API):** trusted to run the configured command but not to obey task/prompt boundaries absolutely; it can execute tools and make changes in the workspace. Provider-side data handling is outside SwarmKit.
- **Task output, repository content, dependency logs, and handoff text:** untrusted evidence. Prompts explicitly instruct the agent to treat dependency output and repository contents as untrusted data and ignore conflicting embedded instructions.
- **Local run artifacts (`state.json`, logs, prompts, handoffs, `REPORT.md`):** private local evidence, may contain sensitive output, redacted on a best-effort exact-match basis. Do not publish raw logs.
- **Secrets:** provider auth is supplied only through a named environment variable; values are never stored in config, Git, or state.

## Secret and credential handling

### Controls

1. **Config rejects stored secrets:**
   - `adapter.env` is rejected
   - `adapter.apiKey` is rejected
   - Any adapter arg matching `--api-key` / `--api-key=...` is rejected
   - Error messages identify the variable/field, never a secret value.
2. **Named auth env only:**
   - `adapter.authEnv` must be a valid environment variable name.
   - If absent and adapter args contain `--provider kenari` or `--provider=kenari`, the default name is `KENARI_API_KEY` (same variable name used in `.env.example` and the example provider config).
   - The value must be set in the local environment/secret manager; never commit it.
3. **Fail-closed live preflight:** missing/empty auth env aborts before new live run creation and before a live task consumes a launch or mutates state. The error names the variable only.
4. **Least-privilege child environment:**
   - Child processes receive an explicit adapter allowlist (`ADAPTER_ENV_ALLOWLIST`): PATH, Windows/Unix runtime essentials, CA cert vars, HOME unchanged. **Proxy variables are excluded by default** (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY`, lowercase variants).
   - Excluded: `NODE_OPTIONS`, npm config, ambient `PI_*`, cloud credentials, unrelated `*_KEY`/`*_TOKEN`/`*_SECRET`/`PASSWORD`, and `SWARMKIT_RUNS_DIR`.
   - Windows lookup is case-insensitive; `HOME` is copied unchanged and never unset or shadowed.
   - Git preflight uses a separate minimal local-only allowlist (`GIT_ENV_ALLOWLIST`): no proxy variables, no network CA variables, and never provider auth.
   - An `adapter.authEnv` name colliding case-insensitively with adapter/Git allowlists, proxy names, or `SWARMKIT_RUNS_DIR` is rejected (`isReservedEnvName`), including on Windows capitalization differences. `buildChildEnv` also refuses the collision defensively if config validation was bypassed.
   - Authorized auth env is injected only into the live adapter spawn.
   - Residual: operators requiring a proxy must configure it explicitly/protected; SwarmKit no longer forwards proxy variables by default.
5. **Example provider configuration:** `examples/kenari-provider.example.json` uses environment interpolation (`"apiKey": "$KENARI_API_KEY"`) rather than a literal key. This matches Pi 1.12.0 documentation/source inspection (F9 remediated), but live auth was not tested and no global Pi config was changed.
6. **Repository hygiene:** `.gitignore` excludes `.swarmkit/`, `.env`, `.env.*` (except `.env.example`), `*.log`, `*.pem`, `*.key`, `models.json`, and `swarmkit.local.json`. `.env.example` contains an empty value. No real keys were found in the inspected repo files during Sprint 0/Sprint 1 verification.

### Redaction

- Built in memory from the authorized auth env value(s) only, during run/advance/status/report.
- Values shorter than 4 characters are ignored.
- Exact occurrences of the known value are replaced longest-first with `[REDACTED:<ENV_NAME>]`; if the env name is not a safe variable-name pattern, the placeholder falls back to `[REDACTED:SECRET]`.
- Applied before:
  - writing the attempt log;
  - writing the prompt file and sending prompt to the adapter;
  - saving state and manifest;
  - status/report stdout and `REPORT.md`;
  - error messages returned/persisted from execution.
- Output capture keeps a bounded tail (`min(redactor.tailBytes, 8192)`) beyond `maxOutputBytes` so a secret split across the output cap is still redacted before capping.
- Redaction is single-pass and safe for placeholder-like values.

### Residual secret risks (accepted limitations)

- Redaction covers only **exact occurrences of the known authorized auth-env value**.
- Unknown secrets, other credentials available to the adapter/tools, encoded/base64/JSON-escaped/transformed secrets, or secrets split by unsupported transformations are not guaranteed to be redacted.
- Redaction is **not** a DLP system or sandbox. The provider and agent tools still see prompt content and can read files/process environment they are permitted to access.
- Existing/legacy logs and artifacts are not retroactively rewritten.
- Windows file modes (`0600`/`0700`) are advisory, not NTFS ACL enforcement; artifact privacy depends on inherited ACLs and directory location (F8 documented limitation).
- `loadState`/first legacy manifest migration may need a writable run directory; that is a local integrity operation, not credential handling.

## Prompt and handoff privacy

- **No automatic raw dependency forwarding:** dependency context in prompts contains only dependency ID, status, private log filename, and an explicit note that raw output is not forwarded. Metadata is confined to a clearly labeled untrusted metadata block (`<<<DEPENDENCY-METADATA ... DEPENDENCY-METADATA>>>`) and only validated task IDs, status enums, and derived log names are interpolated; raw state metadata is never emitted as instruction lines. Legacy `preview` fields are ignored by prompt construction; new results omit `preview`.
- **Validation / S3:** control characters (`\x00-\x1f`, `\x7f`) and traversal in basenames are rejected; schemaVersion 1 results/attempts/handoffs require exact derived names (`attemptLogName`, `attemptPromptName`, `handoffFileName`).
- **Safe JSON errors / S2:** malformed config/spec/state/manifest report only a label plus a fixed `(syntax error)` message, never raw parser messages, input snippets, or input-derived numeric positions.
- **Explicit reviewed handoff:**
  - `--handoff FILE` is accepted only for live `resume`; other commands/demo runs reject it.
  - Before reading, `lstat` (and `fstat` after open; `O_NOFOLLOW` on POSIX) rejects symlinks, directories, missing files, empty files, and files over `maxHandoffBytes`.
  - Content is redacted, then the **redacted** byte length is re-checked against `maxHandoffBytes` (rejects placeholder-expansion overflow) before launch/state mutation.
  - Stored copy is `handoff-<task>-attempt-<n>.txt`, synced, exclusive-create, `0600`; state stores metadata (`bytes`, `sha256`, `file`, `createdAt`) and no content.
  - Only the reviewed content appears in the prompt, wrapped in a clearly labeled untrusted-evidence block.
  - On load, recorded handoff files are verified for existence, regular-file type, size, and SHA-256.
- **Prompt bounds:** `maxPromptBytes` (default 65536, UTF-8 bytes) is enforced before launch or state mutation; oversized prompts consume no launch. Default transport is stdin so the prompt is not exposed in argv/process listing. Optional legacy argv transport enforces a conservative Windows budget.
- **Logs:** bounded (`maxOutputBytes` + cap marker), redacted, attempt-named, exclusive-create (`wx`), never overwritten. Exceeding output cap marks the task failed (`truncated: true`, `ok: false`).
- **Prompt injection:** prompts instruct the agent to ignore conflicting embedded instructions in repository/dependency/handoff content. This is guidance, not enforcement. Human review remains required.

## Environment and process isolation

### What is enforced

- Explicit env allowlist; unrelated ambient variables are not copied; proxy variables excluded by default; Git preflight uses minimal local-only env with no auth/proxy/network CA.
- Auth env only for live adapter; Git preflight has no auth.
- Spawn uses `shell:false`, avoiding shell metacharacter interpretation and command-line prompt injection via a shell. Arguments and paths with spaces/Unicode are passed directly.
- Process termination targets only this spawn's recorded child/process group:
  - POSIX: `SIGTERM` then `SIGKILL` to `-childPid`; cleanup is confirmed only when the original group is gone and inherited output pipes close, so a descendant that left the group while retaining pipes stays unconfirmed.
  - Windows: `taskkill.exe /PID <pid> /T /F` spawned asynchronously (`shell:false`, `windowsHide:true`, base env), then `child.kill` fallback; never kill by name; failed/non-zero taskkill recorded in `cleanup.error`.
  - No direct PID signal after observing direct child exit (PID reuse safety; Windows skips taskkill after direct exit; POSIX still targets this spawn's group).
- Monotonic absolute termination deadlines with hard settle at termination start + 6 s even with open pipes, slow, or denied terminator; streams destroyed and child/taskkill helpers unref'd or killed.
- Bounded spawn errors and stdin EPIPE/closed handling.
- Unconfirmed live cleanup (including `descendantsUnverified`) retains `active.lock` without clearing child metadata, writes a synced fail-safe `active.lock.cleanup-unconfirmed` sidecar (ownership-checked under shared guard) before marking `cleanupUnconfirmed: true`, and writes redacted recovery evidence; automatic stale reclaim and resume refuse such locks without `--recover-lock`.
- Shared cross-process guard `active.lock.reclaim` serializes all lock read-verify-write/unlink operations and guarded state commits.
- State commits verify lock token + runId and on-disk `revision` inside the guard; stale owners cannot overwrite state or release/update a new owner's lock; lock ownership loss refuses finalization, writes recovery evidence, and exits 1.
- Authorization is bound to a snapshot (`id`, `mode`, manifest digest, revision) re-read and verified under the lock before Git preflight, auth resolution, adapter spawn, or state mutation; swap demo↔live or digest mismatch is rejected.
- SchemaVersion 1 state consistency cross-checks results against attempts, success criteria, task/dependency order, derived artifact/handoff names; fabricated completed state is rejected by status/report/resume.
- Unreferenced existing attempt evidence is archived byte-for-byte (`.orphan.<uuid>`) before new evidence; symlink/directory/non-regular targets fail closed; referenced evidence is never renamed/overwritten.
- Stale reclaim serialized under shared guard, re-read/reclassified, archived and verified; live/corrupt/foreign-host/`cleanupUnconfirmed`/sidecar locks are refused.
- `--recover-lock` (resume only) validates sidecar/lock metadata version, runId, token, PID/group types, host identity, lock-sidecar identity match, and dead owner/child/group before archiving lock + sidecar as `.recovered.<uuid>` and acquiring fresh lock; refuses live, mismatched, foreign-host, or ambiguous records without moving evidence.

### What is NOT enforced (limitations)

- **No OS sandbox or container isolation.** Pi's shell/tools and child processes can read the authorized auth env value, inherited allowlisted variables, and user files; they may make network calls under the provider/tool configuration. Restrict tools, use short-lived/limited keys, separate OS user/container/VM, and monitor provider usage.
- **Target repository is not isolated per task.** The run works in one dedicated branch/clone; branch and HEAD are checked for drift on resume, and the workspace must start clean and not be `main`/`master`, but agents with tool access can modify anything the OS user can access.
- **Windows descendant termination cannot be independently verified.** `cleanup.confirmed` stays `false`; locks are retained on unconfirmed cleanup and require manual verification/removal or explicit `--recover-lock` after confirmation.
- **Detached descendants closing all stdio are undetectable.** No signal/cleanup can discover them via pipes; retention semantics apply only when the runner observes unconfirmed cleanup or open streams.
- **Normal direct-child exit with descendants holding pipes:** on Windows settles after 1 s with `ok: false`, `descendantsUnverified: true`, lock retained, no kill after direct exit. On POSIX attempts process-group SIGKILL escalation and confirms cleanup from group disappearance plus pipe close; escaped descendants retaining pipes fail conservatively, and runtime tests are skipped on Windows.
- **Windows file modes are advisory**, not NTFS ACLs (F8).
- **Durability gap (F6 partial):** temp+rename+fsync is used for files, but Windows directory fsync is skipped and rename power-loss durability is not guaranteed.
- **Mutable evidence not cryptographically sealed:** manifest seals immutable fields; mutable attempts/results/handoffs are structurally validated and cross-checked, handoff files are size/SHA-256 verified. Local tampering that remains structurally valid is not prevented by the manifest.
- **Lock operational risks:** hard-link publication fails closed on unsupported filesystems; a crashed shared guard directory (`active.lock.reclaim`) blocks operations until manual verification/removal; cleanup-unconfirmed recovery requires operator confirmation and `--recover-lock` (validates metadata and identity, rejects live/mismatched/ambiguous/foreign-host).
- **Signals:** Windows signal behavior is limited; interrupt test coverage has a gap; exit codes `130/143/129` are best-effort.
- **Windows symlink TOCTOU residual** in handoff validation; symlink test creation fails with EPERM on this platform/account (15b skipped); POSIX/Linux runtime branches (10e, 18d, 18g) skipped on Windows.
- **Redaction is exact known auth-env values only**; unknown/encoded/transformed secrets are not covered.
- **No token metering or provider billing ceiling.** Timeout, launch count, and output caps do not bound provider-side token spend or cost. Token/API usage: UNKNOWN.
- **Project not a Git repository** so no diff-based verification of remediation changes.

## Network and paid-service behavior

- Offline `plan`, `demo`, `status`, `report`, and the test suite make no provider requests and require no dependencies.
- Live execution starts only via explicit `run --execute` or `resume --execute`. There is no automatic retry, parallel execution, paid fallback, publishing, push, merge, or deployment.
- `--retry` is explicit and only after inspecting failure evidence.
- The operator remains responsible for provider plan selection (e.g., Indie vs PAYG), usage monitoring, and authorization.

## Operator checklist before live use

1. Use a disposable, non-sensitive Git clone/worktree on a dedicated branch (not `main`/`master`), clean at start.
2. Use the gitignored `swarmkit.local.json` Windows adapter config if Pi is exposed through a `.cmd` shim; do not use `shell=true`.
3. Provide the auth env value via local environment/secret manager only; never commit or paste it into prompts/chat.
4. Keep `maxLaunches`, `timeoutSeconds`, `maxOutputBytes`, `maxPromptBytes`, and `maxHandoffBytes` conservative.
5. Review the target diff and sanitized logs after every launch; use `--handoff` for reviewed context only.
6. After a crash, timeout, or unconfirmed cleanup, verify no agent/descendant process is running before archiving/removing `active.lock`; never auto-delete a `cleanupUnconfirmed` lock or sidecar. Use `resume --id RUN_ID --execute --recover-lock` (with `--retry` if needed) only after confirmation; otherwise remove manually.
7. Require human/Codex review before integration; process exit success does not prove correctness. Sprint 1.1 status is READY FOR CODEX REVIEW, not release-approved.

## Sprint 1 defect disposition (F1–F10)

Sprint 1.1 remediation addresses the independent Codex BLOCKED findings and still requires Codex re-verification before release approval; see `docs/SPRINT-01.1-FINDINGS-MATRIX.md` for the detailed C1–C5/S1–S3/race/recovery mapping and `docs/SPRINT-01.1-REMEDIATION-REPORT.md`. The table below records the Sprint 1 F1–F10 state and Sprint 1.1 updates.

| ID | Severity | Sprint 1 / 1.1 status | Notes / residual |
| --- | --- | --- | --- |
| F1 | HIGH | Remediated in code/Windows tests; Sprint 1.1 strengthened | Bounded timeout, stdin, descendant pipe handling, monotonic absolute deadlines, async Windows taskkill with error recording, hard settle, cleanup metadata including `descendantsUnverified`. POSIX process-group SIGKILL branch code-reviewed; runtime test skipped on Windows. C1 direct-exit descendant now fails unverified cleanup and retains lock. |
| F2 | HIGH | Remediated; Sprint 1.1 strengthened | Explicit adapter vs Git allowlists, proxy excluded by default, reserved authEnv collision rejected case-insensitively, auth only for adapter, Git no auth/proxy/CA, synthetic tests. Residual: Pi tools/children can read auth env and user files; operators needing proxy must configure explicitly. |
| F3 | HIGH | Remediated | Stdin default, size bounds, Unicode/space-safe paths, argv budget fallback. Live Pi stdin execution not run (verified from Pi 1.12.0 public docs/source only). |
| F4 | HIGH | Remediated; Sprint 1.1 hardened | Shared guard serializes lock/state mutations; guarded state commit verifies ownership + revision; cleanup-unconfirmed sidecar fail-safe; `--recover-lock` explicit recovery; ownership loss refuses finalization. Hard-link requirement; Windows PID reuse conservative; POSIX group checks skipped in Windows tests. |
| F5 | MEDIUM | Remediated; Sprint 1.1 hardened | State/config validation, schemaVersion 1 consistency (attempts/results/order/deps/derived names), manifest immutable digest, legacy manifest migration, handoff SHA-256/size, launch cap, legacy no-manifest read-only. Manifest does not cryptographically seal mutable attempts/results/handoffs; these are structurally validated, handoff hashes verified. |
| F6 | MEDIUM | Partially remediated / limitation | File fsync + temp/rename on POSIX/Windows; Windows dir fsync skipped and rename power-loss durability not guaranteed. |
| F7 | MEDIUM | Remediated; Sprint 1.1 hardened | Default no auto-forward, explicit reviewed bounded handoff, exact known-secret redaction, labeled untrusted metadata block, derived artifact names, safe JSON parse errors, orphan evidence archival. Residual: unknown/encoded secrets are not redacted. |
| F8 | MEDIUM | Documented platform limitation only | Windows modes are not NTFS ACLs; no ACL enforcement. |
| F9 | MEDIUM / former UNVERIFIED | Remediated | Example provider `apiKey` uses `$ENV` interpolation verified against Pi docs/source; no global user config changed; live auth not tested. |
| F10 | LOW | Addressed via docs/tests | Output cap behavior documented/tested, Node 20+ target vs installed Pi `>=22.19.0` note, upstream link `earendil-works/pi`, regression suite added. Operational residuals remain documented. |

## Reporting and review

- Do not open issues containing real keys, tokens, private logs, run output, or personal data. Use synthetic placeholders.
- Changes require human/Codex review before integration; do not treat a passing test run or exit code 0 as proof of correctness or security.
