# Sprint 01.1 — Verifikasi independen

**BLOCKED untuk rilis.** Keempat perintah offline berhasil. Cakupan suite tidak mencakup semua varian yang ditemukan dalam probe tambahan.

## Metode

Tiga peninjau independen bekerja paralel untuk kode, keamanan dan bukti eksekusi. Orkestrator memeriksa ulang sumber, menguji checkpoint lewat CLI demo, mengulang parsing dan pemulihan sidecar, lalu merekonsiliasi hasil. Empat skill Astra yang diminta tidak ditemukan di katalog sesi atau pencarian lokal SKILL.md. Pemeriksaan langsung ini tidak membuktikan kepatuhan pada prosedur skill tersebut.

Acuan meliputi AGENTS.md, README, [roadmap](../ROADMAP.md), [keamanan](../SECURITY.md), [gate awal](SPRINT-01-RELEASE-GATE.md) beserta tiga lampirannya, [laporan](../SPRINT-01.1-REMEDIATION-REPORT.md), [matriks](../SPRINT-01.1-FINDINGS-MATRIX.md), [bukti terdahulu](../SPRINT-01.1-TEST-EVIDENCE.md) dan [handoff](../SPRINT-01.1-HANDOFF.md). Klaim hasil di dokumen itu dibandingkan dengan eksekusi baru.

Windows kernel 10.0.26300.0, Node v24.16.0. package.json mengarahkan plan dan demo ke src/cli.mjs tanpa hook instalasi. Peninjau menggunakan salinan sementara untuk suite, environment offline dan SWARMKIT_RUNS_DIR terpisah untuk setiap pemeriksaan. Konfigurasi lokal hanya diberikan kepada CLI untuk plan. Izin tambahan pengguna hanya mencakup commit sintetis fixture sementara di test/.fixtures/helpers.mjs:115–119 dan test/cli-integration.test.mjs:156–160,625–629. Tidak ada commit proyek, push, instalasi, penerbitan, Pi atau DeepSeek. Direktori verifikasi sementara dibersihkan. Tidak ada pembacaan isi atau verifikasi hash run historis.

## Bukti aktual

| Perintah | Exit | Observasi |
|---|---:|---|
| node --test | 0 | 129 tes, 124 lulus, 0 gagal, 5 skip, 0 cancelled, 0 todo, 25409,1339 ms |
| npm run plan | 0 | JSON valid, architecture → implementation → qa → review, batas 600 detik, 8 launch, 262144 byte, tanpa direktori run baru |
| npm run demo | 0 | Satu run demo, 4/8 launch, empat attempt completed, revision 9 dan 10 berkas |
| node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json | 0 | Path config absolut saat eksekusi. JSON hasil identik dengan plan standar. Tidak terbentuk direktori run |
| Inspeksi demo melalui loadState | 0 | Semua log memuat OFFLINE MOCK, prompt memuat Goal, active.lock tidak tertinggal |

Jumlah deklarasi statis sesuai dengan hasil runner. checkpoint 22, cli-integration 18, config-state 19, environment 11, execution 20, lock 22, privacy-handoff 11 dan remediation 6. Angka lulus dan skip sama dengan laporan remediasi. Durasi historis 25074,5714 ms tidak digunakan sebagai hasil baru.

## Bukti regresi

| Cakupan | Hasil teramati |
|---|---|
| C1 dan retensi lock | 10c lulus 1421,6527 ms, 10d lulus 7161,4443 ms, retensi dan recovery lulus 4721,5962 ms. Tes menunggu turunan mati sebelum recovery |
| C2 | Dua pemilik lintas proses lulus 531,0394 ms. Penolakan revisi lama dan penggantian lock juga lulus |
| C3 dan C4 | Tes inkonsistensi lama dan arsip bukti yatim lulus. Dua variasi baru C3 tetap diterima CLI |
| C5 dan fixture | 18c yang dulu gagal kini lulus 585,9256 ms. Terminator lambat lulus 7144,2106 ms dan terminator ditolak lulus 1141,523 ms. Durasi tes mencakup setup dan teardown |
| S1–S3 dan A1 | Regresi proxy, redaksi parser, nama artefak dan dua pergantian snapshot lulus. Probe angka S2 tidak tercakup |

## Lima skip aktual · UNVERIFIED

| Kasus | Penyebab dan konsekuensi |
|---|---|
| 14g · test/environment.test.mjs:148 | Shim shell Git POSIX dilewati di Windows. Uji objek environment memberi bukti parsial. Perlu probe executable Windows untuk mengamati subprocess Git |
| 10e · test/execution.test.mjs:328–346 | Eskalasi grup POSIX. Regex menerima TERM maupun KILL. Fixture 3000 ms dapat selesai sebelum eskalasi 5000 ms dan tidak mengaktifkan ignore-term. Gunakan turunan yang mengabaikan TERM, hidup lebih lama dari grace, lalu tuntut metode SIGKILL |
| 18d · test/lock.test.mjs:134 | Liveness childPgid memerlukan POSIX. Uji owner mati dengan grup tetap aktif di Linux |
| 18g · test/lock.test.mjs:180 | Identitas PID melalui /proc hanya di Linux. Belum ada bukti runtime untuk penggunaan ulang PID |
| 15b · test/privacy-handoff.test.mjs:73–85 | Pembuatan symlink menghasilkan EPERM sebelum readHandoff. Tes melewati semua error pembuatan link. Batasi skip pada kegagalan izin yang diketahui dan uji ulang pada host berizin |

Tidak ada skip yang dihitung lulus. Selain itu, assertion 10c di test/execution.test.mjs:277 bertentangan dengan cabang POSIX baris 288–290. Tes hijau di Windows tidak menyelesaikan masalah itu.

## Rekonsiliasi penerimaan

- **RESOLVED untuk alur demo standar.** Delapan peran tersedia di konfigurasi publik, DAG dan urutan teruji. Plan dan demo cocok.
- **PARTIAL untuk resume dan proses berurutan.** Pemeriksaan izin setelah lock lulus. [Probe C3](SPRINT-01.1-CODE-REVIEW.md) memperoleh exit 0 pada status dan resume dengan hasil kontradiktif, lalu log tugas kedua muncul. Kontrol negatif exit 1.
- **PARTIAL untuk status dan pemulihan.** CLI mengingatkan perlunya review, tetapi [R1](SPRINT-01.1-SECURITY-AUDIT.md) menerima metadata ambigu saat recovery eksplisit. Probe C3, R1 dan S2 di luar 129 tes. Exit 0 harness hanya berarti observasi berhasil dikumpulkan.
- **PARTIAL untuk kompatibilitas platform.** Pengujian Windows menggunakan adapter palsu. Node 20, POSIX, interupsi menyeluruh, ketahanan saat listrik terputus, ACL efektif, provider, autentikasi, token dan biaya tetap UNVERIFIED.

Persetujuan manusia/Codex tetap diperlukan sebelum integrasi. Tidak ada Sprint 02 yang dijalankan.
