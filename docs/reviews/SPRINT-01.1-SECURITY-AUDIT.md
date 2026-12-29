# Sprint 01.1 — Audit keamanan defensif

**BLOCKED.** Risiko utama menyangkut kepercayaan terhadap checkpoint dan pemulihan proses. Bukti berikut memakai masukan sintetis. Tidak ada klaim bahwa kredensial nyata bocor atau artefak lama dimanipulasi.

## R1 · OPEN · Tinggi bersyarat — Metadata pemulihan ambigu diterima

**Terbukti pada Windows.** docs/SECURITY.md dan README menjanjikan penolakan bila identitas proses ambigu. src/lock.mjs:166–204 memeriksa host dan owner, tetapi hanya memeriksa liveness childPid/childPgid bila sudah berupa integer positif. Tipe salah diabaikan. Baris 348–362 mengizinkan pengambilan lock ketika hanya sidecar tersisa.

Reproduksi orkestrator dengan modul lock dan direktori sekali pakai, harness exit 0.

1. Ambil PID dari subprocess Node lokal yang sudah selesai. Buat hanya active.lock.cleanup-unconfirmed dengan version 1, runId yang sesuai, token sintetis, hostname lokal, pid bekas subprocess, childPid berupa String(process.pid) dari proses uji yang masih berjalan, childPgid null, createdAt dan reason.
2. Panggil acquireLock untuk ID sama. Tanpa recoverLock, permintaan ditolak. Dengan recoverLock true, lock baru diperoleh dan sidecar asli tak lagi berada di jalur pemblokir. Lepaskan lock fixture.
3. Peninjau keamanan juga memperoleh lock dengan versi 999 dan runId berbeda. Tidak ada agen sungguhan yang dijalankan. PID hidup menyimulasikan child yang seharusnya memblokir pemulihan.

Diperlukan metadata rusak dan permintaan pemulihan eksplisit. Bila benar ada turunan yang masih bekerja, run dapat bertumpang tindih. Validasi versi, runId, token, host dan tipe PID/grup sebelum perubahan filesystem. Cocokkan identitas dengan active.lock jika keduanya ada. Tolak data ambigu tanpa memindahkan berkas. Tambahkan kasus sidecar tunggal serta pasangan yang tidak cocok ke test/lock.test.mjs:544–594.

## S1 · RESOLVED · Tinggi semula — Pemisahan environment

src/env-allowlist.mjs:7–41 memisahkan daftar adapter dan Git serta mencadangkan nama proxy. src/config.mjs:78–86 dan src/environment.mjs:50–96 menolak benturan. Probe memakai sourceEnv sintetis berisi HTTPS_PROXY berkredensial, key uji dan rahasia lain. URL proxy serta rahasia lain tidak ada di kedua environment, key hanya ada pada adapter. hTtPs_prOxY, Path dan swarmkit_runs_dir ditolak saat validasi maupun pembentukan environment. Regresi test/environment.test.mjs:236–akhir dan test/config-state.test.mjs:305 lulus. Observasi langsung shim Git 14g tetap UNVERIFIED.

**S4 · OPEN · Rendah.** Probe fungsi menerima authEnv eksplisit NODE_OPTIONS dan meneruskan nilai sintetis. Tidak ada subprocess diluncurkan dengan nilai tersebut. Variabel ambient ini tetap dibuang secara default. Config adalah input operator tepercaya yang juga memilih executable. Pisahkan nama pengendali runtime dari nama auth atau dokumentasikan pengecualian terhadap klaim README.

## S2 · PARTIAL · Sedang — Cuplikan angka terbaca sebagai lokasi parser

src/config.mjs:30–40 mencari pola posisi di seluruh pesan SyntaxError, termasuk cuplikan input. Jalur ini dipakai src/cli.mjs:663–666,719–721 serta src/checkpoint.mjs:149,229. test/remediation.test.mjs:21–79 lulus untuk marker biasa.

| Isi spec cacat sintetis | Pesan teramati pada Node 24.16.0 |
|---|---|
| `{"name":SYNTH7}` | Invalid spec JSON: (syntax error) |
| `Xposition 12345678` | Invalid spec JSON: at position 12345678 |
| `Xline 987 column 654` | Invalid spec JSON: at line 987 column 654 |

Peninjau menjalankan node src/cli.mjs plan --spec FILE dengan exit 1. Orkestrator mengulang melalui safeJsonParse. Angka itu berasal dari isi satu baris pendek dan mustahil merupakan lokasi sebenarnya. Bukti terbatas pada digit setelah pola tertentu. Gunakan pesan sintaks tetap atau sumber lokasi terstruktur yang tidak bergantung pada cuplikan input. Uji keempat jalur parse.

## S3 · RESOLVED · Sedang semula — Metadata prompt

src/config.mjs:193–198,270–278,304–307,489–494 membatasi basename dan nama turunan. src/cli.mjs:73–97 hanya memuat referensi yang sesuai serta memberi label metadata tidak tepercaya. Probe dengan log berisi newline diikuti SYNTHETIC_INSTRUCTION tidak meneruskan marker ke prompt. test/config-state.test.mjs:330 dan test/remediation.test.mjs:175 lulus. Handoff tetap teks yang harus ditinjau manusia. Tidak ada pengujian kepatuhan model.

## A1 · RESOLVED · Tinggi semula — Pergantian mode setelah otorisasi

src/cli.mjs:200–217,261–277,631–645,703–714 memeriksa ID, mode, digest, revisi dan izin eksekusi setelah mengambil lock, sebelum Git atau adapter. Probe penggantian snapshot demo dengan fixture live valid ber-ID sama ditolak karena snapshot mismatch tanpa prompt atau lock tersisa. Dua regresi test/remediation.test.mjs:80,144 lulus. Pemeriksaan ini tidak mengautentikasi isi mutable yang telah dimodifikasi sebelum pembacaan pertama.

## Risiko lain yang tetap berlaku

[C3](SPRINT-01.1-CODE-REVIEW.md) menunjukkan metadata kontradiktif dapat mengizinkan kemajuan. Manifest lokal hanya mengikat field tetap. Redaksi src/privacy.mjs:11–44 bergantung pada nilai persis yang diketahui dengan panjang minimal empat karakter. shell:false tidak membatasi hak baca proses. Mode 0600/0700 tidak membuktikan ACL NTFS. Symlink, pertukaran path antara pemeriksaan dan pembukaan, serta turunan yang melepaskan stdio tetap memerlukan mitigasi operasional. Lihat [batas verifikasi](SPRINT-01.1-VERIFY-DONE.md).
