# Dogfood — menjalankan Claude Code lewat `costslip run`

Script: `scripts/dogfood.sh` (tanpa secret). Resep sama dengan `~/fireworks-uf/nx-claude.sh`: `env -i`, HOME sandbox Nexus (`~/fireworks-uf/tahap0/sandbox-home`), `NEXUS_CLAUDE_KEY_HELPER=always`, PATH berisi `costslip` + nexus + node, cwd = repo `costslip`, lalu `costslip run -- claude "$@"`.

## Cara pakai
```bash
cd ~/fireworks-uf/costslip
scripts/dogfood.sh                      # interaktif (TTY/stdin diteruskan apa adanya)
scripts/dogfood.sh -p "..." --output-format json   # headless
scripts/dogfood.sh --continue           # lanjut sesi Claude Code sebelumnya
```
Semua argumen diteruskan ke `claude`. Ringkasan sesi (request, served model, biaya server, trace-id) dicetak ke stderr saat keluar, dan struk tersimpan di `.costslip/sessions/`.

## Perilaku TTY & sinyal
- `costslip run` memakai `spawn(..., { stdio: "inherit" })`: TTY/stdin/stdout/stderr milik claude, jadi mode interaktif dan prompt izin berjalan normal.
- Ctrl+C: `costslip` memasang handler SIGINT/SIGTERM/SIGHUP yang meneruskan sinyal ke proses claude dan menunggu ia keluar, lalu tetap menulis struk dan mencetak tabel (tidak mati mendahului claude).
- Proxy dimatikan dan file settings sementara dihapus setelah claude keluar; `.costslip/active.json` dihapus.

## Tes singkat (17 Des 2026)
- `scripts/dogfood.sh -p "Reply with exactly: pong" --output-format json` → exit 0, `pong`, 1 request, `deepseek-v4p1-flash-1214-ultrafast`, biaya server $0,00456658, struk tertulis, `active.json` bersih setelahnya.
- Cek TTY via `script -qec`: `process.stdin.isTTY` dan `process.stdout.isTTY` keduanya `true` di dalam `costslip run`.
