# Sprint 1.1 Handoff

This handoff summarizes the state of SwarmKit after Sprint 1.1 reliability and security remediation and its documentation phase. It is evidence-based and does not claim live provider execution, release approval, or checks that were not run.

## Current state

- Sprint 1.1 remediation is implemented in `src/cli.mjs`, `src/config.mjs`, `src/execution.mjs`, `src/environment.mjs`, `src/checkpoint.mjs`, `src/lock.mjs`, plus new `src/env-allowlist.mjs` and `src/guard.mjs` (`src/privacy.mjs` unchanged from Sprint 1).
- Dependency-free offline test suite exists under `test/` (8 test files: 7 original + `test/remediation.test.mjs`, and 4 fixtures under `test/.fixtures/`: `helpers.mjs`, `adapter.mjs`, `lock-worker.mjs`, new `lock-owner.mjs`).
- Documentation updated/added in this phase: `README.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/HANDOFF.md`, and new Sprint 1.1 reports `docs/SPRINT-01.1-REMEDIATION-REPORT.md`, `docs/SPRINT-01.1-FINDINGS-MATRIX.md`, `docs/SPRINT-01.1-TEST-EVIDENCE.md`, `docs/SPRINT-01.1-HANDOFF.md`.
- Preserved untouched: `docs/SPRINT-00-REPORT.md`, `docs/SPRINT-01-REPORT.md`, `docs/ROADMAP.md`, `docs/reviews/*`, `src/**`, `test/**`, `package.json`, configs, examples, prompts, `.env.example`, `.gitignore`, and `.swarmkit/runs` historical artifacts.
- No live provider requests, no dependency installs, no project Git init/commit/push/publish, and no global Pi config changes occurred in the documentation phase. Test fixtures may init/commit only inside disposable temporary repositories created by tests.
- No QA/Reviewer/Security sub-agents were used during Sprint 1.1 remediation; independent verification belongs to Codex.

## Readiness

**Status: READY FOR CODEX REVIEW.** This is not release approval. Sprint 2 must not start until Codex independently re-verifies the remediation and the human authorizes the next step.

## What was verified (recorded Sprint 1.1 evidence)

| Check | Result |
| --- | --- |
| `node --test` (orchestrator run after final small patch) | Exit 0; 129 tests, 124 pass, 0 fail, 5 skipped, 0 cancelled, 0 todo; `duration_ms` 25074.5714. |
| `SWARMKIT_RUNS_DIR=<temp> npm run plan` | Exit 0; no run artifacts written. |
| `SWARMKIT_RUNS_DIR=<temp> npm run demo` | Exit 0; Run ID `20261227032935-0bd3d427`; mode demo, launches 4, attempts 4, revision 9, all 4 tasks completed; 10 files in temp only. |
| `SWARMKIT_RUNS_DIR=<temp> node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json` | Exit 0. |
| Historical `.swarmkit/runs` entries | Remain exactly `20261226203847-69d19b41` and `20261226214627-7eed30bd`; no new repo run artifacts. |
| Earlier Sprint 1.1 development runs | Initial Backend implementation 127 tests (122 pass, 0 fail, 5 skip, 23726.9342 ms); after follow-up C3 and guarded sidecar tests, 129 tests (124 pass, 0 fail, 5 skip). Backend follow-up hit `veil_egress_blocked` twice before finishing CLI null-sidecar handling/tests; the orchestrator applied those two small patches directly and reran checks. Recorded as orchestration evidence. |

Skipped tests on Windows (code-reviewed, not runtime-verified in this environment; none counted as pass):

- 14g fake git shim with `shell:false` on Windows.
- 10e POSIX `SIGKILL` process-group escalation.
- 18d POSIX `childPgid` liveness.
- 18g Linux PID reuse `/proc`.
- 15b symlink creation `EPERM` on this platform/account.

Detailed evidence mapping is in `docs/SPRINT-01.1-FINDINGS-MATRIX.md` and `docs/SPRINT-01.1-TEST-EVIDENCE.md`.

## What was NOT verified

- **Codex independent review / release approval:** required; not performed by this phase.
- **Live provider execution:** no real Pi/provider request was made, no paid API usage was measured, no token counts or billing figures are available (status UNKNOWN).
- **Live Pi stdin execution:** verified from Pi 1.12.0 public documentation/source only; not run live.
- **POSIX/Linux runtime branches:** process-group escalation, `childPgid` liveness, and PID reuse tests were skipped on Windows; code reviewed only.
- **Windows ACL enforcement:** modes are advisory; no NTFS ACL verification.
- **Power-loss durability on Windows:** directory fsync skipped; rename durability not guaranteed by filesystem.
- **Symlink rejection runtime:** test 15b skipped due to EPERM on this platform/account.
- **All external/provider plans:** Indie vs PAYG plan configuration for Kenari was not verified live.
- **Diff-based verification:** the project is not a Git repository, so the Sprint 1.1 change list comes from recorded workspace evidence, not `git diff`.

## Key behavior to preserve (Sprint 1.1 additions in bold)

- One live task per explicit `resume --id RUN_ID --execute`; demo cannot convert to live; `--handoff` only for live resume; **`--recover-lock` only on resume**.
- Config precedence: `--config`/`--spec` choose files for `plan`/new `run`; defaults `ROOT/swarmkit.config.json` and `ROOT/examples/sprint-01.json`; `resume` uses validated checkpoint `state.config` snapshot, not current defaults; `state.launches` never resets; retry is explicit; task count must be <= `maxLaunches`.
- Optional limits defaults (`maxPromptBytes` 65536, `maxHandoffBytes` 8192) are applied in code but not injected into stored config/plan output.
- `adapter.authEnv` valid env var name; absent + `--provider kenari` derives `KENARI_API_KEY`; values never stored. `adapter.env`, `adapter.apiKey`, and `--api-key` args are forbidden. **Auth env names colliding case-insensitively with adapter/Git allowlists, proxy names, or `SWARMKIT_RUNS_DIR` are rejected.**
- `SWARMKIT_RUNS_DIR` overrides runs dir and is never forwarded to child adapters.
- **Child env:** adapter allowlist has runtime essentials + CA cert vars, **no proxy variables**; Git preflight uses a separate minimal local-only allowlist with no proxy/network CA/auth; auth env only for live adapter; missing auth fails closed.
- Prompt transport defaults to stdin; optional argv with Windows 30000 UTF-16 conservative budget; `maxPromptBytes` measured in UTF-8 before launch/state mutation.
- **Prompt dependency metadata** is confined to a labeled untrusted block and only validated enums/derived log names; control chars/traversal in basenames are rejected; schemaVersion 1 requires exact derived prompt/log/handoff names.
- **JSON parse errors** for config/spec/state/manifest report only label + safe position/line-column, never input snippets.
- **Authorization snapshot:** `resume` pre-loads only to build `{id, mode, manifestDigest, revision}`; `advance` re-reads and verifies under the lock before Git preflight, auth resolution, adapter spawn, or state mutation. Demo/new-run loops pass the expected snapshot per iteration.
- **State consistency (C3):** schemaVersion 1 results must mirror latest attempts and derived names; attempts ordered `1..launches` following task/dependency order; success criteria enforced; pending has no evidence fields; completed needs `ok:true` + successful latest attempt + completed deps; handoffs map to existing attempts. Legacy runs keep shape + legacy consistency checks; valid Sprint 0-style legacy fixture remains readable, execution refused without manifest.
- **Shared lock guard (C2):** all lock read-verify-write/unlink operations and guarded state commits run under `active.lock.reclaim` (atomic mkdir, bounded retry, fail-closed error). SchemaVersion 1 state has optional non-negative integer `revision` (missing = 0, not in immutable manifest); guarded commits verify lock token+runId and expected on-disk revision, else throw `LOCK_LOST`/`STALE_STATE` without writing.
- **Ownership loss:** refuses to finalize state, does not save/release another owner's lock, writes redacted recovery evidence `recovery-<taskId>-attempt-<n>-<uuid>.json`, exits 1.
- **Orphan evidence (C4):** unreferenced derived prompt/log/handoff targets for the next `(taskId, attempt)` are archived byte-for-byte as `<name>.orphan.<uuid>` before writing exclusive new evidence; symlink/directory/non-regular targets fail closed without spawn; referenced evidence is never renamed/overwritten. Failed pre-launch commit preserves created evidence as orphan.
- **Cleanup/termination (C1/C5):** timeout/interrupt cleanup metadata includes `descendantsUnverified`; Windows direct child exit with pipes held sets `ok:false`, `descendantsUnverified:true`, preserves exitCode/signal, no signal after direct exit; POSIX attempts group SIGKILL and confirms liveness before ok. Windows taskkill is async with hard monotonic deadlines (timeout, 5 s grace, 6 s settle), records error/nonzero status in `cleanup.error`, fallback `child.kill`, helper killed/unref'd. Windows `cleanup.confirmed` stays false.
- **Unconfirmed live cleanup failure:** retain `active.lock`, do not clear child metadata/release; write synced ownership-checked `active.lock.cleanup-unconfirmed` sidecar BEFORE marking `cleanupUnconfirmed:true` under shared guard; sidecar null is treated as lock loss; write redacted recovery evidence. Resume without flag refuses at `acquireLock` before state load/launch. `--recover-lock` verifies same host and dead owner/child/group, archives lock+sidecar as `.recovered.<uuid>`, acquires fresh lock, refuses if alive/ambiguous.
- Output cap: `truncated=true`, `ok=false`, task failed, log capped + `[output capped]`.
- Manifest: SHA-256 over canonical JSON of immutable fields only; mutable attempts/results/handoffs structurally validated and cross-checked; handoff files verified by size/SHA-256; legacy manifests migrate atomically; legacy no-manifest runs are read-only for status/report and refuse execution.
- Lock: atomic hard-link publication (fails closed without hard links), ~10 s heartbeat, ownership-safe release, serialized stale reclaim via shared guard, foreign/live/corrupt/`cleanupUnconfirmed`/sidecar refused; Linux `/proc` identity allows PID reuse detection; Windows/macOS live PID conservative.
- Redaction: exact authorized auth-env values >= 4 chars replaced with `[REDACTED:<ENV_NAME>]` (fallback `[REDACTED:SECRET]`) before log/prompt/state/report/error persistence; output capture retains bounded tail.
- Handoff: regular non-empty file, no symlink/dir/missing/oversize, redacted, redacted size rechecked, synced `0600` copy, metadata only in state, prompt labels it untrusted.

## Remaining risks and limitations

- **Not a sandbox:** Pi tools/children can read the authorized auth env and user files. Use disposable clone/worktree, dedicated branch, short-lived keys, restricted tools, separate user/container, and monitor provider usage.
- **Redaction is exact-value only:** unknown/encoded/transformed secrets are not guaranteed; not DLP. Old logs/artifacts untouched.
- **Detached descendants closing all stdio are undetectable:** pipe-based detection cannot find them.
- **Windows:** file modes not ACL; descendant cleanup unconfirmed (`cleanup.confirmed` false); directory fsync skipped; symlink TOCTOU residual; symlink test creation EPERM; signal behavior limited.
- **POSIX/Linux runtime tests skipped on Windows** (10e, 18d, 18g); code reviewed only.
- **Direct-child normal exit with holding descendant:** Windows now fails unverified cleanup and retains lock; POSIX escalation code-reviewed/skipped runtime.
- **Proxy forwarding removed by default:** operators who need a proxy must configure it explicitly/protected.
- **Mutable evidence:** not cryptographically sealed; local structural-valid tampering is not blocked by manifest.
- **Lock operational edge cases:** hard links required (fail closed); crashed shared guard (`active.lock.reclaim`) needs manual verification/removal; cleanup-unconfirmed recovery requires operator confirmation and `--recover-lock`; guard/state commit protects against concurrent stale writers but filesystem-level compromise remains out of scope.
- **Other:** interrupt test gap; Node 20+ target vs installed Pi `>=22.19.0`; `active.lock` manual recovery requires operator verification that no agent/descendant process is running; project not a Git repo so no diff verification; token/API usage UNKNOWN; live Pi/provider unverified.

See `docs/SECURITY.md`, `docs/SPRINT-01.1-REMEDIATION-REPORT.md`, `docs/SPRINT-01.1-FINDINGS-MATRIX.md`, `docs/SPRINT-01.1-TEST-EVIDENCE.md`, and `docs/SPRINT-01.1-HANDOFF.md` (this file). Sprint 1 evidence remains in `docs/SPRINT-01-REPORT.md`; independent Codex review reports remain in `docs/reviews/`.

## Recommended next steps (do not start automatically)

1. Codex independent review of Sprint 1.1 remediation against `docs/reviews/` findings and `docs/SPRINT-01.1-FINDINGS-MATRIX.md`.
2. Verify POSIX/CI test paths (10e, 18d, 18g) and (only with explicit authorization) live Pi execution.
3. Windows ACL hardening guidance.
4. Structured Pi JSON/RPC telemetry, genuine provider usage, and token caps when supported.
5. Git worktree/isolation per task and a real sandbox.
6. Bounded parallelism benchmark (start with 2) before increasing concurrency.
7. Stronger mutable evidence integrity.
8. Operational guidance for hard-link requirement, shared guard recovery, and cleanup-unconfirmed recovery.

Require Codex review before integration. Do not merge/push/publish or start Sprint 2 without explicit authorization.

## Offline verification checklist for the next reviewer

```sh
node --test
SWARMKIT_RUNS_DIR=/tmp/swarmkit-runs npm run plan
# Use a temp SWARMKIT_RUNS_DIR to avoid adding run artifacts to the repo:
SWARMKIT_RUNS_DIR=/tmp/swarmkit-runs npm run demo
node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json
```

On Windows PowerShell, set the temp runs override with `$env:SWARMKIT_RUNS_DIR = Join-Path $env:TEMP 'swarmkit-runs'` before running `plan`/`demo`. Confirm no new `.swarmkit/runs` artifacts and no changes to Sprint 0/1 reports, roadmap, or review reports. Do not run live mode without explicit authorization and a disposable target clone on a dedicated branch. Do not treat the passing test run or exit code 0 as release approval.
