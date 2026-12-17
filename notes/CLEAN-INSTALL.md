# Clean install — dari nol (17 Des 2026 UTC)

Tujuan: buktikan `npm pack` + install di folder kosong (di luar repo, agar `.costslip/active.json` repo tidak tertimpa) bisa `doctor` dan `run` 1 turn.

## Langkah
```bash
cd /root/fireworks-uf/costslip
npm pack --pack-destination /tmp/costslip-clean-install
# -> costslip-0.1.0.tgz (29 file: bin, src, test, notes, scripts, README, package.json)

mkdir -p /tmp/costslip-clean-install/app && cd /tmp/costslip-clean-install/app
npm init -y
npm install --no-audit --no-fund ../costslip-0.1.0.tgz
./node_modules/.bin/costslip --help
```
Install berhasil (1 package, 0 dependency), binary `node_modules/.bin/costslip` ada.

## Doctor (HOME sandbox Nexus, env -i seperti dogfood)
```
costslip doctor
  ✓ settings-json: valid JSON, no BOM
  ✓ auth-setup: base URL https://api.fireworks.ai/inference; apiKeyHelper configured; model auto[1m]
  ✓ model-pin: model auto[1m] (auto)
  ✓ open-only: Providers: fireworks (open-only active)
  ! tty: no TTY (headless): interactive /login impossible; headless turn still tested with key helper
  ✓ pin-model-403: pinned model glm-5p3 rejected with 403 (expected on Nexus open-only)
  ✓ headless-turn: exit 0, reply "pong", model auto[1m], 939 ms, cost $0.00455076 (1 req)
Result: OK
```
Exit 0. Turn doctor tercatat di struk `.costslip/sessions/20261217T144933Z-89a171.json` (folder app).

## Run 1 turn
```
costslip run -- claude -p "Reply with exactly: pong" --output-format json
```
- exit 0, `result: "pong"`, `is_error: false`, durasi 889 ms.
- Struk: 1 request, status 200, served model `deepseek-v4p1-flash-1214-ultrafast`, server cost **$0.00440230**, trace-id `5a418575-f6c2-4623-adda-3f583446759e` (sesi `20261217T144937Z-16d963`).
- Claude Code `total_cost_usd` untuk turn yang sama: **$0.0471868** (~10,7x biaya server).
- `active.json` bersih setelah run; file settings sementara terhapus.

## Catatan
- Tarball ikut membawa `notes/`, `scripts/`, `test/` (tidak ada secret; `.tmp/`, `.costslip/`, `.env*` tidak ikut). Belum ada field `files` di package.json — bisa dipersempit nanti.
- Folder uji `/tmp/costslip-clean-install` di luar repo sengaja, karena `costslip run` mencari root git; kalau dijalankan di dalam `.tmp/` repo, marker sesi repo akan tertimpa.
