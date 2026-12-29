# Laporan Remediasi Sprint 1.1

Dokumen ini merangkum remediasi temuan independen Codex Sprint 1 (`BLOCKED`) yang diimplementasikan pada Sprint 1.1. Seluruh fakta berasal dari inspeksi `src/*.mjs`, `test/**`, laporan review di `docs/reviews/*`, dan bukti eksekusi yang tercatat. Tidak ada timestamp, penggunaan token/API, atau hasil uji yang ditambahkan di luar bukti tersebut.

**Status kesiapan: READY FOR CODEX REVIEW.** Ini bukan persetujuan rilis. Sprint 2 tidak boleh dimulai sampai Codex menyelesaikan verifikasi independen dan manusia memberi otorisasi eksplisit.

## Ringkasan

- Temuan release-gate C1–C5, S1–S3, authorization race, crash recovery/sidecar, orphan recovery, dan fixture hygiene telah diremediasi hanya di `src/**` dan `test/**`.
- Remediasi tidak menggunakan sub-agen QA/Reviewer/Security. Verifikasi independen tetap menjadi tanggung jawab Codex.
- Tidak ada request provider live, instalasi dependency, `git init`/commit/push proyek, publish, atau kredensial nyata. Git init/commit hanya terjadi di repo fixture sementara yang dibuat oleh test.
- Laporan historis (`docs/SPRINT-00-REPORT.md`, `docs/SPRINT-01-REPORT.md`), `docs/ROADMAP.md`, dan `docs/reviews/*` tidak diubah; dokumen hidup (`README.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/HANDOFF.md`) disinkronkan dengan perilaku aktual.

## Perubahan implementasi utama

### C1 — Cleanup turunan tidak terverifikasi dan retensi lock

- `cleanup.descendantsUnverified` ditambahkan pada metadata cleanup.
- Saat direct child keluar sementara pipe ditahan di Windows: runner settle setelah close grace 1 detik, menghancurkan stream, tidak mengirim sinyal setelah direct child keluar (keamanan PID reuse), mempertahankan `exitCode`/`signal`, menetapkan `descendantsUnverified: true`, dan `ok: false` dengan error bahwa cleanup turunan belum terkonfirmasi.
- POSIX mencoba eskalasi `SIGKILL` process-group dan mengonfirmasi liveness grup; `ok` hanya jika terkonfirmasi.
- `isCleanupUnconfirmed` mencakup `attempted && !confirmed`, timeout/interrupt `&& !confirmed`, dan `descendantsUnverified && !confirmed`.
- Cleanup live yang belum terkonfirmasi: `active.lock` dipertahankan tanpa membersihkan child metadata/melepas lock; sidecar synced `active.lock.cleanup-unconfirmed` ditulis lebih dulu sebelum menandai `cleanupUnconfirmed: true`. Sidecar dan penandaan lock atomik di bawah shared guard dan dicek kepemilikannya. `writeCleanupUnconfirmedSidecar` mengembalikan `null` saat kepemilikan hilang/lock hilang/rusak/token tidak cocok; CLI memperlakukan `null` sebagai lock loss, menolak finalisasi, menulis recovery evidence, dan keluar dengan kode 1.
- Recovery evidence teredaksi `recovery-<taskId>-attempt-<n>-<uuid>.json` berisi `taskId`, `attempt`, `childPid`/`childPgid`, `cleanup`, `error`, `timestamp`, `reason`.
- Resume tanpa flag gagal di `acquireLock` karena `cleanupUnconfirmed`/sidecar sebelum load/launch. `--recover-lock` (hanya `resume`) memverifikasi host sama, owner/child/group mati, mengarsipkan lock dan sidecar secara atomik (`active.lock.recovered.<uuid>`, `active.lock.cleanup-unconfirmed.recovered.<uuid>`), lalu mengambil lock baru; menolak jika masih hidup/ambigu.

### C2 — Penulis lama setelah kehilangan lock

- Modul baru `src/guard.mjs` menyediakan `withLockGuard(lockPath, fn, {timeoutMs=5000})` dengan `mkdir` atomik `active.lock.reclaim`, retry terbatas (termasuk `EEXIST`/`EPERM`/`EACCES`/`EBUSY` di Windows), dan error fail-closed untuk pemulihan manual.
- Semua operasi lock read-verify-write/unlink (publikasi/reclaim, update/updateChild/clearChild, release, heartbeat, sidecar+mark, commit state) berjalan di dalam guard. Publikasi lock tetap hard-link atomik dari temp+fsync.
- State schemaVersion 1 memiliki field opsional `revision` (integer non-negatif; absen = 0; tidak masuk manifest immutable). `saveState` menaikkan revision; `loadStateWithMeta` mengembalikan `{state, revision, manifestDigest, legacy, manifestPresent, manifestVerified}`.
- `commitStateLocked`/`commitStateLockedInGuard` memverifikasi token+runId lock dan revision on-disk sama dengan expected revision di dalam guard sebelum menulis state atomik; jika tidak cocok melempar error berkode `LOCK_LOST`/`STALE_STATE` dan tidak pernah menulis.
- CLI `advance` memakai guarded commit untuk state running pra-launch dan state final. Jika kehilangan kepemilikan terdeteksi (heartbeat, `onSpawn`, `clearLockChild` false, error commit, sidecar null), CLI menolak finalisasi, tidak menyimpan/melepas lock milik pemilik lain, menulis recovery evidence, dan keluar 1. Penulisan evidence dan commit state berada di dalam guard; jika commit pra-launch gagal, evidence yang dibuat diarsipkan sebagai orphan.

### C3 — Validasi konsistensi state

- `validateStateConsistency` untuk schemaVersion 1 menegakkan: jumlah attempt = launches; nomor attempt tepat `1..launches` terurut naik/unik; urutan attempt mengikuti urutan task dengan task/dependensi sebelumnya harus punya attempt sukses; kriteria sukses (`completed`, `exitCode 0`, `signal null`, `timedOut false`, `truncated false`, `interrupted` bukan true, `error ''`, `startedAt`/`finishedAt` ISO valid, `elapsedMs` finite >= 0); attempt running hanya paling banyak satu dan harus terbaru (`attempt === launches`) dengan field terminal null/false; attempt failed wajib `finishedAt` valid dan tidak memenuhi kriteria sukses; result mencerminkan attempt terakhir dan nama log/prompt turunan; pending tanpa attempt/field evidence; completed wajib `ok:true`, attempt terakhir sukses, dan dependensi selesai; failed wajib `ok:false`; handoff `taskId`/`attempt` harus memetakan ke attempt yang ada dan nama file tepat.
- Run legacy tanpa `schemaVersion` mempertahankan pemeriksaan bentuk ditambah `validateLegacyConsistency`: menolak result non-pending dengan launches 0, completed dengan `ok false`/exitCode nonnol/timedOut/truncated/error nonkosong, jumlah result non-pending > launches, dan result attempt > launches. Fixture legacy gaya Sprint 0 tetap dapat dibaca untuk status/report; eksekusi ditolak tanpa manifest.
- CLI `status`/`report`/`resume` menolak state completed yang tidak konsisten/dipalsukan tanpa meninggalkan launch/evidence/lock.

### C4 — Bukti yatim (orphan) setelah crash

- Di bawah lock guard setelah validasi, `collectOrphanEvidence` menemukan target prompt/log/handoff turunan untuk `(taskId, attemptNumber)` yang ada tetapi tidak direferensikan state/results/attempts/handoffs; symlink/direktori/non-regular ditolak fail-closed.
- `archiveOrphanEvidence` me-rename di direktori yang sama ke `<name>.orphan.<uuid>` byte-for-byte sebelum menulis evidence eksklusif baru. Evidence attempt yang direferensikan tidak pernah di-rename/ditimpa. Jika commit state running gagal, evidence yang dibuat diarsipkan sebagai orphan sehingga retry dapat pulih.

### C5 — Deadline Windows dan hygiene fixture

- `execution.mjs` tidak lagi memakai `spawnSync` di jalur terminasi. `taskkill.exe ['/PID', pid, '/T', '/F']` dijalankan asinkron dengan `shell:false`, `windowsHide:true`, `stdio:ignore`, dan base env; error/nonzero dicatat ke `cleanup.error` (misalnya `taskkill exit status 1`), dengan fallback `child.kill` selama direct child hidup; helper taskkill di-kill/unref saat selesai; `cleanup.confirmed` tetap false di Windows.
- Deadline absolut memakai `performance.now()` monotonik: timeout, grace paksa 5 detik, hard settle 6 detik. Tersedia seam test `options.taskkill` untuk terminator lambat/ditolak.
- Fixture memiliki batas umur mandiri (`hold-pipes`, `tree-timeout`, `descendant-hold`, `sleep`); `killPid` mengembalikan status; `killPidVerified` menunggu proses keluar; tes 18c memakai fixture pendek yang berhenti sendiri dan menunggu exit. Tidak ada proses fixture yang diketahui tersisa setelah suite (observasi orchestrator/Backend selama eksekusi).

### S1 — Isolasi environment dan benturan authEnv

- Modul baru `src/env-allowlist.mjs` mendefinisikan `ADAPTER_ENV_ALLOWLIST` (runtime essentials + CA cert, **tanpa proxy**), `GIT_ENV_ALLOWLIST` (minimal lokal, tanpa proxy/CA jaringan), `EXCLUDED_PROXY_ENV_NAMES`, dan `isReservedEnvName(name)` case-insensitive terhadap allowlist adapter+Git+proxy+`SWARMKIT_RUNS_DIR`.
- `environment.mjs`: `buildBaseEnv` memakai allowlist adapter; `buildGitEnv` memakai allowlist Git; `git()` hanya memakai `buildGitEnv` (tanpa auth/proxy/CA). `buildChildEnv` dan `validateConfig` menolak benturan `authEnv` case-insensitive (misalnya `HTTPS_PROXY`, `https_proxy`, `Path`, `PATH`, `SystemRoot`, `HOME`, `NODE_EXTRA_CA_CERTS`, `SWARMKIT_RUNS_DIR` ditolak; nama default dan VEIL sintetis diterima).

### S2 — Pesan parse JSON

- `safeJsonParse` di `config.mjs` hanya melaporkan label + posisi/line-column aman yang diekstrak regex dari `SyntaxError`, tanpa pesan parser mentah atau potongan input. Dipakai untuk config/spec CLI, state, dan manifest.

### S3 — Nama artefak turunan dan prompt metadata

- `config.mjs` menolak karakter kontrol `\x00-\x1f`/`\x7f` dan traversal di basename; helper nama turunan `attemptLogName`, `attemptPromptName`, `handoffFileName`; result/attempt/handoff schemaVersion 1 wajib nama turunan tepat.
- `cli.mjs` `buildPrompt` memakai blok metadata tidak terpercaya berlabel `<<<DEPENDENCY-METADATA ... DEPENDENCY-METADATA>>>` yang hanya menginterpolasi task id tervalidasi, enum status, dan nama log turunan atau placeholder literal; metadata state mentah tidak pernah menjadi baris instruksi; preview legacy diabaikan.

### Authorization race

- `loadStateWithMeta` mengembalikan digest/revision/legacy. `main` untuk `resume` melakukan pre-load hanya untuk membentuk `expected {id, mode, manifestDigest, revision}`; `advance` mengambil lock, membaca ulang/memvalidasi state di bawah lock, lalu memverifikasi snapshot serta aturan execute/mode/handoff SEBELUM preflight Git, resolusi auth, spawn adapter, atau mutasi state. Loop demo/run baru meneruskan expected snapshot per iterasi.

## File yang berubah di Sprint 1.1

| File | Status | Keterangan |
| --- | --- | --- |
| `src/cli.mjs` | Diubah | Expected snapshot, guarded commit, lock-loss handling, sidecar, recovery evidence, orphan evidence, prompt metadata block, retry/`--recover-lock`. |
| `src/config.mjs` | Diubah | `safeJsonParse`, validasi kontrol/traversal, helper nama turunan, `validateStateConsistency`/`validateLegacyConsistency`, reserved env collision. |
| `src/execution.mjs` | Diubah | `descendantsUnverified`, deadline monotonik, taskkill asinkron + error recording, seam `taskkill`, close grace. |
| `src/environment.mjs` | Diubah | Allowlist adapter/Git terpisah, tanpa proxy, `buildGitEnv`, penolakan benturan authEnv. |
| `src/env-allowlist.mjs` | Baru | Sumber tunggal allowlist dan `isReservedEnvName`. |
| `src/checkpoint.mjs` | Diubah | `revision`, `loadStateWithMeta` metadata, `commitStateLockedInGuard`/`commitStateLocked`, `assertLockOwned`, orphan evidence. |
| `src/lock.mjs` | Diubah | Guard untuk semua operasi lock, sidecar, `--recover-lock`, archive `.recovered.<uuid>`. |
| `src/guard.mjs` | Baru | `withLockGuard` dengan `mkdir` atomik `active.lock.reclaim`. |
| `src/privacy.mjs` | Tidak berubah dari Sprint 1 | — |
| `test/config-state.test.mjs` | Diubah | S1 authEnv collision, S3 prompt. |
| `test/checkpoint.test.mjs` | Diubah | C3 consistency, legacy, negative CLI. |
| `test/environment.test.mjs` | Diubah | S1 allowlist/proxy/Git. |
| `test/lock.test.mjs` | Diubah | C2 guard/owner/revisi, sidecar, `--recover-lock`, 18c fixture. |
| `test/execution.test.mjs` | Diubah | 10c/10d/10e, C5 slow/denied taskkill. |
| `test/cli-integration.test.mjs` | Diubah | C4 orphan, C2 drop-lock, cleanup-unconfirmed retention. |
| `test/remediation.test.mjs` | Baru | C1 recovery, S2, S3, authorization race, `--recover-lock` flag. |
| `test/.fixtures/helpers.mjs` | Diubah | `killPid` status, `killPidVerified`, `waitForProcessExit`, `LOCK_OWNER`. |
| `test/.fixtures/adapter.mjs` | Diubah | Mode `descendant-hold-once`, `slow-taskkill`, `cleanup-leak`, dll. |
| `test/.fixtures/lock-owner.mjs` | Baru | Fixture dua proses deterministik untuk C2. |

Tidak berubah/dipertahankan: `swarmkit.config.json`, `swarmkit.local.json`, `examples/sprint-01.json`, `examples/kenari-provider.example.json`, `package.json` (script `test` tetap `node --test`), `prompts/**`, `docs/ROADMAP.md`, `docs/SPRINT-00-REPORT.md`, `docs/SPRINT-01-REPORT.md`, `docs/reviews/*`, `.swarmkit/runs/*`, `.env.example`, `.gitignore`.

## Bukti verifikasi

- `node --test` (dijalankan orchestrator setelah patch kecil terakhir): exit 0, 129 test, 124 pass, 0 fail, 0 cancelled, 5 skip, 0 todo, `duration_ms` 25074.5714.
- 5 skip: 14g (fake git shim `shell:false` di Windows), 10e (eskalasi `SIGKILL` process-group POSIX), 18d (liveness `childPgid` POSIX), 18g (PID reuse Linux `/proc`), 15b (pembuatan symlink EPERM di platform/akun ini). Tidak satu pun dihitung lulus.
- `SWARMKIT_RUNS_DIR=<temp> npm run plan`: exit 0, tanpa artefak run.
- `SWARMKIT_RUNS_DIR=<temp> npm run demo`: exit 0, Run ID `20261227032935-0bd3d427`, mode demo, launches 4, attempts 4, revision 9, 4 task completed, 10 file hanya di temp.
- `SWARMKIT_RUNS_DIR=<temp> node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json`: exit 0.
- Direktori historis `.swarmkit/runs` tetap tepat `20261226203847-69d19b41` dan `20261226214627-7eed30bd`; tidak ada artefak repo baru.
- Run pengembangan lebih awal: implementasi Backend awal 127 test (122 pass, 0 fail, 5 skip, 23726.9342 ms); setelah follow-up C3 dan guarded sidecar test menjadi 129 test (124 pass, 0 fail, 5 skip). Agen follow-up Backend terkena `veil_egress_blocked` dua kali sebelum menyelesaikan penanganan sidecar null CLI/test; orchestrator menerapkan dua patch kecil tersebut langsung dan menjalankan ulang pemeriksaan. Ini dicatat sebagai bukti orkestrasi.

Rincian pemetaan ada di `docs/SPRINT-01.1-FINDINGS-MATRIX.md` dan `docs/SPRINT-01.1-TEST-EVIDENCE.md`.

## Batasan dan risiko tersisa

- Detached descendant yang menutup semua stdio tidak dapat dideteksi.
- `cleanup.confirmed` di Windows selalu false.
- Test runtime POSIX/Linux di-skip di Windows; test pembuatan symlink kena EPERM.
- Lock membutuhkan filesystem hard-link; guard `active.lock.reclaim` yang crash memerlukan pemulihan manual.
- Mode/ACL Windows bersifat advisory; ada gap durabilitas directory fsync/power-loss.
- Evidence mutable divalidasi struktural, bukan disegel kriptografis.
- Redaksi hanya nilai auth yang diketahui persis.
- Proyek bukan repo Git sehingga tidak ada verifikasi berbasis diff.
- Pi/provider live belum diverifikasi; token/penggunaan API UNKNOWN.
- Proxy tidak lagi diteruskan secara default (dapat memengaruhi operator yang membutuhkan proxy).
- Tidak ada sandbox.

## Catatan penutup

Laporan ini hanya berdasarkan inspeksi dan bukti yang tercatat. Exit code 0 atau test lulus tidak membuktikan kebenaran fungsional. Status akhir: **READY FOR CODEX REVIEW**; persetujuan rilis dan keputusan memulai Sprint 2 tetap memerlukan verifikasi independen Codex dan otorisasi manusia.
