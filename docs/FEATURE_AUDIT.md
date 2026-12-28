# Lemurix feature audit

_Audited 2026-12-27 against v0.2.0 (`f669768`). 53 source files, ~20.5k lines,
209 tests, zero dependencies._

## Verdict up front

**Core-complete.** For the daily coding-agent loop — explore, edit, run,
approve, recover, resume — Lemurix already covers what Claude Code, Codex,
Aider and opencode users touch every day, and its safety layer (env
scrubbing, at-rest redaction, hard instruction trust, command tiers,
`/audit`, `/rewind`) is ahead of most peers.

What is missing is concentrated in three places, none of them blockers:

1. **Extensibility** — no MCP client, no hooks, no custom commands/agents.
2. **Intelligence aids** — no semantic/codebase-index search, no nested
   per-directory rules, no LSP diagnostics, no built-in web search/fetch.
3. **Workflow polish** — no structured todo list for the model, no
   `git commit`/`PR` helpers, no $ cost estimates, no auto-update.

If you build anything next, build the P0s below. Everything else is taste.

---

## Inventory — what exists today

### Agent core

- Streaming tool-calling loop with step cap (`maxSteps`, default 40),
  provider failover with per-credential cooldowns, usage accounting per
  message and per model.
- Context compaction (`/compact`, plus automatic trim notes), context
  mini-bar in the header.
- Subagents: `task` tool spawns a read-only child that returns a summary;
  `/btw <question>` asks a side question in a throwaway session without
  touching main history.
- Input queue (up to 3) while a run is active; Esc cancels run + queue.

### Built-in tools (11)

| Tool | Notes |
| --- | --- |
| `read_file` | line ranges, workspace-contained |
| `write_file` | creates/overwrites, reports +additions/−deletions |
| `edit_file` | exact unique-match edits, CRLF-preserving |
| `list_dir`, `glob`, `grep` | skip credential-like files in walks |
| `run_command` | streamed output (300k cap), 120s timeout, process-group kill |
| `run_background` / `background_status` / `background_kill` | long-running jobs with completion notifications |
| `task` | read-only exploration subagent |

### Providers & models

- **56 providers**: free-keyless, free-with-key, trial-credit, PAYG and
  **10 local runtimes** (Ollama native protocol incl. `num_ctx`, LM Studio,
  llama.cpp, LocalAI, vLLM, SGLang, Aphrodite, KoboldCpp, text-generation-webui,
  GPT4All, Jan, Xinference, LMDeploy, LiteLLM).
- Dynamic model catalogs (cached, v5) with honest tiers — nothing marketed
  as free that isn't; vision capability gating (`vision_unsupported`).
- Multi-key pools per provider with cooldowns (`auth_error` 15m,
  `rate_limited` 5m), automatic failover across credentials → models →
  providers; health cache with picker markers; OpenRouter OAuth login
  (`/login`, headless `--oauth --headless`).
- Model picker: search/group/tabs, pins (favorites, persisted), per-provider
  context labels, last-choice memory.

### Permissions & safety

- Modes **Plan / Ask / Auto** (Shift+Tab, Alt+L lock): Plan is read-only;
  approvals render a diff preview with PgUp/PgDn scrolling; "allow this
  session" scopes to same file/command/folder.
- `classifyCommand` tiers: catastrophic always blocked (system-path
  `rm -rf`, `mkfs`, `dd` to devices, fork bombs, shutdown, writes into
  `/etc` or `~/.ssh`/`~/.bashrc`); risky asks in every mode (`sudo`,
  `rm -r`, `git reset --hard`, `git checkout -- .`, force-push,
  `curl|sh`, file uploads, `terraform destroy`, …). Nested `$(…)`,
  `bash -c`, `eval`, `xargs` payloads are inspected recursively.
- Path containment on canonical (symlink-resolved) paths, including
  not-yet-existing files. Credential-like files (`.env*`, `*.pem`,
  `id_rsa*`, `.ssh/`, `.aws/`, `.kube/config`, `auth.json`, …) always ask;
  `.env.example` templates exempt.
- **Shell env scrubbing**: credential-shaped variables and
  credential-bearing values (password URLs, pasted keys) never reach
  agent-run commands.
- **Secrets redacted at rest**: session files are `0600`; stored
  transcripts and `/export` mask API keys, tokens, JWTs, private-key
  blocks and `password=…` assignments. Optional `ui.redactOutput` masks
  the live transcript too (screen shares/recordings).
- **Hard workspace trust**: unseen/changed `AGENTS.md`/`LEMURIX.md`
  fingerprints are held back from the system prompt until `/trust approve`
  (subagents inherit the gate).
- `/audit` trail (denied/blocked/failed/outside/runs), `/rewind`
  checkpoints (`git stash create`, restore tracked files), `doctor
  --security` posture report. Terminal control sequences from untrusted
  text are stripped before rendering; clipboard writes are size-capped.

### TUI / UX

- **16 overlays**: model picker, login, approval, help, health dashboard,
  keys manager, rewind, theme, usage, audit, sessions, diff, context
  visualizer, background tasks, copy picker, queue editor.
- **38 slash commands** (below), fuzzy slash menu, `@file` mentions with
  menu + image attachments, `Ctrl+V` clipboard-image paste, `!<command>`
  direct shell, `Ctrl+X`/`/edit` external-editor handoff.
- Mouse: SGR selection with copy-on-release, wheel scroll, scrollbar
  click-to-page, per-block click-to-expand, double-click word /
  triple-click line select, header click-to-copy, user-message
  click-to-edit (branch-and-resend), session rename (F2) and two-press
  Delete.
- Transcript find (`Ctrl+F`), reverse history search (`Ctrl+R`), OSC 8
  clickable file paths in tool output, OSC 777 notifications for long
  runs, stacked toasts, rotating composer hints, 3 themes
  (night/paper/ocean, persisted), reduced-motion and ASCII modes.

### Sessions & memory

- JSON sessions in the user data dir (`0600`), resume/continue by unique
  id prefix, searchable session browser (`Alt+S`), auto-titles from the
  first prompt, rename/delete (current session protected).
- `/undo` (drop last exchange, restore prompt), `/rewind` checkpoints
  (last 20 per session), edit-and-resend branching, persisted per-item
  expansion state, `/export` to Markdown.
- Project memory: `/remember` appends to the instruction file,
  `/memory` shows it, `/init` generates `LEMURIX.md`, `/prime` dumps
  tree + instruction files into context.

### CLI & headless

- Subcommands: `run/chat/tui/resume/models/providers/login/logout/keys/
  config/sessions/doctor/limits/help/version`.
- Print mode with streaming Markdown; `--json` NDJSON event stream
  (`request_start`, `text_delta`, `tool_start`, …); stdin prompts;
  `--auto/--plan/--model/--allow-outside/--session/--resume/--continue`;
  documented exit codes (0/1/2/130).
- `doctor` runs ~19 checks (Node, dirs, perms, shell/git/PATH, every
  stored key masked, `--deep` live probes, `--security` audit).

### Slash commands (38)

`help model retry undo rewind btw login logout keys mode new resume
sessions compact init prime export add-dir providers health limits
status usage audit trust verbose think theme copy queue diff edit
context tasks remember memory plan quit`

---

## Gap analysis vs peer agents

| Capability | Lemurix | Peers (Claude Code / Codex / Aider / opencode / goose) | Assessment |
| --- | --- | --- | --- |
| MCP client (stdio/HTTP servers) | ✗ | ✓ table stakes | **Biggest gap.** Ecosystem unlock; every serious agent ships it now. |
| Built-in web search/fetch tools | ✗ (curl via shell only) | ✓ | Agents constantly need docs; shell + scrubbed env is a workaround, not a tool. |
| Structured todo/task list for the model | ✗ (`/tasks` covers background jobs only) | ✓ TodoWrite-style | Long-horizon reliability feature; cheap to add. |
| Custom slash commands | ✗ | ✓ | Users love shareable prompts/workflows. |
| Hooks (pre/post tool, on-send) | ✗ | ✓ | Power-user automation; also a safety lever. |
| Custom subagent definitions | ✗ (one read-only explorer) | ✓ | Nice-to-have once MCP/hooks exist. |
| Semantic / indexed codebase search | ✗ (lexical grep/glob) | ◐ varies | Grep is fine at small/medium repos; embeddings help monorepos. |
| Nested per-directory rules | ✗ (workspace root only) | ✓ | Monorepo ergonomics; small change. |
| LSP diagnostics after edits | ✗ | ◐ | Verify-via-tests covers most of it today. |
| Git commit / PR helpers | ✗ | ◐ | `/diff` + checkpoints exist; commit/PR is shell work. |
| $ cost estimates | ✗ (tokens + OpenRouter limits only) | ◐ | Catalog pricing would enable it in `/usage`. |
| Session fork / share link | ◐ (edit-branch ≈ fork; export md) | ◐ | Adequate. |
| OS-level sandbox | ✗ (documented non-goal; approval layer) | ◐ | Container/VM guidance exists; real sandbox is a big build. |
| Auto-update check | ✗ | ◐ | `doctor` hint suffices at current release cadence. |
| Voice input, i18n UI, plugins | ✗ | ◐/✗ | Niche; skip. |
| Telemetry | ✗ (deliberate) | ◐ | Keep it absent — it's a feature. |

---

## Recommendations (prioritized)

### P0 — table stakes / highest leverage

1. **MCP client** (stdio first, HTTP second; tools namespaced into the
   tool list; servers configured in `config.json`, surfaced in
   `/providers`-style listing). _Effort: L._ This is the one feature
   whose absence now reads as "not a serious agent".
2. **Built-in `web_search` / `web_fetch` tools** — keyless-friendly
   backends, results wrapped as untrusted data (same framing as file
   contents), trust gate unaffected. _Effort: S–M._
3. **Model todo list** — a `task_list` tool (add/update/complete) rendered
   as a compact checklist in the transcript and persisted on the session;
   distinct from background-task `/tasks`. _Effort: S–M._

### P1 — depth and delight

4. **Hooks + custom slash commands** — `~/.lemurix/commands/*.md` prompt
   files and config-declared shell hooks (with the same env scrubbing +
   redaction). _Effort: M._
5. **Nested rules** — walk up from cwd collecting instruction files
   (nearest last, budget-capped), fingerprint the whole set for trust.
   _Effort: S._
6. **Post-edit verification hook** — optional configured check command
   (`ui.verifyCommand`, e.g. `npm test`) run after edit batches, result
   appended to the turn summary. _Effort: S–M._
7. **`/commit` and `/pr` helpers** — approval-gated git commit with
   generated message; PR via `gh` when present. _Effort: S–M._

### P2 — polish, only if the mood strikes

8. **$ cost estimates** in `/usage` from catalog pricing where known.
9. **Session fork** as a first-class command (edit-branch covers 90%).
10. **Update hint** in `doctor` (compare npm latest; never auto-install).

### Explicitly not needed

- Telemetry/analytics (absence is a selling point), plugin marketplace,
  GUI/web frontend, voice, i18n, OS sandbox (documented non-goal —
  approvals + scrubbing + redaction + trust is the model).

## Bottom line

Lemurix v0.2.0 does not need *more core* — the loop, tools, providers,
permissions, sessions and TUI are complete and, in safety, ahead of peers.
It needs *more surface*: MCP above all, then web tools and a todo list.
Ship those three and the honest answer to "have we got what we need?"
becomes yes.

## Implementation status (2026-12-27)

All P0–P2 items above have shipped:

- **P0** — MCP client (`src/mcp/client.js`, stdio + streamable HTTP,
  tools namespaced `mcp__<server>__<tool>`, always-ask approvals,
  `/mcp` surface); `web_search` / `web_fetch` (`src/tools/web.js`, Brave
  when configured else keyless DuckDuckGo Lite, metadata-host refusal,
  results framed as untrusted data); `todo` tool (`src/tools/todo.js`,
  session-persisted checklist distinct from background `/tasks`).
- **P1** — shell hooks (`preTool`/`postTool`/`onSend`, JSON payload on
  stdin, credential-scrubbed env) and Markdown custom slash commands
  (`~/.config/lemurix/commands/`, `.lemurix/commands/`); nested
  instruction rules merged repo-root-down with a whole-set trust
  fingerprint; `ui.verifyCommand` post-turn check; approval-gated
  `/commit` and `/pr` (gh) helpers.
- **P2** — `/usage` $ cost estimates from catalog pricing where known;
  first-class `/fork`; `doctor` npm update hint (read-only).

Slash commands: 42. Built-in tools: 14. Tests: 222 passing.
