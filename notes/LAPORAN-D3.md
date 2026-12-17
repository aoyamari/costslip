# LAPORAN Hari 3 — Costslip (17 Des 2026)

## Yang jadi
1. **Keamanan**: `.gitignore` sudah memuat `.tmp/` dan `.costslip/`. `git ls-files .tmp` kosong; tidak ada file `.tmp/`, `.costslip/`, atau `.env*` yang ter-track. `git log --all -p | grep -iE "fw_|api[_-]?key|authorization|x-api-key"` menghasilkan 30 baris, semuanya kata kunci di kode/test (nama header `authorization`/`x-api-key` di proxy/doctor, `apiKeyHelper`); pola token nyata `fw_` (10+ karakter) dan `Bearer` panjang = 0. Tidak ada kebocoran.
2. **Hook post-commit** (`src/hook.js`): trailer tetap ditulis di `prepare-commit-msg`/`commit-msg`, tetapi pemajuan state (`hook-state/<sid>.json`) dipindah ke hook `post-commit` lewat file pending; `post-commit` hanya memajukan state bila HEAD benar-benar memuat `Costslip-Session` untuk sesi itu. `hook install` kini memasang tiga hook (existing hook tetap di-chain). Test baru mensimulasikan commit batal setelah `commit-msg` (gagal signing `gpg.program=/bin/false`): state tidak maju, commit berikutnya membawa biaya penuh, lalu state maju dan pending dibersihkan.
3. **`costslip run --summary`** (default mati, `src/summary.js`): setelah sesi selesai, satu request ke Nexus Auto (`model: "auto"`) lewat proxy yang sama untuk membuat 1 paragraf ringkasan dari data struk (tanpa prompt/kode). Request ringkasan tercatat di `session.requests` sehingga biayanya masuk struk dan total; teks disimpan di `session.summary` dan dicetak di tabel. Gagal apa pun → fail-open (`summary skipped ...`), exit code tidak berubah. Smoke test nyata: 1 request, $0.00042975, ringkasan tersimpan.
4. **README (Inggris)**: masalah (biaya Claude Code $1.3953 vs server $0.115151 ≈12x, issue #41/#56/#73), install, quickstart (doctor → run → hook → log), angka E1/E2/E3/E5 apa adanya (E2 baseline status 2/4, doctor 4/4; E3 no measurable overhead), batasan jujur (server-reported, self-attested, budget overshoot maks 1 request, satu sesi per repo, reasoning tokens tidak dipisah, safety check tidak terlihat), model settings Nexus Auto, prior art (ericjuta/omp-fireworks-nexus, LiteLLM v1.115, evidtrail, git-ai, Agent Trace), dan bagian "Built with Nexus" berisi output `costslip log`.
5. **Instalasi dari nol** (`notes/CLEAN-INSTALL.md`): `npm pack` (29 file, tanpa `.tmp`/`.costslip`/`.env`) → install tarball di folder kosong `/tmp/costslip-clean-install/app` (di luar repo agar marker sesi repo tidak tertimpa) → `costslip doctor` Result OK (turn 1 req, $0.00455076) → `costslip run -- claude -p "Reply with exactly: pong"` exit 0, `pong`, 1 request, server cost $0.00440230 (Claude Code `total_cost_usd` $0.0471868, ~10,7x).
6. **E4 dogfood** (`notes/E4.md`): sejak commit dogfood `69fc40e`, 4/13 commit (30,8%) ber-trailer (4/14 = 28,6% bila commit dogfood dihitung). 9 commit Hari 2 tanpa trailer karena hook baru dipasang di `199d2ee` dan sesi Hari 2 belum lewat dogfood. Total `costslip log` sebelum commit E4: 4 commit, $0.10432254, 32 request. Setelah commit step 6: 5 commit, $0.11350681, 36 request.

## Test
`npm test`: **23 test hijau** (sebelumnya 20; +1 test commit batal post-commit, +2 test `--summary` termasuk fail-open).

## Biaya
- Sesi dogfood Hari 3 (`20261217T144720Z-60947b`): 37 request, **$0.114618315**.
- Clean install (doctor + 1 turn): $0.00895306. Smoke test `--summary`: $0.00042975.
- **Total Hari 3 ≈ $0.124** (batas $1).

## Catatan / masalah terbuka
- Insiden kecil: smoke test `costslip run --summary` dijalankan di dalam repo saat sesi dogfood aktif; `writeActive` menimpa `.costslip/active.json` lalu `removeActive` sesi smoke menghapusnya, sehingga commit step 3 pertama kali tanpa trailer. Marker dipulihkan (session + pid parent) dan commit di-`--amend` sehingga trailer terpasang. Ini memperlihatkan batasan "satu sesi aktif per repo" — `writeActive` belum menolak/memperingatkan bila ada sesi hidup lain.
- Commit step 3 di-amend setelah `post-commit` sempat maju; delta request dihitung ulang dengan benar (12 request, $0.04783112).
- `npm pack` masih ikut membawa `notes/`, `scripts/`, `test/` karena `package.json` belum punya field `files`; tidak ada secret.
- `--summary` berjalan sebelum `finishSession`; `endedAt` diisi lebih dulu agar ringkasan tidak melihat `null`.
