# LAPORAN Hari 2 — Costslip (17 Des 2026)

## Yang jadi
1. **Dogfood** (`scripts/dogfood.sh`, `notes/DOGFOOD.md`): menjalankan `costslip run -- claude "$@"` di HOME sandbox Nexus (resep sama dengan `nx-claude.sh`, tanpa secret), cwd repo costslip. `run` memakai `stdio: inherit` (TTY/stdin interaktif lolos) dan handler SIGINT/SIGTERM/SIGHUP yang meneruskan sinyal ke claude lalu tetap menulis struk. Struk kini diperbarui live tiap request dan `.costslip/active.json` ditulis/dihapus per sesi. Tes singkat: headless `pong` exit 0, 1 request, $0,00456658; cek TTY via `script` → stdin/stdout TTY true.
2. **Trailer git** (`src/hook.js`, `costslip hook install|uninstall`): memasang `prepare-commit-msg` dan `commit-msg`; hook lama di-rename ke `<hook>.costslip-orig` dan tetap di-chain (gagal di hook lama → commit batal). Selama ada sesi aktif, commit mendapat trailer `Costslip-Session`, `Costslip-Cost` (USD server sejak commit terakhir di sesi itu), `Costslip-Model`, `Costslip-Requests`. Tanpa sesi aktif (atau pid mati): tanpa trailer, commit tidak gagal. Satu sesi aktif per repo (batasan tertulis di README). Sudah dipasang di repo costslip sendiri.
3. **`costslip log [--branch X] [--json]`** (`src/log.js`): tabel biaya per commit dari trailer, total per branch, commit tanpa trailer dihitung terpisah; `--json` untuk mesin.
4. **Doctor**: turn headless doctor sekarang lewat proxy pasif sehingga biayanya tercatat di struk (`.costslip/sessions/` di cwd); spawn dibuat async agar proxy tetap melayani stream; 403 dari proxy menghentikan turn lebih awal (Claude Code biasa retry 403 lama). Tambah cek `model-pin` + fix ke `auto[1m]`, fix `settings-reset` untuk settings hilang/invalid, dan `costslip doctor --restore` yang mengembalikan backup dari manifest `$HOME/.costslip/backups/last-fix.json`. Fix `auth-setup` punya fallback apiKeyHelper (`nexus key export --stored-only`) bila `nexus claude on` menulis header plaintext.
5. **Test** (`npm test`): 20 test hijau — parser SSE, `run` (struk, budget kill, arg error, fail-open paksa proxy gagal via `COSTSLIP_FORCE_PROXY_FAIL=1`, forwarding sinyal + struk tetap ditulis), doctor (sehat, BOM, Not logged in, open-only, pin, 403 turn, `--restore` + struk turn), hook chaining + delta per commit + tanpa sesi + stale pid + uninstall restore, parsing log + `--json` + `--branch`.
6. **Eksperimen**: `notes/E2.md`, `notes/E3.md`, `notes/E5.md`.

## Angka
- **E2 (doctor, 4 skenario rusak di HOME bersih .tmp)**: terdeteksi **4/4**, diperbaiki `--fix` **4/4**, turn headless pertama setelah fix sukses **4/4** (biaya turn total $0,008828). Baseline `nexus claude status`: BOM & invalid → error JSON; notloggedin → tetap ✓ (Connection on, Auth nexus key export hook, Model auto) walau turn gagal "Not logged in"; pin403 → menampilkan Model glm-5p3.
- **E3 (overhead, 20 request bergantian)**: TTFT p50 langsung 888,3 ms vs proxy 853,7 ms; p95 langsung 2087,9 ms vs proxy 1885,1 ms; 20/20 HTTP 200; biaya $0,000765. Selisih dalam noise jaringan (overhead lokal tidak terukur).
- **E5 (sekring `--budget 0.05`)**: 8 request, total **$0,05408971**, kelebihan **$0,00408971**, request pemicu #8, request setelah batas **0**, claude dihentikan SIGTERM (exit 143), `killedByBudget: true`.
- **Biaya hari ini**: dogfood $0,00457 + E2 termasuk run eksplorasi ±$0,04 + E3 $0,00077 + E5 $0,05409 + doctor nyata ±$0,009 → **±$0,11** (batas $2).

## Sisa masalah / catatan
- Pelengkap opsional "ringkasan 1 paragraf per sesi ditulis model auto dari struk" belum dibuat (wajib sudah stabil; bisa jadi langkah berikut).
- E2 di HOME .tmp memerlukan env XDG ke keyring sandbox dan fallback apiKeyHelper karena key Nexus tidak disalin ke HOME sementara; di HOME asli `nexus claude on` menulis key helper sendiri.
- Hook: amend commit yang sudah ber-trailer tidak menambah trailer baru; `prepare-commit-msg` memajukan state sebelum commit selesai, jadi commit yang dibatalkan setelah prepare tidak diatribusikan ke commit berikutnya (edge case kecil).
- `doctor --restore` mengembalikan backup terakhir dari manifest fix terakhir; belum ada riwayat multi-fix.
- Turn doctor memakai 1 request berbayar (±$0,004-0,005) per jalan; masuk struk cwd.
- Riwayat git repo costslip berisi commit revert `9d18263` karena commit tes hook sempat tidak sengaja masuk (file `a.txt`), sudah dibersihkan dari working tree.
