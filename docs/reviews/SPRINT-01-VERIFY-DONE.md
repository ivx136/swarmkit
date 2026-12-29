# Sprint 1 — Verifikasi penerimaan

**BLOCKED · 27 Desember 2026**  
Skill astra-verify-done tidak ditemukan. Bukti berikut diperoleh langsung. Catatan Sprint 0 dan Sprint 1 tetap diperlakukan sebagai klaim historis.

## Metode dan batas

Diperiksa AGENTS.md, README.md, docs/ROADMAP.md, ARCHITECTURE, SECURITY, HANDOFF, kedua laporan sprint, prompts, package.json, .gitignore, config dan contoh publik, tujuh modul src, definisi tes dalam tujuh berkas dan fixture terkait. Dasar penerimaan adalah empat butir Sprint 1 di roadmap serta prompt PI-SPRINT-01. Tidak ditemukan daftar mandiri 22 kriteria yang dapat membuktikan klaim pemetaan lengkap. Tidak ada verifikasi cabang implementasi, atribusi kontribusi model, durasi agen, penggunaan atau biaya.

Runtime menunjukkan Node v24.16.0, win32, versi OS 10.0 build 26300. Label Windows 11 berasal dari laporan lama. Node 20 dan sistem POSIX tidak dijalankan. Salinan sementara memakai src, package.json, examples, swarmkit.config.json, HOME, USERPROFILE, TEMP, TMP, cache npm dan SWARMKIT_RUNS_DIR terisolasi, npm offline dan PATH terbatas ke Node dan System32. Tidak menyalin swarmkit.local.json atau .swarmkit. Tidak ada pembacaan run historis atau perbandingan hash historis.

Skrip package.json untuk plan dan demo langsung memanggil CLI, tanpa hook tambahan. Jalur plan berhenti sebelum pembuatan run. run --demo memilih mockTask di src/cli.mjs:113–127, 322–327. Semua proses uji menggunakan fixture lokal. Tidak dilakukan audit paket jaringan.

## Hasil aktual

| Perintah dan cakupan | Exit | Bukti |
|---|---:|---|
| node --test pada seluruh checkout | N/A | Tidak dijalankan. Fixture melakukan init dan commit. |
| node --test pada salinan berisi tiga berkas tes dan test/.fixtures | 1 | 51 tes, 46 lulus, 1 gagal, 4 skip, 0 cancelled, 0 todo. 133721,3137 ms termasuk intervensi pembersihan. |
| npm run plan | 0 | JSON berhasil diparse. Urutan architecture → implementation → qa → review. Timeout 600 detik, maksimum 8 launch, output 262144 byte. Direktori run belum ada setelah perintah. |
| npm run demo | 0 | Satu run demo, empat tugas completed dan empat launch dari batas delapan. |
| Inspeksi Node melalui stdin dengan --input-type=module | 0 | loadState berhasil, empat attempt completed, sepuluh berkas, seluruh log memuat OFFLINE MOCK, semua prompt memuat Goal, active.lock tidak ada. |
| Probe sintetis dalam laporan kode dan keamanan | 0 untuk harness | Hasil negatif yang disengaja termasuk parser exit 1, taskkill exit 1, timeout exitCode null dan dua penolakan retry. |

**Reproduksi subset.** Buat direktori temporer baru dengan salinan publik di atas. Di test sertakan hanya config-state.test.mjs (17), execution.test.mjs (18), lock.test.mjs (16) serta .fixtures. Jalankan node --test dari akar salinan. Siapkan pengawasan proses fixture karena risiko cleanup C5. Jangan menjalankan seluruh suite dengan larangan Git ini.

Inventaris statis menunjukkan 103 deklarasi test tingkat atas. Sebanyak 52 tidak disertakan dari checkpoint (19), cli-integration (14), environment (8) dan privacy-handoff (11). Keempat berkas memuat jalur Git, meski sebagian tes individual aman. **52 ini tidak dihitung sebagai skip atau lulus.** test/.fixtures/helpers.mjs:104–125 memanggil init, add, commit dan checkout. test/cli-integration.test.mjs:156–160, 539–543 juga membuat repositori dan commit langsung. Peninjauan izin otomatis menolak percobaan dengan filter nama karena risiko menjalankan fixture Git. Tidak ada exit Node untuk upaya yang ditolak. Tidak ada init, commit atau push.

**Baseline historis 103 / 98 lulus / 0 gagal / 5 skip belum berhasil diverifikasi.** Perbedaan cakupan dan lingkungan menghalangi perbandingan regresi langsung.

## Investigasi kegagalan 18c

test/lock.test.mjs:114–128 mencapai pemeriksaan akhir baris 127. Setelah killPid, waitFor selama 3000 ms menghasilkan false saat tes mengharapkan true. Penolakan lock saat child masih hidup sudah berhasil. Dua probe pada proses Node sintetis berumur tiga detik memakai taskkill /PID <pid> /T /F melalui nama biasa dan path System32. Keduanya exit 1 dengan Access denied. Helper di test/.fixtures/helpers.mjs:169–176 membuang hasilnya. Ini bukti masalah cleanup di lingkungan audit, bukan bukti kegagalan deteksi stale lock.

Runner belum selesai setelah assertion. Dua turunan 10c/10d diidentifikasi dari berkas PID, executable dan waktu mulai. Satu child worker tes diidentifikasi dari rantai parent PID dan waktu mulai. Ketiganya dihentikan secara terarah dan dikonfirmasi keluar sebelum pembersihan direktori. Node kemudian melaporkan exit 1. Pengujian kontrol dengan turunan terbatas waktu di C1 tidak memerlukan penghentian manual. Jangan gunakan durasi subset sebagai benchmark.

## Lima skip baseline

| Kasus dan lokasi tes | Bukti independen | Dampak dan verifikasi tersisa |
|---|---|---|
| 14g · environment:148–188 | Di luar subset. Guard Windows melewati shim shell POSIX. | Penting untuk batas auth. Pemeriksaan objek env menemukan S1. Belum ada observasi env subprocess Git. Perlu probe executable Windows tanpa shell dan tes POSIX. |
| 10e · execution:312–331 | Skip aktual win32. | Eskalasi grup POSIX belum terbukti. Fixture hold-pipes tidak mengabaikan SIGTERM dan regex menerima kedua sinyal. Bahkan lulus belum membuktikan SIGKILL. Uji child yang mengabaikan TERM dan periksa metode KILL serta hilangnya grup. |
| 18d · lock:130–149 | Skip aktual win32. | Belum terbukti bahwa grup yang hidup memblokir reclaim saat pemilik mati. Uji di POSIX. Windows memakai logika berbeda. |
| 18g · lock:176–194 | Skip aktual win32. | Identitas proses memakai /proc di Linux. Uji identitas berbeda dan /proc tak tersedia. Windows cenderung menahan lock jika PID dipakai ulang. |
| 15b · privacy-handoff:73–85 | Di luar subset. Probe fs.symlinkSync pada dua path temporer menghasilkan EPERM. | readHandoff tidak tercapai. Tes melewati semua error pembuatan link. Bedakan error tak terduga dan uji penolakan serta pergantian link pada host berizin. |

Skip aktual keempat adalah config-state:286–akhir karena konfigurasi privat sengaja tidak disalin. Tes 10d lulus dan secara eksplisit mengharapkan turunan tetap hidup di Windows. Kelima skip lama menutupi celah bukti penting. Tidak ada dasar menyatakan lima cacat telah terbukti.

## Rekonsiliasi penerimaan

| Kriteria roadmap | Status | Dasar |
|---|---|---|
| Urutan dependensi, delapan peran, eksekusi berurutan | Sebagian | Delapan role di config, validasi DAG dan urutan plan teruji, demo berurutan. C1 memungkinkan proses bertumpang tindih. |
| Satu tugas live per izin dan resume checkpoint | Terhalang | Jalur normal memanggil advance sekali. Pemeriksaan mode sebelum lock, C2–C4 dan tidak adanya tes integrasi penuh mencegah persetujuan. |
| Status proses, laporan dan review manual | Sebagian | Ringkasan demo meminta review, tes prompt/report lulus. C3 menunjukkan completed palsu. Review manusia/Codex tetap wajib dan tidak dipaksakan oleh bukti keluar proses. |
| Adapter Windows dan penanganan error | Sebagian | Unicode, spasi, stdin, argv, executable hilang, exit nonnol, timeout dan cap diuji. C5, 18c serta Pi asli belum terselesaikan. |

Prompt PI-SPRINT-01 meminta diagnosis, usulan, implementasi terbatas pada cabang khusus, smoke test dan handoff. Dokumen mencatat diagnosis dan handoff. Persetujuan, riwayat cabang dan cakupan perubahan asli tidak dapat diverifikasi dari snapshot. Core tidak mendeklarasikan dependensi tambahan.

| Klaim Sprint 0 → 1 | Evaluasi |
|---|---|
| F1 timeout dan F4 lock | Sebagian. 10, 10b–d dan race lolos, namun C1, C2, C5 dan 18c tetap terbuka. |
| F2 environment | Sebagian. Variabel umum di luar daftar dibuang, ada pengecualian S1. |
| F3 transport | stdin, Unicode dan batas prompt lolos lokal. Pi stdin belum diuji. |
| F5 checkpoint | Validasi bentuk dan manifest tersedia. C3–C4 membatasi pemulihan. |
| F6 durability | fsync file dan rename ada. Directory fsync Windows dilewati di src/checkpoint.mjs:44–58. Power loss belum diuji. |
| F7 privasi | Output pendahulu tidak otomatis diteruskan. S2–S3 dan keterbatasan redaksi tersisa. |
| F8 ACL | Keterbatasan didokumentasikan. Privasi NTFS aktual tidak diverifikasi. |
| F9 interpolasi | Contoh memuat $KENARI_API_KEY. Interpretasi Pi dan autentikasi belum diverifikasi. |
| F10 dokumen dan tes | Suite tersedia, perilaku cap terbukti. Batas waktu README perlu dikoreksi. |

Tidak ada provider live, instalasi, perbaikan aplikasi atau Sprint 2. Verifikasi penuh memerlukan fixture yang mematuhi larangan Git atau perubahan izin eksplisit untuk repositori sementara.
