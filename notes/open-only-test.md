# Tes open-only (Langkah 0, 17 Des 2026 ~14:11 UTC)

Tujuan: buktikan apakah mematikan open-only di HOME sandbox mengubah model yang melayani model `auto`, lalu kembalikan dan buktikan aktif lagi.

## Config sebelum
- `nexus auto` → `Providers: fireworks`, Anthropic/OpenAI key not set / Not connected.
- `nexus auto --json`: `fireworksOnly: true` (auto.providers=["fireworks"]), `provider: fireworks`.
- `.nexus/config.json`: `auto.providers = ["fireworks"]` (salinan redacted di .tmp/oo-before.json).

## Open-only dimatikan
- `nexus auto --reset` → "Nexus Auto is back to the default", Saved to ~/.nexus/config.json.
- `nexus auto --json`: `providers: null`, `fireworksOnly: false`.
- Tidak ada Anthropic/OpenAI key lokal maupun provider key di akun → auto default tetap hanya punya Fireworks.

## 10 request kecil (model auto, streaming, max_tokens 16, 38 token input)
| # | jam UTC | status | x-firerouter-served-model | x-firerouter-trace-id | cost (message_delta) | in/out |
|---|---|---|---|---|---|---|
| 1 | 2026-12-17T14:11:18.961Z | 200 | deepseek-v4p1-flash-1214-ultrafast | a0281fb9-5336-46a1-876a-2f448054aeb4 | $0.00003825 | 38/16 |
| 2 | 2026-12-17T14:11:20.277Z | 200 | deepseek-v4p1-flash-1214-ultrafast | 86ff2485-f86d-4e09-9f0b-cfa4b6ae9c21 | $0.00003825 | 38/16 |
| 3 | 2026-12-17T14:11:21.283Z | 200 | deepseek-v4p1-flash-1214-ultrafast | acc8ca5e-d24b-459d-80a3-b6fe7a2a826d | $0.00003825 | 38/16 |
| 4 | 2026-12-17T14:11:22.552Z | 200 | deepseek-v4p1-flash-1214-ultrafast | 74d24107-c955-49b0-8b52-82c380edcdfb | $0.00003825 | 38/16 |
| 5 | 2026-12-17T14:11:23.495Z | 200 | deepseek-v4p1-flash-1214-ultrafast | fd75723a-7590-43f3-ba6d-a957375b0ea8 | $0.00003825 | 38/16 |
| 6 | 2026-12-17T14:11:24.437Z | 200 | deepseek-v4p1-flash-1214-ultrafast | 2515e62d-00a7-47ed-afc3-47ee7823736a | $0.00003825 | 38/16 |
| 7 | 2026-12-17T14:11:25.573Z | 200 | deepseek-v4p1-flash-1214-ultrafast | 08f243cb-2633-4770-8b9d-3f29bbec8822 | $0.00003825 | 38/16 |
| 8 | 2026-12-17T14:11:26.500Z | 200 | deepseek-v4p1-flash-1214-ultrafast | 36c486df-ba8e-46c8-8679-7ab80b700236 | $0.00003825 | 38/16 |
| 9 | 2026-12-17T14:11:27.617Z | 200 | deepseek-v4p1-flash-1214-ultrafast | b1c596eb-94f6-49d9-acf5-e0e696596c49 | $0.00003825 | 38/16 |
| 10 | 2026-12-17T14:11:28.675Z | 200 | deepseek-v4p1-flash-1214-ultrafast | 3d475bac-770a-4319-97c5-320adbbd6b56 | $0.00003825 | 38/16 |

- 10/10 HTTP 200, **10/10 model yang sama**: `deepseek-v4p1-flash-1214-ultrafast`.
- Total biaya server: **$0,0003825**.
- Artinya: dengan open-only dimatikan pun, auto tidak punya provider lain (tanpa key Anthropic/OpenAI), jadi tidak ada perubahan model yang teramati. Tes ini tidak bisa membedakan efek open-only karena tidak ada provider alternatif yang tersedia.

## Open-only dikembalikan
- `nexus auto --providers fireworks` → `nexus auto` menampilkan `Providers: fireworks`.
- `nexus auto --json`: `fireworksOnly: true`, `providers: ["fireworks"]`; `.nexus/config.json` → `auto.providers = ["fireworks"]`.
- `nexus claude status` → Connection: on, Provider: Fireworks, Auth: nexus key export hook, Model: auto. **Aktif lagi.**

## Catatan
- Data mentah: `.tmp/oo-*.json` (tidak di-commit, berisi trace-id).
- Biaya langkah ini: $0,00038 (batas $0,30).
