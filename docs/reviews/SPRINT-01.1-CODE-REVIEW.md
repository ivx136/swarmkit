# Sprint 01.1 — Tinjauan kode independen

**BLOCKED.** C3 masih memungkinkan tugas lanjutan berjalan setelah checkpoint yang saling bertentangan diterima. Temuan ini direproduksi melalui CLI demo. Tidak ada bukti bahwa run historis terkena dampak.

Tinjauan membandingkan [temuan awal](SPRINT-01-CODE-REVIEW.md) dengan kode saat ini, [matriks remediasi](../SPRINT-01.1-FINDINGS-MATRIX.md) dan [pengujian independen](SPRINT-01.1-VERIFY-DONE.md). Nomor baris merujuk snapshot lokal. Status RESOLVED berlaku pada cacat awal dalam cakupan yang diuji.

## C3 · PARTIAL · Tinggi — Checkpoint kontradiktif masih mengizinkan kemajuan

src/config.mjs:365–443,459–518 kini memeriksa urutan, attempt terakhir dan keberhasilan. Namun daftar mirrorFields pada baris 453 tidak memuat interrupted. Pemeriksaan completed tidak membandingkan cleanup dengan syarat keberhasilan runner di src/execution.mjs:337–346. src/cli.mjs:558–568 juga tidak menyalin interrupted ke attempt. Saat resume, baris 283–297 memilih tugas berikutnya berdasarkan status.

**Reproduksi orkestrator, Node 24.16.0, harness exit 0**

1. Di direktori run sementara, buat fixture demo schemaVersion 1 dari konfigurasi dan spec publik. Gunakan writeManifest dan saveState dengan semua hasil pending, launches 0, attempts dan handoffs kosong. Jalankan node src/cli.mjs resume --id ID sekali untuk menyelesaikan architecture.
2. Buat dua kasus terpisah. Pada kasus pertama set results.architecture.interrupted menjadi true. Pada kasus kedua set cleanup hasil itu menjadi attempted true, confirmed false dan descendantsUnverified true. Pertahankan completed, ok true, riwayat attempt dan manifest awal. Tidak ada lock tersisa pada fixture.
3. Jalankan status --id ID dan resume --id ID melalui CLI yang sama. Pada kedua kasus isCleanupUnconfirmed menghasilkan true, tetapi **status dan resume masing-masing exit 0**, launches naik menjadi 2 dan implementation-attempt-2.log tercipta. Kontrol dengan riwayat dikosongkan dan launches 0 ditolak oleh keduanya dengan exit 1 tanpa log kedua.

Dua peninjau juga mereproduksi penerimaan status kontradiktif dalam memori. Peninjau kode menguji urutan A sukses #1, A gagal #2, B gagal #3 dengan B bergantung pada A. validateState menerima riwayat tersebut karena baris 378–405 mencari sembarang keberhasilan lama. Pemeriksaan dependensi akhir hanya diterapkan untuk hasil completed. Ini memerlukan korupsi atau modifikasi state mutable. Tidak ada bukti jalur normal menghasilkan state seperti ini.

**Perbaikan yang diperlukan.** Tolak completed dengan interupsi atau cleanup tidak pasti, simpan dan cocokkan interrupted secara kompatibel, larang attempt setelah sukses, validasi kandidat sebelum commit. Tambahkan regresi status/report/resume yang menuntut exit gagal, tanpa perubahan revision, launch atau bukti.

## C1 · PARTIAL · Tinggi — Penanganan turunan berbeda antarplatform

- **Windows RESOLVED untuk kasus awal.** src/execution.mjs:420–429 menetapkan descendantsUnverified dan error ketika pipe tertahan. Baris 337–346 menolak sukses. src/cli.mjs:475–528 mempertahankan lock, menulis sidecar dan bukti. test/execution.test.mjs:262–325 dan test/remediation.test.mjs:221–317 menguji runner, penolakan resume serta retry dengan recovery.
- **POSIX UNVERIFIED.** src/execution.mjs:99–123,432–455 memeriksa grup asal. Turunan yang membuat grup baru dan mempertahankan pipe dapat tetap hidup meski grup lama hilang. Ini inferensi kode. Fixture di test/.fixtures/adapter.mjs:77–87 hanya memakai detached pada Windows. Uji POSIX memakai turunan detached berumur terbatas, pantau PID sesudah parent exit 0 dan tolak sukses bila pemegang pipe belum terverifikasi.
- **Kesenjangan tes terkonfirmasi secara statis.** test/execution.test.mjs:277 menuntut confirmed false sebelum percabangan platform, sehingga cabang POSIX confirmed true di 288–290 tidak bisa lulus. Batasi assertion itu ke Windows. Turunan yang menutup seluruh stdio tetap tidak terdeteksi.

## C2 · RESOLVED · Tinggi semula — Kepemilikan penulis

src/guard.mjs:22–45 memakai mutex direktori dengan waktu tunggu terbatas. src/checkpoint.mjs:271–329 memeriksa token, runId dan revisi di dalam guard sebelum rename. src/cli.mjs:349–400,457–473,530–547,569–592 menolak finalisasi setelah kehilangan lock. test/lock.test.mjs:415–543,594 dan test/cli-integration.test.mjs:637 menguji pemilik lama, dua proses, revisi dan retry. Ini melindungi penulis yang mengikuti protokol. Penulis dengan akses bebas ke kedua berkas tetap di luar jaminan. Guard yang tertinggal memerlukan verifikasi manual.

## C4 · RESOLVED · Sedang semula — Bukti yatim

src/checkpoint.mjs:335–392 menghimpun referensi, menolak objek nonreguler dan mengarsipkan kandidat yatim. src/cli.mjs:349–400 memakai guard dan penulisan eksklusif. test/cli-integration.test.mjs:315–417 mencakup prompt, log, handoff, direktori dan bukti lama. Ulangi dengan membuat prompt attempt pertama sebelum resume. Arsip harus identik dan attempt tetap dapat berjalan. Ketahanan saat kehilangan daya serta pertukaran symlink serentak belum dibuktikan.

## C5 · RESOLVED · Sedang semula — Terminasi Windows dan fixture

src/execution.mjs:136–179,237–275,306–311 menjalankan taskkill asinkron, menghitung deadline monotonik dari awal terminasi, menangani kegagalan dan membersihkan helper. test/execution.test.mjs:349–397 menyimulasikan terminator lambat dan ditolak. test/lock.test.mjs:115–132 serta test/.fixtures/helpers.mjs:169–198 membatasi umur fixture dan memeriksa kematian PID. Batas enam detik berlaku sejak terminasi dimulai. Operasi sinkron seperti menunggu guard dapat menunda callback timer. Tes 10b dapat mengamati kematian alami karena fixture berakhir sendiri setelah 2500 ms. Itu tidak membuktikan taskkill berhasil membunuh seluruh pohon.

## R1 · OPEN · Tinggi bersyarat — Pemulihan sidecar

Peninjau keamanan dan orkestrator memperoleh lock baru dari sidecar dengan childPid bertipe string yang merujuk proses hidup saat recoverLock diaktifkan. Lihat [reproduksi R1](SPRINT-01.1-SECURITY-AUDIT.md). Penolakan tanpa flag tetap berfungsi. Perlu validasi penuh sebelum mengarsipkan bukti atau menerbitkan lock baru.
