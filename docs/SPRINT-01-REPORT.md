# Sprint 1 Report

Dokumen ini merangkum pelaksanaan Sprint 1 secara berbasis bukti. Seluruh fakta di bawah berasal dari verifikasi offline, inspeksi kode/test, dan catatan eksekusi yang tersedia. Tidak ada timestamp, token count, penggunaan API, hasil uji, atau pemeriksaan yang ditambahkan di luar bukti tersebut. Sprint 0 (`docs/SPRINT-00-REPORT.md`) dan `docs/ROADMAP.md` tidak diubah.

## Ringkasan

- Sprint 1 mengeraskan orchestrator SwarmKit menjadi MVP yang dapat dikelola secara lokal dengan checkpoint, lock, batas eksekusi, isolasi environment, privasi prompt/handoff, dan test suite offline dependency-free.
- Tidak ada eksekusi provider live. Seluruh test dan demo menggunakan adapter Node lokal palsu, direktori sementara, dan secret sintetis.
- Tidak ada instalasi dependency, Git init/commit/push, publish, perubahan konfigurasi global Pi, permintaan berbayar, atau artefak run baru di dalam repo. Run historis `.swarmkit/runs` (`20261226203847-69d19b41`, `20261226214627-7eed30bd`) tidak diubah.
- Fase dokumentasi ini hanya menulis/memperbarui `README.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/SPRINT-01-REPORT.md`, dan `docs/HANDOFF.md`.

## Orkestrasi dan performa

Semua durasi berasal dari notifikasi penyelesaian agen. Tidak ada timestamp wall-clock mulai/selesai yang tercatat selain durasi tersebut; nilai timestamp tidak diisi dengan rekaan. Token usage/API billing tidak diukur dan tidak diinferensikan dari RTK, sehingga statusnya **UNKNOWN**.

| Fase | Agent | Task name | Session | Durasi | Catatan |
| --- | --- | --- | --- | --- | --- |
| A (paralel) | Architect | Sprint 1 architecture design | 1 | 484 detik | Read-only; satu batch orkestrator dengan Security |
| A (paralel) | Security | Sprint 1 security review | 2 | 475 detik | Read-only; satu batch orkestrator dengan Architect |
| B | Backend | Implement Sprint 1 hardening retry | 4 | 1343 detik | Satu-satunya penulis source; percobaan awal gagal karena worker startup IPC timeout sebelum ada perubahan file; retry diterima |
| C (paralel) | QA | Sprint 1 QA test suite | 5 | 1767 detik | Satu batch orkestrator dengan Reviewer; hanya menulis `test/**` |
| C (paralel) | Reviewer | Sprint 1 independent review | 6 | 920 detik | Read-only; satu batch orkestrator dengan QA |
| Remediasi 1 | Backend | Implement Sprint 1 hardening retry | 4 | 689 detik | Menulis source/test terkait temuan |
| Remediasi 1 | QA | Sprint 1 QA test suite | 5 | 546 detik | 91 test: 87 pass, 0 fail, 4 skip, 19040.5892 ms |
| Remediasi 1 | Reviewer | Sprint 1 independent review | 6 | 717 detik | Menemukan 2 MEDIUM: exitCloseTimer race, legacy manifest compat |
| Remediasi 2 | Backend | Implement Sprint 1 hardening retry | 4 | 175 detik | 91 test: 87 pass, 4 skip, 20135.3915 ms |
| Remediasi 2 | QA | Sprint 1 QA test suite | 5 | 432 detik | 103 test: 98 pass, 0 fail, 5 skip, 22016.6184 ms |
| Remediasi 2 | Reviewer | Sprint 1 independent review | 6 | 227 detik | Verifikasi final: tidak ada blocker kode HIGH/MEDIUM; hanya D1 dokumentasi dan residual LOW |

Catatan orkestrasi:

- Total repair cycle: 2.
- Total parallel batch: 2 (Phase A, Phase C).
- Subagent session yang teramati: 6 (Architect 1, Security 2, Backend 4, QA 5, Reviewer 6). Session 3 tidak diketahui/tidak tersedia; mungkin tidak diluncurkan. Hanya sesi yang teramati yang dicantumkan.
- Kegagalan orkestrasi: 1, yaitu worker startup IPC timeout pada percobaan awal Backend sebelum ada perubahan file. Retry diterima.
- Tidak ada polling loop berulang, tidak ada restart tanpa bukti kegagalan, dan tidak ada agen tambahan yang diluncurkan.
- QA berjalan hanya di `test/**`; Reviewer read-only. Backend adalah satu-satunya penulis source.
- Tidak ada request provider live selama seluruh fase.

### Riwayat hasil QA

| Putaran | Total test | Pass | Fail | Skip | Durasi (ms) | Catatan |
| --- | --- | --- | --- | --- | --- | --- |
| QA awal | 82 | 75 | 3 | 4 | 11186.1098 | Kegagalan: authEnv regex (2), lock race (1) |
| Remediasi 1 | 91 | 87 | 0 | 4 | 19040.5892 | Reviewer menemukan 2 MEDIUM (exitCloseTimer race, legacy manifest compat) |
| Remediasi 2 / final | 103 | 98 | 0 | 5 | 22016.6184 | Tidak ada blocker kode HIGH/MEDIUM |

Skip pada putaran final (Windows 11, Node 24.16.0):

- 14g — fake git shim dengan `shell:false` di Windows.
- 10e — eskalasi `SIGKILL` process-group POSIX.
- 18d — liveness `childPgid` POSIX.
- 18g — deteksi PID reuse Linux via `/proc`.
- 15b — pembuatan symlink `EPERM` pada akun/platform ini.

## File yang berubah di Sprint 1

| File | Status | Keterangan |
| --- | --- | --- |
| `src/cli.mjs` | Diperbarui/diganti | Orkestrasi `advance`, CLI flags, prompt/report, lock retention, preflight, dukungan handoff. |
| `src/config.mjs` | Ditambahkan | Validasi config/spec/graph/state schemaVersion 1, default efektif, auth env efektif. |
| `src/execution.mjs` | Ditambahkan | Runner proses bounded: stdin/argv, timeout, cleanup metadata, output cap. |
| `src/environment.mjs` | Ditambahkan | Allowlist environment, auth env, Git preflight minimal. |
| `src/checkpoint.mjs` | Ditambahkan | Write synced/atomic, manifest/handoff integrity, load/save state, migrasi manifest legacy. |
| `src/lock.mjs` | Ditambahkan | Publikasi lock atomik, heartbeat, stale recovery, ownership-safe release. |
| `src/privacy.mjs` | Ditambahkan | Redactor in-memory dan bounded handoff reader. |
| `examples/kenari-provider.example.json` | Diperbarui | `apiKey` memakai interpolasi env `$...` (F9). |
| `package.json` | Diperbarui | Script `test` (`node --test`). |
| `test/config-state.test.mjs` | Ditambahkan | Test config/graph/state dan plan. |
| `test/checkpoint.test.mjs` | Ditambahkan | Test manifest/checkpoint/handoff/legacy. |
| `test/execution.test.mjs` | Ditambahkan | Test transport/timeout/output/argv budget/redaksi cap. |
| `test/environment.test.mjs` | Ditambahkan | Test allowlist/auth/Git env. |
| `test/lock.test.mjs` | Ditambahkan | Test lock atomic/race/stale/heartbeat. |
| `test/privacy-handoff.test.mjs` | Ditambahkan | Test redactor/handoff/prompt dependency. |
| `test/cli-integration.test.mjs` | Ditambahkan | Test CLI end-to-end (demo, live dengan adapter palsu, retry, cap, lock retention). |
| `test/.fixtures/helpers.mjs` | Ditambahkan | Fixture bantu test. |
| `test/.fixtures/adapter.mjs` | Ditambahkan | Adapter Node lokal palsu. |
| `test/.fixtures/lock-worker.mjs` | Ditambahkan | Worker race lock. |
| `README.md` | Diperbarui | Dokumentasi perilaku terverifikasi dan batasan. |
| `docs/ARCHITECTURE.md` | Ditambahkan | Arsitektur dan lifecycle terverifikasi. |
| `docs/SECURITY.md` | Ditambahkan | Batas keamanan, redaksi, residual risk. |
| `docs/SPRINT-01-REPORT.md` | Ditambahkan | Laporan ini. |
| `docs/HANDOFF.md` | Ditambahkan | Catatan handoff dan checklist verifikasi. |

Tidak berubah: `swarmkit.config.json`, `swarmkit.local.json`, `examples/sprint-01.json`, `docs/ROADMAP.md`, `docs/SPRINT-00-REPORT.md`, artefak historis `.swarmkit/runs`, `.env.example`, `.gitignore`, dan `prompts/**`.

Perkiraan total file tersentuh: ~24 file (7 source termasuk `cli.mjs`, 1 example, 1 package, 10 test, 5 dokumen).

## Hasil verifikasi final

Semua pemeriksaan di bawah adalah pemeriksaan offline yang tercatat. Tidak ada klaim pemeriksaan yang tidak dijalankan.

| # | Perintah / Pemeriksaan | Exit | Hasil |
| --- | --- | --- | --- |
| 1 | `node --test` | 0 | 103 test, 98 pass, 0 fail, 5 skip, 0 cancelled, 0 todo, `duration_ms` 22016.6184. |
| 2 | `npm run plan` (isolated `SWARMKIT_RUNS_DIR` temp) | 0 | JSON valid; 4 task berurutan `architecture`, `implementation`, `qa`, `review`; limits default 600/8/262144; tidak menulis artefak run. |
| 3 | `npm run demo` (isolated temp) | 0 | Run ID `20261227000027-781267af`; launches 4, attempts 4, semua 4 task completed; seluruh artefak hanya di direktori temp. |
| 4 | `node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json` | 0 | Plan valid. |
| 5 | Inspeksi artefak `.swarmkit/runs` historis | — | `20261226203847-69d19b41` dan `20261226214627-7eed30bd` tidak berubah; tidak ada run artifact baru di repo. |
| 6 | Reviewer final | — | Tidak ada blocker kode HIGH/MEDIUM; hanya temuan dokumentasi D1 dan residual LOW. |

Catatan batas verifikasi:

- Test suite memakai fake local Node adapter, direktori temp, dan secret sintetis. Tidak ada provider live, tidak ada dependency eksternal.
- Test POSIX/Linux tertentu di-skip di Windows (lihat daftar skip di atas); jalur tersebut hanya di-review kode, bukan diverifikasi runtime di Windows.
- Test cleanup-unconfirmed lock retention bersifat deterministik di Windows; di POSIX process-group cleanup dapat terkonfirmasi dan melepas lock.
- Mode live Pi/provider tidak diuji. Perilaku stdin Pi diverifikasi dari dokumentasi/public source Pi 1.12.0 saja.
- Exit code 0 tidak membuktikan kebenaran fungsional; review manusia/Codex tetap diperlukan.

## Status F1–F10

| ID | Severity | Status Sprint 1 | Bukti/ringkasan dan residual |
| --- | --- | --- | --- |
| F1 | HIGH | Remediated di kode/test Windows | Timeout bounded, stdin, descendant pipe handling, hard settle, cleanup metadata. Cabang POSIX process-group `SIGKILL` di-review kode; test runtime di-skip di Windows. |
| F2 | HIGH | Remediated | Allowlist env eksplisit, auth env hanya adapter, Git tanpa auth, test sintetis. Residual: tool/child Pi tetap dapat membaca auth env dan file user; terdokumentasi. |
| F3 | HIGH | Remediated | Stdin default, batas ukuran prompt, path Unicode/spasi aman, fallback budget argv. Eksekusi live Pi via stdin belum dijalankan (verifikasi dari docs/source Pi 1.12.0). |
| F4 | HIGH | Remediated | Lock metadata atomik, heartbeat, stale reclaim terserialisasi, `cleanupUnconfirmed`, ownership-safe release; butuh hard link; PID reuse Windows konservatif; pengecekan group POSIX di-skip. |
| F5 | MEDIUM | Remediated | Validasi state/config, digest manifest immutable, migrasi manifest legacy, sha256/size handoff, attempts, launch cap, run legacy tanpa manifest read-only. Manifest tidak menandatangani mutable attempts/results/handoffs secara kriptografis; divalidasi struktural, hash handoff diverifikasi. |
| F6 | MEDIUM | Sebagian diremediasi / batasan | File fsync + temp/rename di POSIX/Windows; dir fsync Windows di-skip dan durability rename saat power loss tidak dijamin. |
| F7 | MEDIUM | Remediated | Default tanpa auto-forward, handoff eksplisit yang direview dan dibatasi, redaksi exact known secret. Residual: secret unknown/encoded tidak diredaksi. |
| F8 | MEDIUM | Hanya terdokumentasi sebagai batasan platform | Mode Windows bukan NTFS ACL; tidak ada enforcement ACL. |
| F9 | MEDIUM / sebelumnya UNVERIFIED | Remediated | `apiKey` example memakai interpolasi `$ENV`, diverifikasi terhadap docs/source Pi; tidak ada perubahan config user global; auth live tidak diuji. |
| F10 | LOW | Ditangani lewat dokumentasi/test | Perilaku output cap, catatan target Node 20+ vs Pi terpasang `>=22.19.0`, tautan upstream `earendil-works/pi`, regression test suite ditambahkan. Beberapa batasan operasional tetap terdokumentasi. |

Cakupan QA final: 103 test pada 7 test file + 3 fixture di `test/.fixtures`. Pemetaan cakupan mencakup seluruh 22 requirement sprint ditambah authEnv names, lock atomic publication/race/cleanupUnconfirmed, manifest migration/tamper/handoff evidence, timeout lock retention, abandoned retry, plan cap, branch case, output redaction, dan handoff bounds.

## Batasan dan residual yang masih berlaku

- **Bukan sandbox:** Pi dan tool/child process dapat membaca auth env yang diizinkan dan file user. Perlu pembatasan tool, key jangka pendek, user/container terpisah, dan pemantauan penggunaan provider.
- **Redaksi hanya exact known auth-env value:** secret yang tidak dikenal, di-encode, atau ditransformasi tidak dijamin teredaksi; bukan DLP.
- **Windows ACL (F8):** mode `0600`/`0700` advisory, bukan NTFS ACL.
- **Cleanup Windows:** terminasi descendant via `taskkill /T /F` tidak dapat diverifikasi independen; `cleanup.confirmed` tetap `false`; lock dipertahankan saat cleanup tidak terkonfirmasi.
- **Normal-exit descendant:** jika direct child keluar normal sementara descendant menahan pipe, runner settle setelah 1 detik dengan status sukses dan tidak membunuh descendant.
- **Durability (F6):** directory fsync Windows di-skip; durability rename saat power loss tidak dijamin; load/migrasi manifest pertama mungkin membutuhkan run dir writable.
- **Integritas mutable evidence:** manifest hanya menyegel field immutable; attempts/results/handoffs divalidasi struktural, file handoff diverifikasi size/SHA-256.
- **Lock/operasional:** butuh hard link (fail closed bila tidak didukung); guard reclaim yang crash perlu verifikasi/penghapusan manual; ownership loss pada `clearLockChild` saat ini warning-only (hasil task dapat tetap `completed`); update `cleanupUnconfirmed` bersifat best-effort.
- **Residual lain:** interrupt test gap, TOCTOU symlink Windows pada handoff, JSON parse error dapat memuat snippet input, test POSIX/Linux di-skip di Windows, target Node 20+ vs Pi terpasang `>=22.19.0`.
- **Live execution belum terverifikasi:** tidak ada request provider live atau eksekusi live Pi via stdin di Sprint 1.

## Rekomendasi Sprint 2

Rekomendasi berikut berasal dari `docs/ROADMAP.md` dan residual Sprint 1. **Jangan memulai Sprint 2 secara otomatis**; perlu review manusia/Codex dan otorisasi eksplisit.

1. Verifikasi jalur POSIX/CI (process-group `SIGKILL`, `childPgid` liveness, PID reuse Linux) dan verifikasi eksekusi Pi live hanya dengan otorisasi eksplisit.
2. Panduan hardening ACL Windows dan penanganan file permission yang lebih ketat.
3. Telemetri terstruktur Pi JSON/RPC, pengukuran penggunaan provider nyata, dan token caps bila didukung.
4. Isolasi Git worktree per task, merge hanya setelah review, dan sandbox nyata.
5. Benchmark parallelism terbatas (mulai dari 2) sebelum menambah concurrency.
6. Integritas evidence mutable yang lebih kuat (misalnya chain/hash tambahan atau signature lokal).
7. Sanitasi pesan parse error JSON agar tidak memuat snippet input sensitif.
8. Panduan operasional untuk hard-link requirement dan pemulihan guard `active.lock.reclaim`.

## Catatan penutup

Laporan ini hanya berdasarkan inspeksi kode/test dan pemeriksaan offline yang tercantum. Tidak ada klaim bahwa exit code sukses membuktikan kebenaran fungsional, tidak ada klaim eksekusi provider live, dan tidak ada klaim token/usage API yang tidak diukur. Review manusia/Codex tetap diperlukan sebelum integrasi.
