# Bukti Test Sprint 1.1

Dokumen ini mencatat bukti test dan pemeriksaan yang tersedia untuk remediasi Sprint 1.1. Seluruh angka dan hasil diambil dari catatan eksekusi orchestrator/Backend yang diberikan; agen dokumentasi **tidak menjalankan ulang test** dan tidak mengklaim pemeriksaan yang tidak dilakukan. Tidak ada timestamp, penggunaan token/API, atau hasil yang direkayasa.

**Status kesiapan: READY FOR CODEX REVIEW.** Exit code 0 atau test lulus bukan persetujuan rilis dan bukan bukti kebenaran fungsional.

## Ringkasan eksekusi final (orchestrator)

Dijalankan pada Windows 11 / Node 24.16.0 setelah patch kecil terakhir:

| # | Perintah / Pemeriksaan | Exit | Hasil terverifikasi |
| --- | --- | ---: | --- |
| 1 | `node --test` | 0 | 129 test, 124 pass, 0 fail, 0 cancelled, 5 skip, 0 todo; `duration_ms` 25074.5714. |
| 2 | `SWARMKIT_RUNS_DIR=<temp> npm run plan` | 0 | Tidak ada artefak run yang dibuat. |
| 3 | `SWARMKIT_RUNS_DIR=<temp> npm run demo` | 0 | Run ID `20261227032935-0bd3d427`; mode demo, launches 4, attempts 4, revision 9, 4 task completed; 10 file hanya di direktori temp. |
| 4 | `SWARMKIT_RUNS_DIR=<temp> node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json` | 0 | Plan valid. |
| 5 | Inspeksi `.swarmkit/runs` historis | — | Tetap tepat `20261226203847-69d19b41` dan `20261226214627-7eed30bd`; tidak ada artefak repo baru. |

`package.json` tidak berubah; script `test` tetap `node --test`.

## Riwayat eksekusi Sprint 1.1

| Putaran | Total | Pass | Fail | Skip | Durasi (ms) | Catatan |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Implementasi Backend awal | 127 | 122 | 0 | 5 | 23726.9342 | Baseline pengembangan Sprint 1.1 |
| Follow-up C3 + guarded sidecar test | 129 | 124 | 0 | 5 | — | `duration_ms` akhir 25074.5714 dicatat pada run orchestrator final |
| Orkestrator final (setelah patch kecil terakhir) | 129 | 124 | 0 | 5 | 25074.5714 | Kelima skip tidak dihitung lulus |

Catatan orkestrasi: agen follow-up Backend mengalami `veil_egress_blocked` dua kali sebelum menyelesaikan penanganan `null` sidecar di CLI/test. Orkestrator menerapkan dua patch kecil tersebut langsung lalu menjalankan ulang pemeriksaan. Ini dicatat sebagai bukti orkestrasi, bukan klaim kualitas tambahan.

## Kasus yang di-skip (tidak dihitung lulus)

| ID | Lokasi | Alasan skip | Status verifikasi |
| --- | --- | --- | --- |
| 14g | `test/environment.test.mjs` | Fake git shim dengan `shell:false` di Windows | Code review saja; jalur POSIX belum diverifikasi runtime |
| 10e | `test/execution.test.mjs` | Eskalasi `SIGKILL` process-group POSIX | Code review saja; belum diverifikasi runtime di Windows |
| 18d | `test/lock.test.mjs` | Liveness `childPgid` POSIX | Code review saja |
| 18g | `test/lock.test.mjs` | PID reuse Linux via `/proc` | Code review saja |
| 15b | `test/privacy-handoff.test.mjs` | Pembuatan symlink `EPERM` di platform/akun ini | Code path symlink fail-closed di-review; runtime tidak tercapai |

## Pemetaan test regresi per temuan

Daftar nama berikut berasal dari deklarasi test di `test/**` dan pemetaan yang tercatat. Test yang di-skip tetap disebut dengan status skip.

### C1 — Cleanup turunan / retensi lock
- `10c. C1 direct child exit with descendant holding pipes reports unverified cleanup and fails`
- `10d. timeout race after direct child exit with descendant holding pipes still times out (Windows)`
- `10e. POSIX timeout escalation terminates the process group when direct child already exited` (skip Windows)
- `C1 live descendant-hold retention, refusal without --recover-lock, and explicit recovery/retry`

### C2 — Kepemilikan lock / guard / revisi
- `C2 stale owner cannot write state or remove new owner lock during execution; retry resumes`
- `C2 two-process deterministic ownership: stale owner A cannot commit state or release owner B lock`
- `C2 stale owner update/clear/release/heartbeat leave new owner lock bytes untouched`
- `C2 commitStateLocked rejects stale state revision and missing lock`
- `C2 stale owner cannot create a cleanup-unconfirmed sidecar for a new owner lock`
- `concurrent lock acquisition race across processes is mutually exclusive`
- `concurrent stale lock reclaim race archives once and never double-holds`
- `lock publication leaves no temp files and failed acquire leaves only active.lock`
- `lock heartbeat and child metadata updates are ownership-safe`

### C3 — Validasi konsistensi state
- `C3 validateState rejects inconsistent completed/running/pending/attempt states`
- `C3 completed with launches 0 and malicious newline log are rejected by CLI status/report/resume`
- `C3 legacy consistency rejects non-pending count or attempt exceeding launches`
- `attempts array consistency is validated for schemaVersion 1`
- `legacy Sprint 0-style state is readable for status and report`
- `legacy run without manifest cannot execute additional work`
- `unsafe checkpoint tampering is rejected before execution (manifest mismatch)`
- `unsafe checkpoint config is rejected before execution even if manifest is recomputed`

### C4 — Orphan evidence
- `C4 orphan prompt evidence is archived byte-for-byte and resume succeeds without overwrite`
- `C4 orphan prompt only on pending state resumes with new prompt/log and consistent attempts`
- `C4 orphan log and handoff variants are archived; referenced attempt evidence stays untouched`
- `C4 orphan directory/symlink target fails closed without spawning`
- `C4 referenced attempt-1 evidence on running retry is untouched and attempt 2 is created`

### C5 — Deadline Windows / terminasi fixture
- `C5 Windows slow taskkill settles within absolute deadline and cleans up taskkill helper`
- `C5 Windows denied taskkill records cleanup error and falls back to bounded child kill`
- `18c. stale lock handling: live recorded child is refused while owner is dead`
- `10. execution timeout is hard bounded without descendants`
- `10b. timeout remains hard bounded when a descendant holds stdout/stderr open`

### S1 — Isolasi environment / benturan authEnv
- `S1 proxy variables with synthetic credentials are excluded from adapter and Git environments`
- `S1 buildChildEnv refuses authEnv collision even if validateConfig was bypassed`
- `S1 adapter probe cannot see proxy values and run artifacts contain no synthetic proxy/auth credentials`
- `S1 validateConfig rejects authEnv colliding with adapter/Git allowlist or SWARMKIT_RUNS_DIR`
- `14a`–`14h` (allowlist, lookup case sensitivity, collectSecretValues, buildChildEnv, git env, CLI live env, 14g skip Windows, explicit authEnv)

### S2 — Sanitasi error parse JSON
- `S2 malformed config/spec/state/manifest JSON errors report label/position and never leak input markers`
- `checkpoint corruption: bad JSON state is rejected`
- `checkpoint corruption: manifest bad JSON, invalid shape and digest mismatch are rejected`

### S3 — Nama artefak turunan / prompt metadata
- `S3 validation rejects control chars, non-derived artifact names and non-derived handoff names`
- `S3 buildPrompt treats metadata as labeled untrusted data and never emits injected lines`
- `buildPrompt and report contain no raw predecessor output and report status`
- `22/default task prompt forwards only dependency status and private log reference`

### Authorization race
- `Authorization race: swapped demo-to-live snapshot is rejected before Git or adapter`
- `Authorization race: digest mismatch with same mode is rejected before Git or adapter`

### Crash recovery / sidecar / `--recover-lock`
- `--recover-lock is rejected on non-resume commands`
- `A --recover-lock archives lock and sidecar and acquires a new lock only when confirmed dead`
- `A --recover-lock refuses when recorded owner or child is still alive`
- `stale lock metadata with cleanupUnconfirmed true refuses automatic reclaim`
- `lock metadata without cleanupUnconfirmed remains valid and reclaimable`
- `non-boolean cleanupUnconfirmed is rejected by metadata validation and updateLock`
- `timeout cleanup-unconfirmed retains active.lock with child metadata and warning`
- `normal live completion releases active.lock and leaves no lock temp files`

## Cakupan suite (8 test file)

- `test/config-state.test.mjs` — config/graph/state/plan, S1 authEnv collision, S3 prompt.
- `test/checkpoint.test.mjs` — manifest/checkpoint/handoff/legacy, C3 consistency, negative CLI.
- `test/execution.test.mjs` — transport/timeout/output/argv budget/redaksi, 10c–10e, C5 taskkill seam.
- `test/environment.test.mjs` — allowlist/auth/Git env, S1 proxy/auth isolation.
- `test/lock.test.mjs` — lock atomic/race/stale/heartbeat, C2 guard/owner/revisi, sidecar, `--recover-lock`, 18c fixture.
- `test/privacy-handoff.test.mjs` — redactor/handoff/prompt dependency.
- `test/cli-integration.test.mjs` — CLI end-to-end, C4 orphan, C2 drop-lock, cleanup-unconfirmed retention.
- `test/remediation.test.mjs` — C1 recovery, S2, S3, authorization race, `--recover-lock` flag.

Fixture: `test/.fixtures/helpers.mjs`, `adapter.mjs`, `lock-worker.mjs`, `lock-owner.mjs`. Git init/commit hanya di repo fixture sementara yang dibuat test.

## Batas verifikasi

- Semua test memakai adapter Node lokal palsu, direktori temp, dan secret sintetis; tidak ada provider live, tidak ada dependency eksternal.
- 5 skip Windows tidak dihitung lulus; jalur POSIX/Linux hanya code-review.
- Test symlink (15b) tidak tercapai runtime karena `EPERM` pada platform/akun ini.
- Tidak ada bukti token/penggunaan API/provider; status **UNKNOWN**.
- Proyek bukan repo Git sehingga tidak ada verifikasi berbasis diff atas daftar perubahan.
- Agen dokumentasi tidak menjalankan test ulang; angka di atas adalah bukti tercatat dari orchestrator/Backend. Verifikasi independen Codex tetap diperlukan.
