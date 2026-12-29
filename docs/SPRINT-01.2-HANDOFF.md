# Sprint 01.2 — Handoff ke Codex

Status: **READY FOR CODEX REVIEW**

Implementasi lima temuan Sprint 01.1 selesai dalam satu patch terarah. Tidak ada persetujuan rilis independen yang diklaim; verifikasi ulang dan keputusan rilis tetap milik Codex/reviewer manusia.

## Berkas yang diubah

- `src/config.mjs`
- `src/checkpoint.mjs`
- `src/cli.mjs`
- `src/lock.mjs`
- `src/execution.mjs`
- `src/env-allowlist.mjs`
- `test/.fixtures/adapter.mjs`
- `test/checkpoint.test.mjs`
- `test/lock.test.mjs`
- `test/execution.test.mjs`
- `test/remediation.test.mjs`
- `test/config-state.test.mjs`
- `test/environment.test.mjs`
- `README.md`
- `docs/SECURITY.md`
- Baru: `docs/SPRINT-01.2-REMEDIATION-REPORT.md`, `docs/SPRINT-01.2-TEST-EVIDENCE.md`, `docs/SPRINT-01.2-HANDOFF.md`

Tidak diubah: `docs/reviews/*`, laporan Sprint 01.1, run historis, `package.json`, konfigurasi lokal/default, contoh, prompt, `.env.example`, dan `.gitignore`. Tidak ada inisialisasi Git proyek, commit, push, publish, atau instalasi dependensi.

## Ringkasan implementasi per temuan

- **C3**: `src/config.mjs` memvalidasi `interrupted` result/attempt, menolak `completed` dengan interupsi atau cleanup belum terkonfirmasi, melarang attempt setelah sukses terminal, dan memvalidasi dependensi dari riwayat attempt. `src/cli.mjs` menyimpan `interrupted` pada attempt record. `src/checkpoint.mjs` memvalidasi state kandidat sebelum write/revisi.
- **R1**: `src/lock.mjs` memvalidasi seluruh metadata sidecar dan identitas lock-sidecar sebelum rename/arsip/penerbitan lock. Sidecar mandiri dan pasangan ditangani; penolakan tidak memindahkan bukti dan tidak menerbitkan lock baru.
- **C1**: `src/execution.mjs` mengonfirmasi cleanup POSIX hanya jika grup asal hilang dan pipe warisan tertutup; kegagalan konfirmasi bersifat konservatif. `test/execution.test.mjs` memperbaiki assertion 10c dan memperkuat 10e dengan fixture `tree-ignore-term`; menambah 10f untuk turunan escaped yang menahan pipe.
- **S2**: `safeJsonParse` hanya memakai pesan tetap `(syntax error)`; uji malformed config/spec/state/manifest dengan marker teks, angka mirip posisi, serta line/column sintetis memastikan tidak ada kebocoran ke stderr atau persistensi.
- **S4**: `isReservedEnvName` menolak nama kontrol runtime secara case-insensitive (misalnya `NODE_OPTIONS`, `NODE_PATH`, `LD_*`, `DYLD_*`, prefix `NPM_CONFIG_`, `PI_`, `GIT_CONFIG_`, dan `SWARMKIT_RUNS_DIR`); nama auth provider seperti `KENARI_API_KEY` tetap sah.

## Bukti yang harus dibaca reviewer

Lihat `docs/SPRINT-01.2-TEST-EVIDENCE.md` untuk angka aktual, reproduksi sebelum/sesudah, perintah proof, dan daftar skip. Ringkasnya:

- Suite penuh: exit 0, 137 tes, 131 lulus, 0 gagal, 6 skip, 22.218,6732 ms.
- Plan/demo/plan lokal: exit 0; plan lokal dan plan standar tidak membuat artefak run; demo membuat 4 attempt completed, 10 file, tanpa lock.
- Enam skip dihitung UNVERIFIED, bukan lulus: 14g, 10e, 10f, 18d, 18g, 15b.

## Batasan dan pemeriksaan yang belum dijalankan · UNVERIFIED

- Seluruh jalur khusus POSIX tidak dapat diverifikasi runtime pada host Windows ini: SIGKILL escalation (10e), escaped descendant pipe retention (10f), liveness grup POSIX (18d), PID reuse Linux (18g), shim Git POSIX (14g), dan pembuatan symlink (15b, EPERM). Perlu host Linux/POSIX untuk verifikasi penuh C1.
- Turunan yang menutup seluruh stdio tetap tidak terdeteksi.
- `cleanup` belum terkonfirmasi pada Windows tetap mempertahankan lock/sidecar; recovery memerlukan `--recover-lock` setelah operator memastikan tidak ada proses.
- Batas historis: state lama dengan result gagal `interrupted: true` tanpa `attempt.interrupted` tetap diterima; completed result tanpa `cleanup` tetap diterima; sebaliknya completed dengan cleanup belum terkonfirmasi ditolak.
- Kemampuan OS sandbox, ACL efektif, provider nyata, dan biaya tetap di luar cakupan.
- Penggunaan token provider: **UNKNOWN**.
- Durasi kerja agen: tidak terukur (**UNKNOWN**); penggunaan agen: Orchestrator langsung, tanpa subagen.

## Tindakan berikutnya

1. Codex melakukan review independen atas diff dan bukti Sprint 01.2.
2. Jalankan ulang `node --test` dan tiga perintah proof offline pada lingkungan review dengan `SWARMKIT_RUNS_DIR` sementara unik.
3. Bila tersedia, jalankan 10e, 10f, 18d, 18g, 14g, dan 15b pada host Linux/POSIX yang sesuai sebelum menyatakan C1 terverifikasi penuh.
