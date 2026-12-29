# Sprint 1 — Audit keamanan independen

**BLOCKED · 27 Desember 2026**  
Skill astra-security tidak tersedia di lokasi yang diperiksa. Audit langsung memakai kode lokal dan data sintetis. Tidak ada pengujian dengan kredensial pengguna, penyedia, koneksi proxy atau target produksi. Temuan terkonfirmasi menunjukkan kemampuan dalam kondisi di bawah ini. Tidak ada insiden kebocoran nyata yang dibuktikan.

## Batas kepercayaan

Operator memilih config, executable, spec, workspace dan handoff. Adapter berjalan dengan hak akun lokal. Anggap output, isi target dan checkpoint yang dapat ditulis proses lain sebagai data tidak tepercaya. Pihak yang dapat menulis ke direktori run dapat mengubah bukti. Hash lokal mendeteksi perbedaan terhadap manifest yang tetap tepercaya. Tidak ada akar kepercayaan eksternal. Lock berlaku per run, sehingga dua ID berbeda tidak saling melindungi pada workspace yang sama.

## Temuan terkonfirmasi

### S1 · Tinggi bila proxy menyimpan kredensial — Nilai proxy dapat terekam utuh

src/environment.mjs:8–17, 32–76, 80–88 meneruskan variabel proxy ke environment dasar. collectSecretValues hanya mengambil satu nilai auth. src/execution.mjs:250–266 menyimpan keluaran setelah redaksi tersebut. Dokumentasi menyebut penerusan proxy dan redaksi terbatas. Kombinasinya memungkinkan data autentikasi tambahan masuk ke artefak.

**Reproduksi.** Buat sourceEnv berisi HTTPS_PROXY berupa URL dengan user dan sandi sintetis pada proxy.invalid, serta KENARI_API_KEY sintetis. Atur adapter Node lokal, authEnv KENARI_API_KEY. Bentuk env dengan buildChildEnv dan redactor dengan createRedactor(collectSecretValues(...)). Jalankan runProcess dengan skrip yang mencetak dua nilai ke stdout. Exit 0, pencarian URL lengkap di log bernilai true dan pencarian key bernilai false. Tidak ada koneksi jaringan. Paparan memerlukan proxy berisi rahasia serta keluaran yang mencetaknya. Dampak meningkat jika log terbaca akun lain.

**Varian terkonfirmasi pada fungsi.** validateConfig menerima authEnv bernama HTTPS_PROXY (src/config.mjs:47–51). Dengan nilai sintetis, buildBaseEnv dan buildChildEnv dengan includeAuth false tetap memuat nilai itu. Variabel AMBIENT_SECRET terpisah dibuang. git() memakai buildBaseEnv. Klaim Git selalu bebas nilai auth terlalu luas. Tidak ada subprocess Git yang diuji, dan tidak ada bukti key default diteruskan ke Git.

**Koreksi.** Pisahkan allowlist Git lokal dari adapter, kecualikan proxy secara default, tolak benturan nama auth dengan variabel dasar termasuk perbedaan kapitalisasi Windows. Jika proxy diwajibkan, batasi secara eksplisit dan lindungi data autentikasinya. Uji echo dan ketiadaan kredensial pada kedua jalur.

### S2 · Sedang — Kesalahan parser membuka potongan masukan

src/cli.mjs:21–23, 436–437, 480–484 mencetak pesan parser mentah. src/checkpoint.mjs:145–150, 225–230 juga menyertakan pesan parser. Reproduksi pada Node 24.16.0 dengan KENARI_API_KEY sintetis SYNTH7 dan berkas spec cacat berisi `{"name":SYNTH7}`. Jalankan node src/cli.mjs plan --spec bad.json. Exit 1, stderr berisi penanda lengkap. Bentuk JSON cacat lain hanya mencetak posisi. Syarat paparan adalah nilai sudah terdapat pada masukan yang gagal diparse. Hal ini telah disebut di README. Laporkan jenis berkas dan posisi aman saja, uji stderr plan, status dan resume dengan penanda sintetis.

### S3 · Sedang — Metadata log dapat menambahkan baris ke prompt

src/config.mjs:158–162, 189 membatasi separator path tetapi menerima newline. src/cli.mjs:63–86 menyalin nama log mentah. Dalam fixture C3 gunakan log `a\nSYNTHETIC_INSTRUCTION` dengan newline aktual pada nilai string. loadState menerima dan buildPrompt untuk implementation memuat penanda pada baris baru. Ini memerlukan perubahan checkpoint oleh penulis lokal. Penyisipan teks terbukti, kepatuhan model terhadap teks itu tidak diuji. Turunkan nama log dari taskId dan attempt, cocokkan tepat saat load, tolak karakter kontrol dan pisahkan metadata dari instruksi. Pertahankan pembatasan alat di luar prompt.

### C3 · Tinggi — Integritas keputusan melanjutkan tugas

Lihat [bukti completed tanpa peluncuran](SPRINT-01-CODE-REVIEW.md). Manifest melindungi kumpulan field tetap, sedangkan pemeriksaan jumlah attempt tidak mengikat status tugas ke hasil proses. Validasi konsistensi lintas record diperlukan sekalipun operator mempercayai penyimpanan lokal. Seseorang yang menguasai kedua berkas tetap dapat mengganti keduanya. Jangan menganggap digest lokal sebagai autentikasi asal.

## Risiko dari inspeksi, belum dibuktikan saat runtime

- **Tinggi dengan penulis lokal bersamaan.** src/cli.mjs:414–419 memeriksa --execute terhadap snapshot pertama. advance mengabaikan initialState dan memuat ulang pada 146–151, 192–196. Bila pasangan state dan manifest demo diganti dengan pasangan live valid untuk ID sama di sela pembacaan, mode baru tidak diperiksa ulang terhadap izin. Ini mensyaratkan akses tulis, workspace dan auth yang lolos preflight. Tidak dilakukan pertukaran live. Uji dengan stub tanpa spawn. Ikat izin eksplisit, mode dan identitas snapshot ke pembacaan di bawah lock sebelum Git atau adapter. Demikian pula lindungi loop demo di 473–476.
- **Sedang.** ID dan basename menolak traversal umum (src/config.mjs:3, 158–162, src/cli.mjs:56–60). Parent directory berupa junction, pertukaran path antara lstat dan open di Windows serta penggantian sebelum readFileSync di src/checkpoint.mjs:188–210 belum diuji. src/privacy.mjs:57–98 memeriksa regular file, ukuran dan fstat, dengan O_NOFOLLOW hanya pada platform pendukung. Batasi direktori tepercaya dan verifikasi identitas objek yang dibuka. Pembuatan symlink uji gagal EPERM.
- **Sedang.** Config mengendalikan command dan argv. shell:false mencegah interpretasi metakarakter oleh shell tetapi executable, PATH, HOME dan konfigurasi lokal tetap dipercaya. Tinjau executable absolut, jalankan dalam akun terbatas dan batasi alat serta jaringan. Tidak ada klaim eksekusi perintah lewat metakarakter.
- **Sedang.** Handoff berlabel data tidak tepercaya, dibatasi ukuran dan eksplisit. Penanda teks dapat ditiru. Tidak ada pengujian respons model. Pertahankan persetujuan manusia, jangan berikan kewenangan melalui hasil task.

## Batas terdokumentasi

Mode 0600/0700 tidak membuktikan ACL NTFS. ACL efektif tidak diaudit. Redaksi src/privacy.mjs:11–44 mengabaikan nilai di bawah empat karakter dan tidak menjamin nilai tertransformasi. Argumen fallback argv dapat terlihat pada daftar proses. Direktori run privat, izin minimum dan review manusia tetap diperlukan. Hasil timeout, orphan dan hilangnya lock dijelaskan dalam C1–C2. Tidak ada bukti bahwa mekanisme ini menyediakan sandbox.
