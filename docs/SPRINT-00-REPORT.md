# Sprint 0 Report

Dokumen ini merangkum pelaksanaan Sprint 0 secara berbasis bukti. Seluruh fakta di bawah berasal dari hasil audit kode, verifikasi offline, dan catatan eksekusi yang tersedia. Tidak ada metrik, timestamp, hasil uji, atau pemeriksaan yang ditambahkan di luar bukti tersebut.

## Ringkasan

- Sprint 0 berjalan dalam empat fase (A–D) dengan lima sesi subagent.
- Phase A menjalankan Architect dan Reviewer secara paralel dari satu panggilan tool orkestrator yang sama.
- Phase B membuat konfigurasi lokal Windows `swarmkit.local.json`.
- Phase C menjalankan verifikasi offline dan demo; demo menghasilkan run ID `20261226214627-7eed30bd`.
- Phase D menulis laporan ini.
- Tidak ada perubahan pada source code atau konfigurasi default. Tidak ada Git init, instalasi dependency, push/publish, perubahan konfigurasi global Pi, ataupun eksekusi SwarmKit live.
- Repositori ini bukan Git repository; tidak ada `git init` yang dilakukan.

## Agen yang Diluncurkan

| Fase | Agent type | Task name | Session ID | Durasi | Catatan |
| --- | --- | --- | --- | --- | --- |
| A | Architect | Architecture Windows audit | 1 | 254 detik | Read-only; selesai sukses |
| A | Reviewer | Safety reliability review | 2 | 281 detik | Read-only; selesai sukses |
| B | Backend | Create local Windows config | 3 | 26 detik | Sole writer; selesai sukses |
| C | QA | Offline verification QA | 4 | 83 detik | Read-only verification plus authorized offline demo; selesai sukses |
| D | Docs | Write Sprint 00 report | 5 | 78 detik | Menulis laporan ini |

### Bukti eksekusi paralel Phase A

- Architect (session 1) dan Reviewer (session 2) dimulai dari panggilan tool orkestrator yang sama (concurrent batch).
- Architect selesai dalam 254 detik dan Reviewer selesai dalam 281 detik setelah mulai dari concurrent batch yang sama.
- Keduanya berjalan read-only dan selesai sukses.
- Timestamp clock mulai/selesai Phase A tidak tercatat; tidak diisi dengan nilai yang direka.
- Timestamp yang diamati untuk fase lain: Phase B mulai `2026-12-26T21:44:27Z`; QA mulai `2026-12-26T21:45:33Z`.

## File yang Berubah

| File | Status | Keterangan |
| --- | --- | --- |
| `swarmkit.local.json` | Dibuat | Salinan penuh `swarmkit.config.json` dengan provider `kenari`, model `deepseek-v4-1-flash-1214`, limits `timeoutSeconds=600` / `maxLaunches=8` / `maxOutputBytes=262144`, semua 8 role, flag `--print --no-session`; `adapter.command="C:\\Program Files\\nodejs\\node.exe"`, `adapter.args[0]="C:\\Users\\Lenovo\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js"`; `shell:false` sudah ada di `src/cli.mjs:118` dan tidak diubah. |
| `docs/SPRINT-00-REPORT.md` | Dibuat | Laporan ini. |
| `.swarmkit/runs/20261226214627-7eed30bd/` | Dibuat | Artefak runtime: `state.json`, empat log attempt task, dan prompt files. |

Tidak ada perubahan source atau config code. Hash SHA-256 `swarmkit.config.json`, `package.json`, `.gitignore`, `src/cli.mjs`, dan `examples/sprint-01.json` sama sebelum dan sesudah QA. `.gitignore` sudah memuat `swarmkit.local.json` di baris 10.

Run lama `20261226203847-69d19b41` tidak diperiksa dan tidak diubah.

## Hasil Verifikasi

| # | Perintah / Pemeriksaan | Exit code | Hasil |
| --- | --- | --- | --- |
| 1 | Validasi JSON dan config lokal | 0 | JSON valid; provider `kenari`; model `deepseek-v4-1-flash-1214`; `limits equal true`; `roles equal true` (8 key: architect, backend, frontend, data, qa, security, docs, reviewer); base args tail equals local args `slice(1)` = true. |
| 2 | Pemeriksaan path | — | `C:\Program Files\nodejs\node.exe` ada = true; entry Pi `C:\Users\Lenovo\AppData\Roaming\npm\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js` ada = true dan merupakan file. |
| 3 | `"C:/Program Files/nodejs/node.exe" "C:/Users/Lenovo/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" --version` | 0 | Output `1.12.0`. Hanya `--version`; tanpa prompt/provider/model. |
| 4 | `npm run plan` | 0 | JSON valid; 4 task berurutan: architecture, implementation, qa, review dengan dependency chain; limits 600/8/262144; name `Local coding workflow demonstration`. |
| 5 | `node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json` | 0 | Struktur, urutan, dan limits sama dengan plan default. |
| 6 | `npm run demo` | 0 | Run ID `20261226214627-7eed30bd`; semua 4 task completed (architecture/architect, implementation/backend, qa/qa, review/reviewer); launches 4/8. |
| 7 | Inspeksi run baru | — | `state.json` mode `"demo"`, tanpa workspace/branch/baseCommit; semua 4 task status `completed`, `exitCode 0`, `signal null`, `timedOut false`, `truncated false`, `error ""`, `ok true`, `elapsedMs 0`. Keempat log berisi `OFFLINE MOCK: <task> (<role>) — no model request, no files changed.` |

Catatan batas verifikasi demo:

- Config adapter pada state adalah default `"pi"`, tetapi pada mode demo `advance()` memanggil `mock()` dan tidak pernah memanggil `runProcess()`/adapter.
- Kesimpulan tidak ada request API live SwarmKit didasarkan pada mode demo, code path mock, isi log mock, dan `elapsedMs=0`. Tidak ada packet capture, sehingga bukti level jaringan tidak diklaim.
- Mode live/API tidak diuji.
- Tidak ada environment variable yang di-dump, file auth/credential yang dibaca, dependency yang diinstal, push/publish, ataupun model request yang dilakukan oleh QA/Backend/Orkestrator. Pi hanya dipanggil dengan `--version`.

## Isu Tersisa

Label **CONFIRMED** berarti terkonfirmasi dari inspeksi kode/dokumentasi yang tersedia; **UNVERIFIED** berarti belum diverifikasi.

| ID | Severity | Status | Bukti | Deskripsi dan tindakan |
| --- | --- | --- | --- | --- |
| F1 | HIGH | CONFIRMED | `src/cli.mjs:110-127` | Timeout bukan batas keras. `runProcess` hanya resolve saat child `close`/`error`; timeout hanya mengirim SIGTERM lalu SIGKILL ke direct child setelah 5 detik. Jika descendant menahan pipe stdout/stderr tetap terbuka, `close` bisa tidak pernah terpanggil sehingga proses menggantung melewati timeout sementara `active.lock` tetap ada. Perlu memaksa settle setelah kill dan mematikan process tree (Windows `taskkill /T /F`, POSIX process group) atau mekanisme pembatas lain. |
| F2 | HIGH | CONFIRMED | `src/cli.mjs:118` | Child mewarisi seluruh `process.env` karena `spawn` tidak memberi opsi `env`. Pi dan tool-nya dapat melihat API key provider serta credential tidak terkait di environment. Perlu allowlist env eksplisit (hanya variabel yang diperlukan plus auth provider) atau konfigurasi/dokumentasi yang terkontrol. |
| F3 | HIGH/MEDIUM | CONFIRMED (desain); kegagalan oversize persis UNVERIFIED | `src/cli.mjs:118`, `src/cli.mjs:114` | Prompt dikirim sebagai argv terakhir; preview dependency masing-masing hingga 6000 karakter. Risiko: batas panjang command line Windows (~32.767 karakter), truncation/gagal spawn, dan eksposur prompt di process listing. Perlu mengirim prompt via stdin atau file jika Pi mendukung, serta membatasi total ukuran prompt. |
| F4 | HIGH/MEDIUM | CONFIRMED | `src/cli.mjs:154`, `src/cli.mjs:182` | Crash/kill dapat meninggalkan child yatim dan `active.lock` basi. Lock dibuat di baris 154, hanya dihapus di `finally` baris 182, tanpa signal/exit handler, dan tanpa PID/timestamp. README meminta user menghapus lock manual; retry sebelum orphan selesai dapat menjalankan agen duplikat di workspace yang sama. Perlu mencatat PID/timestamp, menangani signal, memverifikasi liveness, dan identifikasi terminasi tree. |
| F5 | MEDIUM | CONFIRMED | `src/cli.mjs:200`, `src/cli.mjs:211` | Resume/advance tidak memvalidasi ulang `state.config` (`loadConfig` hanya di baris 200; snapshot disimpan di baris 211). State yang diedit/rusak dapat menghasilkan limits `NaN` (output hilang diam-diam, timeout 0ms). Launch cap tidak dapat disesuaikan untuk run yang sudah ada. Perlu validasi config state saat resume/advance dan dokumentasi atau override cap eksplisit; pertimbangkan menyimpan riwayat attempt. |
| F6 | MEDIUM | CONFIRMED | `src/cli.mjs:13-17` | `save()` memakai temp+rename tanpa `fsync`, sehingga durability saat power loss tidak terjamin. Perlu `fsync` temp dan direktori atau dokumentasikan keterbatasannya. |
| F7 | MEDIUM | CONFIRMED | `src/cli.mjs:88-89`, `src/cli.mjs:114`, `src/cli.mjs:211`, `src/cli.mjs:172` | Preview output task hingga 6000 karakter disimpan di `state.json` dan otomatis diteruskan ke prompt task berikutnya, berpotensi mengirim ulang output sensitif ke provider tanpa review manusia. Perlu review/redaction atau opsi opt-out konteks. |
| F8 | MEDIUM | CONFIRMED (batas platform) | README / mode file | Mode `0o600`/`0o700` di Windows bukan NTFS ACL ketat; privasi artefak `.swarmkit` bergantung pada ACL warisan. README perlu menyatakan hal ini. |
| F9 | UNVERIFIED | UNVERIFIED | `examples/kenari-provider.example.json` | Potensi cacat: `apiKey` bernilai `"KENARI_API_KEY"` tanpa `$` di depan. Architect melaporkan dokumentasi Pi 1.12.0 yang terpasang memperlakukan `apiKey` secara literal kecuali `$NAME`/`${NAME}` digunakan, yang dapat mengirim nama env var sebagai key literal. Reviewer tidak memverifikasi; konfigurasi auth aktual user sengaja tidak dibaca. Perlu dicek terhadap dokumentasi Pi terpasang dan perbaiki contoh hanya jika terkonfirmasi. |
| F10 | LOW / LIMITATIONS | CONFIRMED | `src/cli.mjs:107,114`; `package.json`; `README.md` | Truncation output cap menandai task failed meskipun exit 0, dan README menjelaskan output cap tetapi tidak menjelaskan perilaku status ini. README merujuk `github.com/badlogic/pi-mono` sementara paket terpasang `@earendil-works/pi` 1.12.0 (docs drift). Tidak ada automated test suite (`package.json` hanya berisi script plan/demo/swarm). Dokumentasi lama menyebut Node 20+, sedangkan paket Pi terpasang mendeklarasikan `node >=22.19.0`; Node v24.16.0 saat ini memenuhinya. |

Temuan tambahan Reviewer:

- Tidak ditemukan secret nyata pada file repo yang diperiksa.
- `.env.example` memiliki nilai kosong.
- `examples/kenari-provider.example.json` berisi nama env var, bukan key.
- Tidak ada `.env` di root.
- `.gitignore` yang ada mencakup `.swarmkit/`, `.env`, `.env.*`, `*.log`, `*.pem`, `*.key`, `models.json`, `swarmkit.local.json`.

Ringkasan isu berdasarkan tingkat: HIGH = F1, F2, F3, F4; MEDIUM = F5, F6, F7, F8; UNVERIFIED = F9; LOW/LIMITATIONS = F10.

## Rekomendasi Langkah Berikutnya

1. Jangan menjalankan eksekusi live sebelum risiko proses dan credential prioritas tinggi (F1–F4) ditangani.
2. Perbaiki F1–F4 dengan perubahan sempit dan test: batas keras timeout dan terminasi process tree, allowlist environment, pengiriman prompt via stdin/file dengan batas ukuran total, serta metadata lock (PID/timestamp), signal handler, verifikasi liveness, dan identifikasi terminasi tree.
3. Verifikasi F9 terhadap dokumentasi Pi yang terpasang; perbaiki example hanya jika terkonfirmasi.
4. Tambahkan automated test dependency-free untuk config, demo, fake adapter spawn, timeout, dan lock.
5. Perbarui README untuk dokumentasi yang drift dan batasan: perilaku status saat output cap tercapai, referensi paket Pi, persyaratan Node, serta batas ACL Windows (F8).
6. Setelah review manusia/Codex dan otorisasi eksplisit, uji mode live hanya terhadap Git clone/branch terpisah yang disposable, dan catat penggunaan dashboard provider yang nyata.
7. Karena repo bukan Git, setiap `git init`/commit/push di masa depan memerlukan persetujuan manusia eksplisit.

## Catatan Penutup

Laporan ini hanya didasarkan pada pemeriksaan dan hasil yang tercantum di atas. Tidak ada klaim bahwa exit code sukses membuktikan kebenaran fungsional; review manusia/Codex tetap diperlukan sebelum integrasi. Mode live/API belum diuji dan bukti level jaringan untuk mode demo tidak diklaim.
