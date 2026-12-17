# Costslip

Passive receipt printer for Claude Code through Fireworks Nexus Auto (open-only). Node ESM, zero dependencies.

```bash
costslip run [--budget USD] -- claude -p "..." --output-format json
costslip doctor [--fix] [--json]
npm test   # node --test
```

## How `run` works
- Starts a passive proxy on `127.0.0.1:<random port>` that forwards to `api.fireworks.ai`, streaming SSE straight through while tapping events incrementally (no full-stream buffering).
- Redirects Claude Code per process via `--settings <temp file>` containing only `ANTHROPIC_BASE_URL=http://127.0.0.1:<port>/inference`; never touches the global `~/.claude/settings.json`.
- Records per request: time (UTC), HTTP status, `x-firerouter-served-model`, `x-firerouter-trace-id`, token usage, server `cost`/`cost_details` from `message_delta`. If the server sends no cost, the receipt says `no server cost` — it is never estimated.
- Fail-open: if the proxy cannot start, prints a warning and runs the command directly without metering.
- `--budget USD`: stops the child (SIGTERM, then SIGKILL) as soon as summed server cost exceeds the budget and records the excess.
- Auth headers are never logged or persisted; secret-looking values are redacted.
- Receipts go to `.costslip/sessions/<session>.json`. **Gitignored**: receipts can contain argv/prompts, local paths, and trace ids. Session summary table is printed to stderr at exit.

## `doctor`
Static checks + one real headless turn through `auto`: settings.json validity/BOM (nexus-cli #73), key helper vs "Not logged in", open-only status, TTY, pinned-model 403, and the headless turn. `--fix` only applies safe, undoable fixes (backs up files to `$HOME/.costslip/backups/` and prints the undo command). Exit code is non-zero on failure.
