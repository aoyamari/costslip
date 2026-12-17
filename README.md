# Costslip

Passive receipt printer for Claude Code through Fireworks Nexus Auto. Node ESM, zero dependencies.

## The problem

When Claude Code runs through Nexus Auto, its own `total_cost_usd` is not the Fireworks server bill: in our 10-task test it reported **$1.3953** while the server-reported cost of the same 53 requests was **$0.115151** — about **12x** higher; in a clean install, one small turn reported **$0.0471868** against **$0.00440230** server cost (**~10.7x**). Meanwhile `nexus claude usage` shows `cost: null` for the served model, so there is no per-request or per-trace breakdown ([nexus-cli #41](https://github.com/fw-ai-external/nexus-cli/issues/41): usage pricing returns `n/a` when a model has no rate row). Pricing shown by the CLI can also be understated ([nexus-cli #56](https://github.com/fw-ai-external/nexus-cli/issues/56): Spot pricing displayed under standard model IDs, ~30% understated). On top of that, setup can look healthy while Claude Code fails: `nexus claude status` reports "Connection: on" even when the key helper is missing and every turn fails with "Not logged in"; a UTF-8 BOM in `settings.json` is rejected as invalid JSON ([nexus-cli #73](https://github.com/fw-ai-external/nexus-cli/issues/73)); and a pinned model returned 403 in our setup.

Costslip sits between Claude Code and `api.fireworks.ai` as a passive local proxy, records the **server-reported** cost per request (served model, trace id, tokens, `cost`/`cost_details`), prints a receipt, and can stamp each git commit with the server cost spent since the previous commit.

## Install

Requires Node.js >= 20 and a working Nexus Auto setup (e.g. `NEXUS_CLAUDE_KEY_HELPER=always nexus claude on`; our tests ran with open-only active via `nexus auto --providers fireworks`).

```bash
npm install -g .            # or: npm pack && npm install -g ./costslip-0.1.0.tgz
costslip --help
```

No runtime dependencies. To run from a checkout without installing, use `node bin/costslip`.

## Quickstart

```bash
# 1. Verify setup + one real headless turn (metered through the proxy)
costslip doctor          # add --fix to apply safe, undoable fixes; --restore to undo

# 2. Run Claude Code through the proxy
costslip run --budget 0.50 -- claude -p "Reply with exactly: pong" --output-format json
costslip run --summary -- claude          # optional: 1-paragraph session summary from the receipt

# 3. Tag commits with cost (chains existing hooks; re-run after upgrading)
costslip hook install

# 4. Read the per-commit cost table
costslip log [--branch X] [--json]
```

### How `run` works

- Starts a passive proxy on `127.0.0.1:<random port>` that forwards to `api.fireworks.ai`, streaming SSE straight through while tapping events incrementally (no full-stream buffering).
- Redirects Claude Code per process via `--settings <temp file>` containing only `ANTHROPIC_BASE_URL=http://127.0.0.1:<port>/inference`; never touches the global `~/.claude/settings.json`.
- Records per request: time (UTC), HTTP status, `x-firerouter-served-model`, `x-firerouter-trace-id`, token usage, server `cost`/`cost_details` from `message_delta`. If the server sends no cost, the receipt says `no server cost` — it is never estimated.
- Fail-open: if the proxy cannot start, prints a warning and runs the command directly without metering.
- `--budget USD`: stops the child (SIGTERM, then SIGKILL) as soon as summed server cost exceeds the budget and records the excess.
- `--summary` (off by default): after the session, asks Nexus Auto (`model: "auto"`) for one paragraph summarizing the receipt; the request goes through the same proxy, so its cost is recorded in the receipt and totals. Any failure is fail-open — the run continues without a summary.
- Auth headers are never logged or persisted; secret-looking values are redacted.
- Receipts go to `.costslip/sessions/<session>.json`. **Gitignored**: receipts can contain argv/prompts, local paths, and trace ids. Session summary table is printed to stderr at exit.

### `doctor`

Static checks + one real headless turn through `auto`: settings.json validity/BOM ([#73](https://github.com/fw-ai-external/nexus-cli/issues/73)), key helper vs "Not logged in", open-only status, TTY, pinned-model 403, and the headless turn. `--fix` only applies safe, undoable fixes (backs up files to `$HOME/.costslip/backups/` and prints the undo command); `--restore` puts them back. Exit code is non-zero on failure. The headless turn goes through the proxy, so its cost lands in a receipt.

### Git trailers & `log`

- `costslip hook install` installs `prepare-commit-msg`, `commit-msg`, and `post-commit` hooks in the current repo. Existing hooks are kept and chained (`<hook>.costslip-orig`); `costslip hook uninstall` removes ours and restores them.
- While a `costslip run` session is active in that repo (`.costslip/active.json`), each commit gets trailers: `Costslip-Session`, `Costslip-Cost` (server USD since the previous commit in this session), `Costslip-Model`, `Costslip-Requests`. No active session → no trailer, commit never fails. One active session per repo.
- Session state advances only in `post-commit`: if a commit is aborted after the message hooks run (e.g. signing failure), the cost is not lost — the next successful commit carries it.
- `costslip log [--branch X] [--json]` prints per-commit cost from trailers, totals per branch, and lists untagged commits separately.

## Measurements

All numbers below are from 17 Dec 2026, UTC, through Nexus Auto open-only (served model `deepseek-v4p1-flash-1214-ultrafast`). Raw notes: `notes/E1.md`, `notes/E2.md`, `notes/E3.md`, `notes/E5.md`.

### E1 — real cost of 10 tasks

10 real tasks across 3 repos, run with `costslip run --budget 0.40 -- claude -p ...`; all exit 0, produced edits/tests passed on re-run.

| metric | value |
|---|---|
| requests | 53 |
| server-reported cost (receipts) | **$0.115151** (~$0.0115/task) |
| Claude Code `total_cost_usd` | **$1.3953** (~12x server) |
| requests without server cost | 0 |
| `nexus claude usage` cost | `cost: null` (tokens only, no per-request/trace breakdown) |

### E2 — doctor on 4 broken setups

Four broken HOME setups (BOM, missing key helper / "Not logged in", pinned model 403, missing/truncated settings.json):

| metric | value |
|---|---|
| baseline `nexus claude status` catches | **2/4** (BOM and invalid JSON error; "Not logged in" and pinned model still show healthy/✓) |
| doctor detects | **4/4** |
| `--fix` repairs | **4/4** |
| first headless turn succeeds after fix | **4/4** |
| total turn cost | $0.008828 |

### E3 — proxy overhead

20 small streaming requests (`model: auto`, `max_tokens: 16`), alternating direct vs through the proxy (10 each):

| path | n | TTFT p50 | TTFT p95 | status |
|---|---|---|---|---|
| direct | 10 | 888.3 ms | 2087.9 ms | 10/10 HTTP 200 |
| via proxy | 10 | 853.7 ms | 1885.1 ms | 10/10 HTTP 200 |

Total cost for 20 requests: $0.000765. The proxy difference is within network noise — **no measurable overhead**.

### Clean install

`npm pack` installed into an empty folder (outside the repo), then `costslip doctor` (Result: OK; headless turn 1 request, $0.00455076) and `costslip run -- claude -p "Reply with exactly: pong"`: exit 0, reply `pong`, 1 request, server-reported cost **$0.00440230**, Claude Code `total_cost_usd` **$0.0471868** (**~10.7x**). Details: `notes/CLEAN-INSTALL.md`.

### E5 — `--budget 0.05` fuse

| metric | value |
|---|---|
| requests | 8 |
| total server cost | **$0.05408971** |
| budget | $0.05 → **EXCEEDED by $0.00408971** |
| request that crossed the limit | #8 (cumulative before $0.04699573) |
| requests after the limit | **0** |
| child stopped | SIGTERM, exit 143, `killedByBudget: true` |

## Honest limitations

- **Server-reported, not independently verified**: costs come from the `cost` field the Fireworks API returns in `message_delta`. Costslip does not estimate costs and reports `no server cost` when the server omits it. The receipt is a local file; the git trailers are **self-attested** by your own hooks and can be edited by anyone with commit access.
- **Budget overshoot up to 1 request**: cost is known only after a request finishes, so `--budget` stops the child after the request that crosses the limit. Overshoot is at most the cost of that one in-flight request (E5: $0.00408971 over).
- **One active session per repo**: `.costslip/active.json` holds a single session; `costslip run` refuses to start when another live session marker exists (pass `--force` to override).
- **Reasoning tokens are not separated**: usage is recorded as the server reports it (input/output/cache); there is no breakdown of reasoning vs visible output tokens.
- **Safety checks are not visible**: the proxy only sees HTTP traffic to the inference API. It cannot see Claude Code's local permission prompts, tool-use approvals, or policy decisions.
- `--summary` adds one extra paid `auto` request per session and summarizes only receipt metadata (no prompts or code content).
- Receipts are gitignored and local; they are not a billing system of record.

## Model settings (Nexus Auto)

Costslip targets Nexus Auto; our tests ran with open-only active (providers: `fireworks`). In `~/.claude/settings.json`:

- `model` should be `auto` / `auto[1m]` — a pinned model returned 403 in our setup. `costslip doctor` checks this and `--fix` resets it to `auto[1m]`.
- Auth should use `apiKeyHelper` (e.g. `nexus key export`), not a plaintext `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` in `env`.
- `settings.json` must be valid JSON without a UTF-8 BOM.
- `costslip run` overrides only `ANTHROPIC_BASE_URL` via a per-process temp `--settings` file; the global settings file is left untouched.
- Setup recipe: `NEXUS_CLAUDE_KEY_HELPER=always nexus claude on` and `nexus auto --providers fireworks`.

## Prior art

- **ericjuta/omp-fireworks-nexus** ([link](https://github.com/ericjuta/omp-fireworks-nexus)) — OMP provider for Nexus router aliases that already captures served model and cost (for OMP, not Claude Code); Costslip applies the same idea to Claude Code and adds receipts, budget fuse, doctor and per-commit trailers.
- **LiteLLM v1.115.0-rc.1** ([link](https://github.com/BerriAI/litellm/releases/tag/v1.115.0-rc.1)) — BerriAI's LLM gateway/proxy and SDK across many providers, with spend tracking, spend budgets/alerts, and an Admin UI.
- **evidtrail** ([link](https://github.com/ceccode/evidtrail)) — TypeScript CLI and GitHub Action that stamps commits with AI provenance trailers (`AI-Mode:`, `Assisted-by:`, optional `AI-Session:`) via a git hook and verifies them in CI.
- **git-ai** ([link](https://github.com/git-ai-project/git-ai)) — open-source Git extension that tracks AI-generated code, linking each AI-written line to the agent, model, and prompts in Git Notes and preserving it through rebase/squash/cherry-pick.
- **Agent Trace** ([link](https://agent-trace.dev)) — open, vendor-neutral specification (v0.1.0 RFC, maintained by Cursor with partners) for a JSON Trace Record format attributing AI-generated code at file/line granularity with model IDs, hashes, and VCS revision info.

## Hackathon

- **Builder**: aoyamari
- **Track**: Indie
- **Coding agent**: Claude Code via Fireworks Nexus
- **Model option**: auto

## Built with Nexus

This repository was built and dogfooded through `costslip run` via Fireworks Nexus Auto. Cost metering of dogfood sessions (receipts + git trailers) started on Day 3 (17 Dec 2026), so the earlier Day 2 commits have no `Costslip-*` trailers and appear as untagged below. Latest `costslip log` output for this repo (regenerated before this commit):

```
branch: HEAD
commit | date (UTC) | cost (USD) | req | model | session | subject
c08c878 | 2026-12-17 15:16:26 | $0.00815963 | 2 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3b step 4: linked issues with exact meanings, soften 403/tagline, add clean-install numbers
6d9c066 | 2026-12-17 15:16:18 | $0.06549939 | 24 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3b step 3: verified prior art with links and accurate descriptions
370a460 | 2026-12-17 15:15:18 | $0.03494389 | 2 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3b step 2: MIT LICENSE and package.json files allowlist
6698994 | 2026-12-17 15:15:10 | $0.03902542 | 5 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3b step 1: refuse concurrent run on live session marker unless --force
764e0a5 | 2026-12-17 14:50:11 | $0.03660086 | 3 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3 report
8f45290 | 2026-12-17 14:49:59 | $0.00918427 | 4 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3 step 6: E4 dogfood trailer coverage and total log
2833e6d | 2026-12-17 14:49:47 | $0.01618867 | 6 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3 step 5: clean install from npm pack (doctor + one turn)
3ab91ec | 2026-12-17 14:49:25 | $0.01167661 | 3 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3 step 4: README (problem, install, quickstart, measurements, limitations, prior art)
98c08b5 | 2026-12-17 14:49:03 | $0.04783112 | 12 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3 step 3: optional run --summary (model auto, cost in receipt, fail-open)
d6f00de | 2026-12-17 14:48:25 | $0.02862614 | 11 | deepseek-v4p1-flash-1214-ultrafast | 20261217T144720Z-60947b | Day 3 step 2: advance hook state in post-commit so aborted commits keep cost
Total (tagged): 10 commit(s), $0.29773600, 72 request(s)
Untagged commits (no trailer, counted separately): 14
  72349a8 2026-12-17 Day 2 report
  5f9722f 2026-12-17 Day 2 step 6: E2/E3/E5 experiments, doctor 403 fast-fail + helper fallback, README
  94dd7df 2026-12-17 Fix doctor proxy deadlock (async spawn), add restore/receipt test
  44dea8f 2026-12-17 Day 2 steps 4-5: proxied doctor turn, --restore, model-pin check, fail-open/hook/log tests
  9d18263 2026-12-17 Revert accidental hook test commits (a.txt)
  199d2ee 2026-12-17 Day 2 steps 2-3: git trailer hooks and costslip log
  b5ebd85 2026-12-17 third commit
  8bcfc22 2026-12-17 second commit
  2bf9421 2026-12-17 first commit
  69fc40e 2026-12-17 Day 2 step 1: dogfood script, signal/TTY-safe run, live receipt
  4830e8d 2026-12-17 Step 4: E1 results and D1 report
  7133893 2026-12-17 Steps 1-3: costslip run proxy, doctor, tests
  4a8028f 2026-12-17 Step 0: open-only toggle test notes
  ff574aa 2026-12-17 Init: title README, gitignore, setup notes
```
