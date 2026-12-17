# SETUP — Costslip (dev environment)

## Jalankan coding agent (Claude Code via Fireworks Nexus, open-only)
```bash
~/fireworks-uf/nx-claude.sh            # interaktif, pilih/biarkan model "Nexus Auto"
~/fireworks-uf/nx-claude.sh -p "..."   # headless
```
Apa yang dilakukan launcher (`~/fireworks-uf/nx-claude.sh`, chmod 700):
- `env -i` dengan HOME = `~/fireworks-uf/tahap0/sandbox-home`, sehingga `/root/.claude` dan `/root/.bashrc` asli tidak dipakai atau diubah.
- PATH minimal: `sandbox-home/.local/bin` (nexus) + `/usr/local/bin:/usr/bin:/bin` (node, claude). TERM ikut dari shell.
- `NEXUS_CLAUDE_KEY_HELPER=always`: key diambil dari apiKeyHelper Nexus. Tidak pakai login Claude, tidak pakai `ANTHROPIC_AUTH_TOKEN`.
- `cd ~/fireworks-uf/costslip`, lalu `exec claude "$@"`.

Cek status (tanpa mencetak key):
```bash
SB=~/fireworks-uf/tahap0/sandbox-home
env -i HOME=$SB PATH=$SB/.local/bin:/usr/local/bin:/usr/bin:/bin nexus auto           # Providers: fireworks
env -i HOME=$SB PATH=$SB/.local/bin:/usr/local/bin:/usr/bin:/bin nexus claude status  # Auth: nexus key export hook
env -i HOME=$SB PATH=$SB/.local/bin:/usr/local/bin:/usr/bin:/bin nexus claude usage --last-n 5 --json
```

## Hasil tes (17 Des 2026, ±14:08 UTC)
- `nexus auto` → `Providers: fireworks`, Anthropic/OpenAI key: not set / Not connected → **open-only aktif**.
- `nexus claude status` → `Connection: on, Auth: nexus key export hook, Model: auto`.
- `nx-claude.sh -p "balas pong" --output-format json` → exit 0, **`pong`**, 1,8 s. Model yang melayani (dari `nexus claude usage`) = `deepseek-v4p1-flash-1214-ultrafast`, 12.230 token input, 4 token output. Total 1 request model.
- Stderr `[claude-code:unrecognized_model] auto[1m]` tidak berbahaya.

## Catatan
- Key browser-login kedaluwarsa **24 Des 2026**. Login ulang di terminal interaktif dengan `env -i HOME=$SB PATH=... nexus login`, lalu jalankan `NEXUS_CLAUDE_KEY_HELPER=always nexus claude on` lagi (keduanya di HOME sandbox).
- Biaya: `total_cost_usd` dari Claude Code ~12x terlalu tinggi, dan `nexus claude usage` menampilkan `cost: null` (lihat tahap0/friction.md F-20). Biaya resmi per request ada di `message_delta.usage.cost` (spike/SPIKE.md).
- Kode produk ditulis oleh coding agent lewat launcher ini, bukan ditulis manual.
