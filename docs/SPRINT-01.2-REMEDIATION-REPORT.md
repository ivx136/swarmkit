# Sprint 01.2 — Laporan remediasi

Status akhir: **READY FOR CODEX REVIEW**

Lima temuan tersisa dari gate Sprint 01.1 diremediasi dengan perubahan terarah. Semua perilaku yang sudah diverifikasi sebelumnya dipertahankan, laporan review historis tidak diubah, dan tidak ada eksekusi provider langsung, akses kredensial nyata, instalasi dependensi, commit proyek, push, publikasi, atau pekerjaan Sprint 02.

## Ringkasan disposisi temuan

| ID | Tingkat | Status implementasi | Ringkasan perubahan |
|---|---|---|---|
| C3 | P0 | RESOLVED (Windows/offline) | Checkpoint menyimpan dan memvalidasi `interrupted` pada attempt, menolak `completed` dengan interupsi atau cleanup belum terkonfirmasi, menolak attempt setelah sukses terminal, memvalidasi dependensi dari riwayat attempt nyata, dan memvalidasi state kandidat sebelum persistensi. |
| R1 | P0 | RESOLVED (Windows/offline; POSIX liveness UNVERIFIED) | Pemulihan lock/sidecar memvalidasi versi, runId, token, tipe PID/grup, host, kecocokan identitas lock-sidecar, dan proses hidup sebelum mengubah filesystem. Penolakan menjaga bukti asli dan tidak menerbitkan lock baru. |
| C1 | P0 | PARTIAL — kode selesai; runtime POSIX UNVERIFIED | Konfirmasi cleanup POSIX kini mensyaratkan grup asal hilang **dan** pipe stdout/stderr tertutup, menangani turunan yang keluar dari grup sambil menahan pipe. Assertion 10c diperbaiki; 10e diperkuat mencapai SIGKILL; ditambah fixture/uji 10f untuk turunan escaped. Runtime POSIX tidak dapat dieksekusi pada host Windows ini. |
| S2 | P1 | RESOLVED (Windows/offline) | `safeJsonParse` memakai pesan tetap `(syntax error)` tanpa posisi/line-column yang berasal dari pesan parser. Uji malformed config, spec, state, dan manifest mencakup marker teks, angka menyerupai posisi, serta line/column sintetis. |
| S4 | P2 | RESOLVED (Windows/offline) | Validasi `authEnv` case-insensitive kini menolak nama variabel kontrol runtime termasuk `NODE_OPTIONS`, `NODE_*`, `LD_*`, `DYLD_*`, dan prefix `NPM_CONFIG_`, `PI_`, `GIT_CONFIG_`; nama auth provider yang sah tetap diterima. |

## Berkas terdampak dan perubahan minimal

- `src/config.mjs`
  - `safeJsonParse` hanya mengeluarkan label dan `(syntax error)` tetap.
  - Validasi state: `interrupted` dicocokkan antara result dan attempt (kompatibel untuk attempt lama yang tidak menyimpan field), menolak keputusan kontradiktif, menolak attempt setelah sukses terminal, memvalidasi dependensi terhadap riwayat attempt.
  - Menolak result `completed` yang ditandai interrupted atau memiliki cleanup belum terkonfirmasi (`attempted && !confirmed` atau `descendantsUnverified && !confirmed`), serta cleanup completed yang kontradiktif (`confirmed: true` tanpa `attempted: true` atau dengan `descendantsUnverified: true`).
- `src/checkpoint.mjs`
  - `saveState` dan `commitStateLockedInGuard` memvalidasi state kandidat sebelum menulis atau menaikkan revisi.
- `src/cli.mjs`
  - Attempt record menyimpan `interrupted` saat finalisasi; attempt running yang ditinggalkan di-retry ditandai `interrupted: false`.
- `src/lock.mjs`
  - Validasi metadata sidecar dikerjakan sebelum modifikasi filesystem; pemulihan menolak versi, runId, token, tipe PID/grup, host, ketidakcocokan lock-sidecar, dan proses hidup; sidecar mandiri maupun pasangan lock-sidecar ditangani; bukti asli dipertahankan saat penolakan.
- `src/execution.mjs`
  - Konfirmasi cleanup POSIX memakai grup asal hilang dan `closeSeen` (pipe warisan tertutup). Menambahkan penantian asinkron terbatas setelah SIGKILL; kegagalan konfirmasi menghasilkan `cleanup.confirmed: false`, `descendantsUnverified: true`, `ok: false`.
- `src/env-allowlist.mjs`
  - Menambah daftar nama kontrol runtime yang dicadangkan dan prefix runtime; pencocokan case-insensitive.
- `test/.fixtures/adapter.mjs`
  - Mode fixture terbatas waktu `descendant-escape-hold` dan `tree-ignore-term`.
- `test/checkpoint.test.mjs`, `test/lock.test.mjs`, `test/execution.test.mjs`, `test/remediation.test.mjs`, `test/config-state.test.mjs`, `test/environment.test.mjs`
  - Regresi baru untuk C3, R1, C1, S2, S4 serta penyesuaian assertion 10c.
- `README.md`, `docs/SECURITY.md`
  - Pembaruan minimal klaim perilaku agar sesuai implementasi baru. Laporan Sprint 01.1 dan seluruh `docs/reviews/*` tidak diubah.

## Bukti regresi

- Reproduksi sebelum perbaikan (Windows, Node v24.16.0):
  - C3: `status`, `report`, `resume` exit 0 pada result `completed` dengan `interrupted` true atau cleanup belum terkonfirmasi; `launches` naik dan log attempt baru tercipta.
  - R1: sidecar dengan `childPid` string PID hidup dan sidecar versi 999 diterima saat `recoverLock: true`.
  - S2: `Xposition 12345678` dan `Xline 987 column 654` menghasilkan pesan berisi angka/posisi dari input.
  - S4: `authEnv` `NODE_OPTIONS` diterima dan nilainya diteruskan ke env anak.
- Sesudah perbaikan:
  - C3: status/report/resume exit 1, state dan evidence tidak berubah, revisi dan launches tetap, tidak ada lock/report/log baru.
  - R1: seluruh variasi metadata invalid, mismatch, foreign host, tipe salah, dan proses hidup ditolak sambil mempertahankan byte lock/sidecar; sidecar valid mandiri/pasangan tetap dapat dipulihkan.
  - C1: uji Windows 10c/10d dan retensi lock lulus; uji POSIX 10e/10f ditambahkan dan ditandai UNVERIFIED pada host Windows.
  - S2: semua jalur parse mengeluarkan pesan tetap dan tidak memuat marker input pada stderr maupun file yang dipersist.
  - S4: varian nama kontrol runtime ditolak case-insensitive dan nama auth provider seperti `KENARI_API_KEY` tetap diterima.

Detail perintah, jumlah tes, skip, dan durasi ada di `docs/SPRINT-01.2-TEST-EVIDENCE.md`.

## Keterbatasan yang tersisa

- Runtime POSIX untuk C1 (SIGKILL escalation, pipe-close confirmation, escaped descendant) dan liveness grup POSIX (18d), PID reuse Linux (18g), shim Git POSIX (14g), serta symlink 15b tetap **UNVERIFIED** karena host hanya Windows.
- Turunan yang melepas seluruh stdio tetap tidak terdeteksi oleh pemeriksaan pipe/group.
- Metadata sidecar pada Windows dengan `childPgid` non-null ditolak karena tidak dapat diverifikasi.
- Kompatibilitas historis dipertahankan secara eksplisit: result gagal interrupted tanpa field `interrupted` pada attempt lama masih diterima; completed result tanpa field `cleanup` tetap diterima; completed result dengan cleanup belum terkonfirmasi ditolak.
- Mode file 0600/0700 tetap advisory pada Windows; ACL NTFS tidak diverifikasi.
- Provider token usage dan durasi pengembangan agen tidak terukur: **UNKNOWN**.
