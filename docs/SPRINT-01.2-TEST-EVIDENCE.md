# Sprint 01.2 — Bukti pengujian

Status: **READY FOR CODEX REVIEW** dengan pemeriksaan POSIX-platform **UNVERIFIED**.

## Lingkungan

- OS: Windows (build 26300), `process.platform === 'win32'`.
- Node: v24.16.0.
- Tidak ada instalasi dependensi, tidak ada request provider, tidak ada kredensial nyata. Semua nilai environment dalam uji adalah sintetis.
- Setiap perintah memakai direktori `SWARMKIT_RUNS_DIR` sementara yang unik.
- `docs/reviews/*`, laporan Sprint 01.1, dan run historis tidak diubah.

## Baseline sebelum perubahan

Dari laporan Sprint 01.1: 129 tes, 124 lulus, 0 gagal, 5 dilewati, durasi 25.409 detik; verdict BLOCKED.

## Uji terarah selama implementasi

| Berkas uji | Hasil terukur |
|---|---|
| `test/config-state.test.mjs`, `test/environment.test.mjs` | 32 tes, 31 lulus, 0 gagal, 1 skip (14g), 2.792,2823 ms |
| `test/checkpoint.test.mjs` | 24 tes, 24 lulus, 0 gagal, 0 skip, 6.233,4158 ms |
| `test/remediation.test.mjs`, `test/config-state.test.mjs`, `test/environment.test.mjs`, `test/checkpoint.test.mjs` (gabungan lebih awal) | 62 tes, 61 lulus, 0 gagal, 1 skip, 7.219,8845 ms |
| `test/lock.test.mjs` | 25 tes, 23 lulus, 0 gagal, 2 skip (18d, 18g), 5.393,2117 ms |
| `test/execution.test.mjs` | 21 tes, 19 lulus, 0 gagal, 2 skip (10e, 10f), 21.147,6123 ms |
| `test/cli-integration.test.mjs`, `test/privacy-handoff.test.mjs` | 29 tes, 28 lulus, 0 gagal, 1 skip (15b), 12.565,7548 ms |

Tidak ada skip yang dihitung sebagai lulus.

## Suite penuh (dijalankan setelah semua perubahan terintegrasi)

Perintah: `SWARMKIT_RUNS_DIR=<temp-unik> node --test`

- Exit: 0
- Tes: **137**
- Lulus: **131**
- Gagal: **0**
- Dibatalkan: 0
- Dilewati: **6**
- Todo: 0
- Durasi: **22.174,4528 ms** (run final setelah penambahan validasi cleanup kontradiktif C3).

Suite penuh dijalankan empat kali setelah integrasi (22.173,833 ms; 22.218,6732 ms; 22.186,7869 ms; dan 22.174,4528 ms); seluruhnya menghasilkan 137/131/0/6.

### Enam skip aktual · UNVERIFIED

| Kasus | Alasan | Konsekuensi |
|---|---|---|
| 14g · `test/environment.test.mjs` | Shim shell Git POSIX tidak dapat dieksekusi dengan `shell:false` di Windows. | Isolasi objek environment tetap diuji oleh 14a/14e; eksekusi subprocess Git POSIX UNVERIFIED. |
| 10e · `test/execution.test.mjs` | Eskalasi SIGKILL grup POSIX tidak dapat diverifikasi di Windows. Fixture baru `tree-ignore-term` mengabaikan SIGTERM dengan lifetime 20000 ms; mensyaratkan metode `posix-process-group-sigkill` dan elapsed ≥ 4500 ms. | Jalur SIGTERM→SIGKILL POSIX UNVERIFIED. |
| 10f · `test/execution.test.mjs` | Semantik turunan POSIX escaped hanya berlaku POSIX. Fixture `descendant-escape-hold` keluar dari grup dan menahan pipe. | Konfirmasi cleanup negatif POSIX UNVERIFIED. |
| 18d · `test/lock.test.mjs` | Liveness `childPgid` hanya POSIX. | Penolakan grup proses hidup POSIX UNVERIFIED. |
| 18g · `test/lock.test.mjs` | Identitas PID melalui `/proc` hanya Linux. | PID reuse Linux UNVERIFIED. |
| 15b · `test/privacy-handoff.test.mjs` | Pembuatan symlink gagal `EPERM` pada akun/platform ini. | Penolakan symlink handoff UNVERIFIED di host ini. |

## Reproduksi temuan sebelum perubahan

Windows, Node v24.16.0, harness sementara:

- **C3**: create run demo 2 tugas, resume sekali (`launches` 1), ubah `results.architecture.interrupted=true` pada salinan terpisah dan ubah `cleanup` menjadi `attempted:true, confirmed:false, descendantsUnverified:true` pada salinan lain. Sebelum perbaikan: `status` exit 0, `report` exit 0, `resume` exit 0, `launches` naik 1→2, log attempt baru tercipta.
- **R1**: hanya sidecar `active.lock.cleanup-unconfirmed` dengan `version:1`, `runId` cocok, `hostname` lokal, `pid` proses mati, `childPid: String(process.pid)` (string PID hidup), `childPgid:null`. Sebelum perbaikan: `acquireLock(..., {recoverLock:true})` memperoleh lock baru. Sidecar `version:999` juga diterima.
- **S2**: `safeJsonParse('Xposition 12345678')` menghasilkan `Invalid spec JSON: at position 12345678`; `Xline 987 column 654` menghasilkan `at line 987 column 654`. Marker berasal dari isi input.
- **S4**: `validateConfig` menerima `authEnv: NODE_OPTIONS` dan `buildChildEnv` meneruskan nilai sintetis ke environment adapter.
- **C1**: pada host Windows, jalur POSIX tidak dapat direproduksi runtime; peninjauan statis dan uji regresi Windows 10c/10d/retensi lock digunakan. Kasus escaped descendant ditambahkan sebagai uji 10f (POSIX-only, skip di Windows).

## Reproduksi setelah perbaikan

- **C3**: `status`, `report`, `resume` masing-masing exit 1 dengan pesan kontradiksi (`interrupted` atau cleanup belum terkonfirmasi). State byte-identik, revisi dan launches tidak berubah, `active.lock` tidak tertinggal, `REPORT.md` tidak ditulis, tidak ada log/prompt attempt baru, adapter tidak dipanggil. Regresi: `C3 contradictory completed checkpoint is rejected by status, report and resume without mutation or launch` lulus; `C3 validateState rejects interrupted/cleanup contradictions and attempts after terminal success` lulus.
- **R1**: sidecar invalid/mismatch/live semuanya ditolak dan tidak ada lock baru; sidecar mandiri valid dan pasangan valid tetap dapat dipulihkan. Regresi: tiga tes R1 baru lulus.
- **S2**: `safeJsonParse` mengembalikan `Invalid spec JSON: (syntax error)` untuk ketiga bentuk payload; marker teks/angka/line/column tidak muncul di stderr/stdout maupun file persist. Regresi `S2 malformed config/spec/state/manifest JSON errors use fixed syntax-error text and never echo input markers or positions` lulus.
- **S4**: nama kontrol runtime seperti `NODE_OPTIONS`, `NODE_PATH`, `LD_PRELOAD`, `NPM_CONFIG_PREFIX`, `PI_*`, `GIT_CONFIG_COUNT`, serta varian case-insensitive yang diuji (`node_options`, `Node_Options`, `ld_preload`), ditolak; `KENARI_API_KEY` dan nama provider sah tetap diterima. Regresi S4 di config-state dan environment lulus.
- **C1 Windows**: 10c tetap gagal konservatif untuk descendant yang menahan pipe; 10d lolos; retensi lock dan recovery lulus. Perbaikan assertion kontradiktif 10c membuat cabang POSIX konsisten (method SIGKILL, confirmed true, ok true) dan cabang Windows confirmed false, ok false.

## Perintah proof

| Perintah | Exit | Hasil terukur |
|---|---:|---|
| `SWARMKIT_RUNS_DIR=<temp-unik> npm run plan` | 0 | JSON plan valid, tidak membuat file run (0 file) |
| `SWARMKIT_RUNS_DIR=<temp-unik> npm run demo` | 0 | Satu run demo `20261228100618-51f01843`, mode demo, launches 4, attempts 4, semua status completed, 10 file, tanpa `active.lock` |
| `SWARMKIT_RUNS_DIR=<temp-unik> node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json` | 0 | JSON plan valid, tidak membuat file run (0 file) |
| `SWARMKIT_RUNS_DIR=<temp-unik> node --test` | 0 | 137 tes, 131 lulus, 0 gagal, 6 skip, 22.218,6732 ms |

## Proses fixture dan pembersihan

Pemeriksaan `Get-CimInstance Win32_Process -Filter "Name='node.exe'"` setelah suite tidak menemukan proses fixture adapter/lock/helper SwarmKit yang tersisa; proses Node yang terlihat hanya komponen MCP/agen lingkungan. Semua direktori `SWARMKIT_RUNS_DIR` sementara yang dibuat untuk proof dihapus setelah verifikasi.

## Penggunaan agen dan biaya

- Agen: Orchestrator menjalankan implementasi langsung sebagai satu penulis (tidak ada subagen Backend, Architect, Docs, QA, Reviewer, atau Security yang dijalankan).
- Workflow: `SwarmBuild` (scope → build → handoff).
- Durasi kerja agen: tidak terukur (**UNKNOWN**).
- Provider token usage: **UNKNOWN** (tidak ada request provider yang dibuat).
