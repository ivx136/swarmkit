# Handoff Sprint 1.1

Dokumen ini adalah catatan serah terima Sprint 1.1 untuk reviewer/Codex berikutnya. Berbasis bukti dan tidak mengklaim eksekusi provider live, persetujuan rilis, atau pemeriksaan yang tidak dijalankan.

**Status kesiapan: READY FOR CODEX REVIEW.** Bukan persetujuan rilis. Sprint 2 tidak boleh dimulai sampai Codex menyelesaikan verifikasi ulang independen dan manusia memberi otorisasi eksplisit.

## Keadaan saat ini

- Remediasi Sprint 1.1 diimplementasikan pada `src/cli.mjs`, `src/config.mjs`, `src/execution.mjs`, `src/environment.mjs`, `src/checkpoint.mjs`, `src/lock.mjs`, ditambah modul baru `src/env-allowlist.mjs` dan `src/guard.mjs` (`src/privacy.mjs` tidak berubah dari Sprint 1).
- Suite test offline dependency-free di `test/`: 8 file (7 asli + `test/remediation.test.mjs`) dan 4 fixture di `test/.fixtures/` (`helpers.mjs`, `adapter.mjs`, `lock-worker.mjs`, baru `lock-owner.mjs`).
- Dokumentasi yang diperbarui/dibuat pada fase ini: `README.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/HANDOFF.md`, dan empat laporan baru `docs/SPRINT-01.1-REMEDIATION-REPORT.md`, `docs/SPRINT-01.1-FINDINGS-MATRIX.md`, `docs/SPRINT-01.1-TEST-EVIDENCE.md`, `docs/SPRINT-01.1-HANDOFF.md`.
- Dipertahankan tanpa perubahan: `docs/SPRINT-00-REPORT.md`, `docs/SPRINT-01-REPORT.md`, `docs/ROADMAP.md`, `docs/reviews/*`, `src/**`, `test/**`, `package.json`, configs, examples, prompts, `.env.example`, `.gitignore`, dan artefak historis `.swarmkit/runs`.
- Tidak ada request provider live, instalasi dependency, `git init`/commit/push proyek, publish, atau perubahan config Pi global pada fase dokumentasi. Git init/commit hanya terjadi di repo fixture sementara yang dibuat test.
- Tidak ada sub-agen QA/Reviewer/Security yang dipakai selama remediasi Sprint 1.1; verifikasi independen menjadi tugas Codex.

## Yang sudah diverifikasi (bukti Sprint 1.1 tercatat)

| Pemeriksaan | Hasil |
| --- | --- |
| `node --test` (orchestrator setelah patch kecil terakhir) | Exit 0; 129 test, 124 pass, 0 fail, 0 cancelled, 5 skip, 0 todo; `duration_ms` 25074.5714. |
| `SWARMKIT_RUNS_DIR=<temp> npm run plan` | Exit 0; tanpa artefak run. |
| `SWARMKIT_RUNS_DIR=<temp> npm run demo` | Exit 0; Run ID `20261227032935-0bd3d427`; mode demo, launches 4, attempts 4, revision 9, 4 task completed; 10 file hanya di temp. |
| `SWARMKIT_RUNS_DIR=<temp> node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json` | Exit 0. |
| `.swarmkit/runs` historis | Tetap tepat `20261226203847-69d19b41` dan `20261226214627-7eed30bd`; tidak ada artefak repo baru. |
| Run pengembangan lebih awal | Implementasi Backend awal 127 test (122 pass, 0 fail, 5 skip, 23726.9342 ms); setelah follow-up C3 dan guarded sidecar test menjadi 129 test (124 pass, 0 fail, 5 skip). Follow-up Backend terkena `veil_egress_blocked` dua kali sebelum selesai; orchestrator menerapkan dua patch kecil (penanganan sidecar `null` CLI + test) langsung dan menjalankan ulang pemeriksaan. |

Skip Windows (code-review, bukan verifikasi runtime; tidak dihitung lulus):

- 14g fake git shim dengan `shell:false`.
- 10e eskalasi `SIGKILL` process-group POSIX.
- 18d liveness `childPgid` POSIX.
- 18g PID reuse Linux `/proc`.
- 15b pembuatan symlink `EPERM` pada platform/akun ini.

Pemetaan lengkap ada di `docs/SPRINT-01.1-FINDINGS-MATRIX.md` dan `docs/SPRINT-01.1-TEST-EVIDENCE.md`.

## Yang BELUM diverifikasi

- Review independen dan persetujuan rilis Codex.
- Eksekusi provider live: tidak ada request Pi/provider nyata, tidak ada pengukuran penggunaan berbayar; token/penggunaan API **UNKNOWN**.
- Eksekusi live Pi via stdin: hanya diverifikasi dari dokumentasi/public source Pi 1.12.0.
- Cabang runtime POSIX/Linux (10e, 18d, 18g): di-skip di Windows.
- Enforcement ACL Windows: mode advisory; tidak ada verifikasi NTFS ACL.
- Durabilitas power-loss Windows: directory fsync di-skip; durabilitas rename tidak dijamin filesystem.
- Penolakan symlink runtime: 15b di-skip karena `EPERM`.
- Konfigurasi plan Indie vs PAYG Kenari: tidak diverifikasi live.
- Verifikasi berbasis diff: proyek bukan repo Git; daftar perubahan berasal dari bukti workspace yang tercatat.

## Perilaku kunci yang harus dipertahankan (tambahan Sprint 1.1 ditebalkan)

- Satu tugas live per `resume --id RUN_ID --execute` eksplisit; demo tidak bisa dikonversi ke live; `--handoff` hanya untuk live resume; **`--recover-lock` hanya untuk resume**.
- Precedence config: `--config`/`--spec` memilih file untuk `plan`/run baru; default `ROOT/swarmkit.config.json` dan `ROOT/examples/sprint-01.json`; `resume` memakai snapshot `state.config` checkpoint, bukan default saat ini; `state.launches` tidak pernah reset; retry eksplisit; jumlah task <= `maxLaunches`.
- Default limit opsional (`maxPromptBytes` 65536, `maxHandoffBytes` 8192) diterapkan di kode, tidak disuntikkan ke config/plan output.
- `adapter.authEnv` harus nama env valid; absen + `--provider kenari` menurunkan `KENARI_API_KEY`; nilai tidak pernah disimpan. `adapter.env`, `adapter.apiKey`, dan arg `--api-key` dilarang. **Nama authEnv yang bertabrakan case-insensitive dengan allowlist adapter/Git, nama proxy, atau `SWARMKIT_RUNS_DIR` ditolak.**
- `SWARMKIT_RUNS_DIR` menimpa runs dir dan tidak pernah diteruskan ke child adapter.
- **Env child:** allowlist adapter berisi runtime essentials + CA cert, **tanpa proxy**; preflight Git memakai allowlist lokal-minimal terpisah tanpa proxy/CA jaringan/auth; auth env hanya untuk live adapter; auth hilang fail-closed.
- Prompt transport default stdin; argv opsional dengan budget konservatif 30000 UTF-16 unit di Windows; `maxPromptBytes` diukur UTF-8 sebelum launch/mutasi state.
- **Metadata dependensi prompt** dibatasi pada blok tidak terpercaya berlabel dan hanya enum tervalidasi/nama log turunan; karakter kontrol/traversal basename ditolak; schemaVersion 1 mewajibkan nama prompt/log/handoff turunan tepat.
- **Error parse JSON** untuk config/spec/state/manifest hanya melaporkan label + posisi/line-column aman, tanpa snippet input.
- **Snapshot otorisasi:** `resume` pre-load hanya untuk membentuk `{id, mode, manifestDigest, revision}`; `advance` re-read/verifikasi di bawah lock sebelum preflight Git, resolusi auth, spawn adapter, atau mutasi state. Loop demo/run baru meneruskan expected snapshot per iterasi.
- **Konsistensi state (C3):** result schemaVersion 1 mencerminkan attempt terakhir dan nama turunan; attempt terurut `1..launches` mengikuti urutan task/dependensi; kriteria sukses ditegakkan; pending tanpa field evidence; completed butuh `ok:true` + attempt sukses + deps selesai; handoff map ke attempt. Run legacy mempertahankan pemeriksaan bentuk + legacy consistency; fixture legacy gaya Sprint 0 tetap terbaca, eksekusi ditolak tanpa manifest.
- **Shared lock guard (C2):** semua operasi lock read-verify-write/unlink dan guarded state commit berjalan di bawah `active.lock.reclaim` (mkdir atomik, retry terbatas, error fail-closed). State schemaVersion 1 punya `revision` opsional non-negatif (absen=0, tidak di manifest immutable); guarded commit memverifikasi token+runId dan revision on-disk = expected, else `LOCK_LOST`/`STALE_STATE` tanpa menulis.
- **Kehilangan kepemilikan:** menolak finalisasi state, tidak menyimpan/melepas lock pemilik lain, menulis recovery evidence teredaksi `recovery-<taskId>-attempt-<n>-<uuid>.json`, exit 1.
- **Orphan evidence (C4):** target prompt/log/handoff turunan yang ada namun tidak direferensikan untuk `(taskId, attempt)` diarsipkan byte-for-byte sebagai `<name>.orphan.<uuid>` sebelum menulis evidence eksklusif baru; symlink/direktori/non-regular ditolak fail-closed tanpa spawn; evidence yang direferensikan tidak pernah di-rename/ditimpa. Commit pra-launch gagal mempertahankan evidence sebagai orphan.
- **Cleanup/terminasi (C1/C5):** metadata cleanup menyertakan `descendantsUnverified`; direct child exit + pipe terbuka di Windows → `ok:false`, `descendantsUnverified:true`, exitCode/signal dipertahankan, tanpa sinyal pasca-exit; POSIX mencoba group `SIGKILL` dan mengonfirmasi liveness sebelum ok. Taskkill Windows asinkron dengan deadline monotonik (timeout, grace 5 s, settle 6 s), mencatat error/nonzero ke `cleanup.error`, fallback `child.kill`, helper di-kill/unref. `cleanup.confirmed` Windows tetap false.
- **Cleanup live belum terkonfirmasi:** tahan `active.lock`, jangan bersihkan child metadata/lepas; tulis sidecar synced ownership-checked `active.lock.cleanup-unconfirmed` SEBELUM menandai `cleanupUnconfirmed:true` di bawah guard; sidecar `null` = lock loss; tulis recovery evidence. Resume tanpa flag menolak di `acquireLock` sebelum load/launch. `--recover-lock` memverifikasi host sama + owner/child/group mati, mengarsipkan lock+sidecar sebagai `.recovered.<uuid>`, mengambil lock baru, menolak jika hidup/ambigu.
- Output cap: `truncated=true`, `ok=false`, task gagal, log dibatasi + `[output capped]`.
- Manifest: SHA-256 atas canonical JSON field immutable saja; attempts/results/handoffs mutable divalidasi struktural dan dicek silang; file handoff diverifikasi ukuran/SHA-256; manifest legacy dimigrasi atomik; run legacy tanpa manifest read-only untuk status/report dan menolak eksekusi.
- Lock: publikasi hard-link atomik (fail-closed tanpa hard link), heartbeat ~10 s, release ownership-safe, stale reclaim terserialisasi via shared guard, lock foreign/live/corrupt/`cleanupUnconfirmed`/sidecar ditolak; identitas `/proc` Linux mendeteksi PID reuse; Windows/macOS PID hidup konservatif.
- Redaksi: nilai auth-env diketahui persis >= 4 karakter diganti `[REDACTED:<ENV_NAME>]` (fallback `[REDACTED:SECRET]`) sebelum persist log/prompt/state/report/error; capture output menyimpan tail terbatas.
- Handoff: file regular non-kosong, tanpa symlink/dir/missing/oversize, teredaksi, ukuran teredaksi dicek ulang, salinan synced `0600`, hanya metadata di state, prompt melabelinya tidak terpercaya.

## Risiko dan batasan tersisa

- **Bukan sandbox:** tool/child Pi dapat membaca auth env yang diizinkan dan file user. Gunakan clone/worktree sekali pakai, branch khusus, key jangka pendek, tool terbatas, user/container terpisah, dan pantau penggunaan provider.
- **Redaksi hanya exact known value:** secret unknown/encoded/transformed tidak dijamin; bukan DLP. Log/artefak lama tidak diubah.
- **Detached descendant yang menutup semua stdio tidak dapat dideteksi.**
- **Windows:** mode file bukan ACL; cleanup turunan tidak terkonfirmasi (`cleanup.confirmed` false); directory fsync di-skip; residual TOCTOU symlink; pembuatan symlink uji EPERM; perilaku sinyal terbatas.
- **Test runtime POSIX/Linux di-skip di Windows** (10e, 18d, 18g); hanya code-review.
- **Proxy tidak diteruskan secara default:** operator yang membutuhkan proxy harus mengonfigurasinya eksplisit/terlindungi.
- **Evidence mutable:** tidak disegel kriptografis; tamper lokal yang tetap valid secara struktural tidak diblokir manifest.
- **Edge case lock:** butuh hard-link; guard `active.lock.reclaim` crash perlu verifikasi/penghapusan manual; pemulihan cleanup-unconfirmed butuh konfirmasi operator dan `--recover-lock`; kompromi filesystem di luar cakupan.
- **Lain-lain:** interrupt test gap; target Node 20+ vs Pi terpasang `>=22.19.0`; pemulihan manual `active.lock` butuh verifikasi tidak ada proses hidup; proyek bukan repo Git sehingga tanpa verifikasi diff; token/penggunaan API UNKNOWN; Pi/provider live belum diverifikasi.

## Langkah berikutnya yang direkomendasikan (jangan dijalankan otomatis)

1. Review independen Codex atas remediasi Sprint 1.1 terhadap `docs/reviews/` dan `docs/SPRINT-01.1-FINDINGS-MATRIX.md`.
2. Verifikasi jalur POSIX/CI (10e, 18d, 18g) dan (hanya dengan otorisasi eksplisit) eksekusi Pi live.
3. Panduan hardening ACL Windows.
4. Telemetri Pi JSON/RPC terstruktur, penggunaan provider nyata, dan token cap bila didukung.
5. Isolasi Git worktree per task dan sandbox nyata.
6. Benchmark parallelism terbatas (mulai dari 2) sebelum menambah concurrency.
7. Integritas evidence mutable yang lebih kuat.
8. Panduan operasional hard-link, pemulihan shared guard, dan pemulihan cleanup-unconfirmed.

Wajib review Codex sebelum integrasi. Jangan merge/push/publish atau mulai Sprint 2 tanpa otorisasi eksplisit.

## Checklist verifikasi offline untuk reviewer berikutnya

```sh
node --test
SWARMKIT_RUNS_DIR=/tmp/swarmkit-runs npm run plan
# Gunakan SWARMKIT_RUNS_DIR temp agar tidak menambah artefak run di repo:
SWARMKIT_RUNS_DIR=/tmp/swarmkit-runs npm run demo
node src/cli.mjs plan --config swarmkit.local.json --spec examples/sprint-01.json
```

Di Windows PowerShell, set override temp dengan `$env:SWARMKIT_RUNS_DIR = Join-Path $env:TEMP 'swarmkit-runs'` sebelum `plan`/`demo`. Pastikan tidak ada artefak `.swarmkit/runs` baru dan tidak ada perubahan pada laporan Sprint 0/1, roadmap, atau laporan review. Jangan jalankan mode live tanpa otorisasi eksplisit dan clone target sekali pakai di branch khusus. Jangan menganggap test lulus atau exit code 0 sebagai persetujuan rilis.
