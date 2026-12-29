# Sprint 1 — Tinjauan kode independen

**BLOCKED · 27 Desember 2026**  
Pemeriksaan langsung terhadap snapshot lokal. Skill astra-code-review tidak ditemukan. Temuan berikut berasal dari inspeksi dan eksperimen offline. Tidak ada diff Git atau versi awal yang dapat membuktikan kapan cacat diperkenalkan. Lihat [verifikasi](SPRINT-01-VERIFY-DONE.md) untuk batas eksekusi.

## C1 · Tinggi — Turunan masih bekerja ketika run dapat dilanjutkan

**Terbukti pada runner Windows.** Di src/execution.mjs:335–356, setelah exit normal dan pipe tetap terbuka selama satu detik, runner menutup stream dan meneruskan kode exit. Baris 237–275 tidak mensyaratkan penghentian turunan. Di src/cli.mjs:345–363, 369–385, 391–394 kondisi retensi tidak terpenuhi bila cleanup tidak dicoba dan tidak ada timeout/interupsi. Akibat yang disimpulkan dari kode adalah status completed dan pelepasan lock meski turunan mungkin masih menulis ke workspace. README menyebut perilaku ini. Risikonya tetap tinggi untuk eksekusi berurutan.

**Reproduksi aman.** Panggil runProcess dengan konfigurasi default, ganti adapter dengan process.execPath dan argumen -e. Parent Node membuat child Node yang hanya menjalankan setTimeout selama 3500 ms, detached true, windowsHide true, stdio [ignore, inherit, inherit]. Simpan PID child di fixture lalu parent exit 0. Periksa keberadaan PID dengan signal 0 saat promise selesai dan empat detik kemudian. Teramati 1119 ms, exit 0, ok true, attempted false, confirmed false, PID hidup lalu mati. Kontrol tanpa detached selesai 115 ms dan PID sudah mati. Tes 10c (test/execution.test.mjs:262–284) justru mewajibkan sukses. Lock live tidak diuji langsung.

**Koreksi.** Beri hasil khusus saat pipe tidak menutup. Blokir kelanjutan, simpan cleanupUnconfirmed secara tahan gagal dan tahan lock sampai verifikasi operator. Uji status, lock dan penolakan resume dengan turunan berumur terbatas. Ini belum menjamin deteksi turunan yang menutup semua pipe.

## C2 · Tinggi — Penulis yang kehilangan lock masih menyimpan checkpoint

**Inspeksi statis.** src/cli.mjs:160–165, 342–385 mengubah flag dan mencetak peringatan, kemudian memanggil saveState tanpa memeriksa otoritas penulis. src/lock.mjs:242–267, 306–328 membandingkan token sebelum penggantian atau unlink, dengan jeda antaroperasi. Publikasi hard link dan guard reclaim di baris 132–239 tidak melindungi penulisan state oleh pemilik lama.

**Reproduksi yang tersedia.** Telusuri test/cli-integration.test.mjs:551–akhir dan mode drop-lock di test/.fixtures/adapter.mjs. Fixture menghapus lock setelah childPid tercatat, lalu tes meminta exit 0, completed dan lock hilang. Kasus ini tidak dieksekusi karena membuat repositori Git. Bila proses kedua mengambil lock sebelum saveState pertama, hasilnya berpotensi tertimpa. Tumpang tindih aktual belum terbukti.

**Koreksi.** Saat kepemilikan hilang, tolak finalisasi, kembalikan gagal dan pertahankan bukti terpisah. Serialisasikan penggantian pemilik dan commit state dengan pemeriksaan token serta revisi di dalam bagian kritis yang sama. Tes dua penulis harus membuktikan pemilik lama tidak bisa menulis atau melepas lock baru.

## C3 · Tinggi — Status selesai tanpa bukti peluncuran

**Terbukti.** src/config.mjs:178–204, 235–245, 277–306 memvalidasi bentuk tetapi tidak mencocokkan hasil dengan attempt terakhir. src/checkpoint.mjs:6, 217–234 tidak memasukkan hasil dalam digest. src/cli.mjs:96, 200–217 mempercayai status itu.

Buat fixture demo schema 1 dari spec default dengan writeManifest dan saveState, launches 0, attempts kosong, semua pending. Ubah hanya results.architecture menjadi {"status":"completed"} dan muat ulang. Probe juga menambahkan log sintetis untuk S3. loadState menerima data dan report mencetak completed pada launches 0. Implementasi akan memilih implementation sebagai tugas berikutnya. Cacat ini memerlukan state rusak atau penulis lokal. Tidak ada bukti manipulasi run nyata.

**Koreksi.** Cocokkan status, taskId, nomor, file dan hasil akhir dengan attempt terakhir. Wajibkan dependensi selesai lebih dulu dan tolak completed tanpa bukti sukses. Uji juga running ganda dan riwayat yang bertentangan. Pisahkan kompatibilitas legacy.

## C4 · Sedang — Crash sebelum penyimpanan state mengunci retry

src/cli.mjs:222–223, 264–320 membuat bukti eksklusif sebelum saveState. Catch tidak berjalan saat proses mati mendadak. Dalam fixture pending yang bersih buat architecture-attempt-1.prompt.txt, lalu jalankan resume --id probe --retry dua kali lewat main. Kedua panggilan melempar “Attempt prompt file already exists”, launches tetap 0. Ini simulasi keadaan setelah crash. Penolakan menimpa bukti sudah tepat. Tambahkan tahap reservasi atau prosedur pemulihan yang mengarsipkan bukti yatim setelah pemeriksaan pemilik. Uji pemutusan di setiap batas tulis termasuk handoff.

## C5 · Sedang — Batas waktu dan pembersihan tes Windows

- src/execution.mjs:123–149, 173–215 memanggil taskkill sinkron dengan timeout 5 detik sebelum memulai timer 6 detik. Eskalasi dapat memblokir lagi. Klaim README mengenai deadline + 6 detik tidak dijamin. Untuk menguji, gunakan pengganti terminator lambat terkontrol dan ukur waktu monoton. Overshoot tersebut belum direproduksi. Probe aktual dengan timeout 1 detik selesai 1115 ms, timedOut true, SIGKILL, taskkill exit 1 dan confirmed false. Gunakan tenggat absolut serta terminasi asinkron.
- test/.fixtures/helpers.mjs:169–176 mengabaikan status taskkill. test/lock.test.mjs:114–128 gagal di baris 127 saat menunggu PID hilang. Pemeriksaan penolakan reclaim sebelumnya berhasil. Tes 10c/10d meninggalkan dua turunan di lingkungan ini. Gunakan fixture dengan batas umur mandiri, simpan handle, periksa hasil terminasi dan tunggu close. Jangan mengandalkan nomor PID lama. Lihat bukti 18c di laporan verifikasi.

## Kontrol dan kualitas tes

Pengurutan DAG, batas launch, stdin, path Unicode, shell:false, output berlebih, heartbeat dan dua race lock lulus pada subset. Uji race memakai tiga worker dan interval waktu, sehingga hanya membuktikan interleaving yang teramati (test/lock.test.mjs:219–294). Belum ada bukti interupsi CLI menyeluruh, crash saat spawn sebelum pencatatan PID, atau penanganan kegagalan menulis cleanupUnconfirmed (src/cli.mjs:333–337, 350–353). Uji injeksi kegagalan I/O dan sinyal diperlukan sebelum menerima jaminan pemulihan. Tidak ada perbaikan yang diterapkan.
