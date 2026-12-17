# LAPORAN Hari 1 — Costslip (17 Des 2026)

## Yang jadi
- **Langkah 0 — tes open-only** (`notes/open-only-test.md`): config sebelum (`Providers: fireworks`, `fireworksOnly: true`), dimatikan dengan `nexus auto --reset` (`fireworksOnly: false`), 10 request kecil `model: auto` → 10/10 HTTP 200 dilayani `deepseek-v4p1-flash-1214-ultrafast` (total $0,0003825), lalu open-only dikembalikan dengan `nexus auto --providers fireworks` dan diverifikasi (`fireworksOnly: true`, `nexus claude status` → Provider Fireworks, key export hook, Model auto). Catatan: karena tidak ada key Anthropic/OpenAI, auto tetap hanya punya Fireworks walau open-only dimatikan, jadi tes ini tidak bisa menunjukkan perbedaan model.
- **Langkah 1 — `costslip run [--budget USD] -- claude …`** (`bin/costslip`, `src/proxy.js`, `src/sse.js`, `src/run.js`, `src/session.js`): proxy pasif di `127.0.0.1:<port acak>` → `api.fireworks.ai`, stream SSE diteruskan langsung sambil di-tap inkremental, redirect lewat `--settings <file sementara>` per proses (tidak menyentuh settings.json global), fail-open dengan peringatan, catat waktu/status/served model/trace-id/usage/cost server (kalau tidak ada → `no server cost`, tidak menebak), struk JSON di `.costslip/sessions/` (**gitignored** karena bisa memuat argv/prompt, path lokal, trace-id; tabel ringkas dicetak ke stderr), `--budget` mematikan claude saat total melewati batas dan mencatat kelebihannya.
- **Langkah 2 — `costslip doctor [--fix] [--json]`** (`src/doctor.js`): cek settings.json (JSON valid + BOM/nexus-cli #73), key helper vs "Not logged in" walau setup ✓, status open-only, TTY, pin model 403 (`glm-5p3`), dan satu turn headless asli lewat auto. `--fix` hanya fix aman + bisa di-undo (backup ke `$HOME/.costslip/backups/`, cetak perintah undo). Exit ≠ 0 kalau gagal. Sudah dijalankan pada HOME sandbox asli → semua ✓ (TTY warn karena headless), exit 0.
- **Langkah 3 — test** (`npm test` = `node --test`): 13 test lulus — parser SSE dengan fixture spike `q4-proxy-1.sse` (utuh & byte-per-byte, CRLF, tanpa cost → null, error event), `run` dengan upstream palsu (struk, budget kill + excess, arg error), dan `doctor` di HOME sementara di `.tmp/` (sehat, BOM + fix + backup, Not logged in + fix, open-only off + fix, pin 200 gagal, 403 di turn).
- **Langkah 4 — E1** (`notes/E1.md`): 3 repo publik (forkquill, quaylight, scrubtide) di-clone ke `/root/fireworks-uf/e1`, 10 task nyata (docs/test/refactor kecil, tanpa push) lewat `costslip run`. Semua exit 0, file berubah, test buatan lolos saat dijalankan ulang.

## Angka E1
- 10 task, 53 request, **biaya server dari struk $0,115151** (0 request tanpa server cost).
- Biaya versi Claude Code (`total_cost_usd`): **$1,3953** (≈12x struk — cocok F-20).
- `nexus claude usage`: `cost: null` untuk `deepseek-v4p1-flash-1214-ultrafast`; token per sesi tersedia.
- Detail per task (jam UTC, struk, biaya CC, usage) ada di `notes/E1.md`.

## Total biaya hari ini
- Tes open-only: $0,00038
- Smoke `costslip run` (1 request): $0,00480
- `doctor` nyata (1 turn headless, tidak dimeter): ±$0,005
- E1: $0,11515
- **Total ±$0,125** (batas hari ini $3; batas E1 $2).

## Sisa masalah / catatan
- `notes/scope-final-costslip.md` belum ada di folder notes; Hari 1 dikerjakan dari spec di prompt.
- Fail-open belum punya test otomatis (butuh cara memaksa proxy gagal listen).
- `doctor --fix` untuk kasus "Not logged in" memanggil `nexus claude on` (butuh nexus di PATH); backup + undo sudah dicetak, belum ada perintah `costslip restore`.
- TTY check hanya informasional (warn), tidak menggagalkan doctor.
- Proxy hanya melihat trafik yang lewat Claude Code; safety check server-side dan plugin `nexus-ultrafast` tetap tak terlihat (F-21/F-22).
- Biaya `doctor` belum masuk struk (tidak lewat proxy).

## Rencana Sabtu
- Minta/tulis `scope-final-costslip.md`, lalu lanjut fitur berikut (mis. perintah `sessions`/ringkasan, rekonsiliasi harian Savings API, export CSV).
- Tambah test fail-open dan perintah undo/restore untuk `doctor --fix`.
- Validasi ke akurasi biaya: bandingkan struk dengan dashboard/Savings saat datanya sudah terisi.
- Pertimbangkan masukin biaya turn doctor ke struk (lewat proxy) dan rapikan output untuk pengguna.
