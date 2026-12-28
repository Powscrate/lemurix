# Architecture & contributing

Lemurix is plain Node.js ESM with **no runtime dependencies** and no build step. That keeps the install tiny, startup fast and the whole codebase readable in an afternoon.

## Request flow

```text
                 ┌────────────────────────────────────────────────────────────┐
                 │ CLI: lemurix [prompt]  /  TUI: composer + overlays            │
                 └───────────────┬───────────────────────────────┬────────────┘
                                 │ one-shot (cmdRun)             │ interactive (TuiApp)
                                 ▼                               ▼
                 ┌────────────────────────────────────────────────────────────┐
                 │ runAgent()  src/agent/loop.js                              │
                 │  prompt → session.messages → trim context → candidates     │
                 └───────┬───────────────────────┬──────────────────────┬─────┘
                         │ resolveCandidates     │ streamChat           │ executeTool
                         ▼                       ▼                      ▼
              ┌────────────────────┐  ┌────────────────────┐  ┌─────────────────────┐
              │ catalog + router   │  │ client.js          │  │ tools/index.js      │
              │ live/cached models │  │ fetch SSE, usage,  │  │ permissions.authorize│
              │ autoOrder failover │  │ tool_calls, errors │  │ → execute → result  │
              └────────────────────┘  └─────────┬──────────┘  └─────────┬───────────┘
                                                ▼                       ▼
                                      OpenAI-compatible APIs   files · search · shell
                                                │                       │
                                                └──── events (emit) ────┘
                                                           ▼
                                              TUI onAgentEvent / print logger / NDJSON
```

## Agent loop (`src/agent/loop.js`)

`runAgent({ prompt, session, store, config, permissions, workspace, emit, signal, modelSpec, catalog })`

1. Optionally appends the user message, sets a title, saves the session. A hidden prompt (e.g. `/init`) stores a short `displayText` so transcript replay and `/retry` show the label instead of the full injected prompt. Passing `prompt: null` reuses the trailing user message (used by `/retry`).
2. Loads the catalog via `getCatalog()` if not supplied and resolves candidate models via `resolveCandidates()`, passing the merged `avoid` map: global cooldowns from `healthCooldowns()` overridden by session cooldowns in `session.modelCooldowns`.
3. For each step (up to `maxSteps`, default 40):
   - Orders candidates: the model that succeeded last step first (if any), then the original chain.
   - For each candidate, computes a per-model context budget, trims raw history (`src/agent/context.js`), and converts it to wire format (`toApiMessages`). The system prompt is rebuilt per turn from `src/agent/prompt.js` (workspace, git branch, date, mode, `LEMURIX.md`/`AGENTS.md`/legacy `FUSE.md`, compacted summary).
   - Calls `streamChat()`. Text/reasoning deltas are emitted live.
   - On a fallback-able error (rate limit, auth, 402, 5xx, network, 404/model, 403 plan/tier restriction, context, unsupported tools/request), emits `request_reset` + a `notice` and tries the next candidate. Model-specific failures record a cooldown both in `session.modelCooldowns` and in the cross-session health cache via `recordModelFailure()` (upstream 429: 3 min, other 429: 5 min, model-not-found/tier/tools: 24 h; provider-wide errors such as auth/payment/network are not recorded as model health). Later auto chains skip cooling models. If the failed candidate was the last one, retryable errors (429/5xx) are retried up to twice with abortable backoff (honouring small `Retry-After`) provided nothing streamed yet.
   - On success, clears that model's cooldown, records success + latency in the health cache via `recordModelSuccess()`, appends the assistant message (content, tool calls, reasoning, usage, spec, routed upstream model if different, duration), updates usage counters and saves.
   - Executes tool calls **sequentially** through `executeTool()` so approvals and mutations are deterministic and history order matches call order. Each tool result is appended and saved immediately. Two tools are special: `task` runs a read-only subagent (`runSubAgent`: throwaway session, plan-mode permissions with no approver, schemas filtered to `read_file`/`list_dir`/`glob`/`grep`, depth-guarded) and returns its summary as the tool result; `run_background` starts a detached process from the registry in `src/tools/background.js`, and completions are drained once per turn (`emitBackgroundNotices`) plus by the TUI ticker between turns.
   - On cancellation during tools, synthetic "Cancelled by user" tool results are added for skipped calls so the stored transcript remains a valid chat history. During a cancelled stream, `request_reset` removes the partial bubble.
4. Emits `done` with the reason (`complete`, `cancelled`, `max_steps`, `error`) and turn usage.

### Events

| Event | Payload | Consumers |
| --- | --- | --- |
| `notice` | `level` (`info`/`warn`/`error`), `message` | info line / warning / footer toast |
| `request_start` | `spec`, `providerId`, `model`, `step`, `isFallback` | creates a streaming assistant item / spinner |
| `request_reset` | `reason` | discards in-progress text for the failed candidate |
| `reasoning_delta` | `delta`, `spec` | streaming reasoning |
| `text_delta` | `delta`, `spec` | streaming Markdown |
| `request_end` | `spec`, `usage`, `finishReason`, `durationMs`, `estimated`, `resolvedModel` | finalises streaming item metadata; records actual upstream model for routers |
| `assistant_done` | `message` (persisted assistant message, optional `routedModel`) | replaces streaming item, updates context meter |
| `tool_start` | `id`, `name`, `args`, `summary`, `parseError` | adds a running tool card |
| `tool_output` | `id`, `stream` (`stdout`/`stderr`), `text` | live tail on running command cards |
| `tool_end` | `id`, `name`, `ok`, `isError`, `denied`, `content`, `meta`, `durationMs` | finalises tool card; errors expand automatically |
| `error` | `message`, `code`, `provider`, `model` | error box |
| `done` | `reason`, `spec`, `usage`, `error?` | clears running state, final summary |

`--json` prints these events as NDJSON verbatim.

### Context management

- Token estimates use ~3.6 characters/token plus per-message overhead and tool schema size; provider `usage` wins when present.
- `trimMessages()` first shortens older tool outputs (keeping the most recent six intact), then drops whole message groups (user turn, or assistant tool-call chain with its tool messages) so a tool message is never left without its call.
- If trimming happened, the system prompt gains a conversation note telling the model to re-read files if it needs old details.
- `/compact` calls the current model with a dedicated summarisation prompt, stores `session.summary`, clears `session.messages`, and the loop appends `# Earlier conversation summary` to future system prompts. The TUI shows the summary as a notice; `/export` includes it.

## Permissions (`src/permissions.js`)

`PermissionManager.check()` is pure; `authorize()` asks the approver when needed and remembers session approvals.

| Tool class | Plan | Ask | Auto | Outside workspace / sensitive |
| --- | --- | --- | --- | --- |
| Reads (`read_file`, `list_dir`, `glob`, `grep`) | allow inside, except sensitive target | allow inside, except sensitive target | allow inside, except sensitive target | ask (auto-denied without an approver) |
| Writes (`write_file`, `edit_file`) | deny | ask | allow inside | ask unless `allowOutsideWorkspace` |
| Shell (`run_command`) | deny | ask (risky shows warning) | allow normal; risky asks | cwd outside asks |

- Session approval keys: `write:<canonical-path>` covers writes and edits to that file, `sensitive:<path>` covers one credential file, `cmd:<exact command>` covers one command. For outside paths, approving for the session adds the containing folder to the session's allowed roots (shared with tools via `permissions.extraRoots`).
- `command classification` lives in `src/tools/shell.js`: `classifyCommand()` returns `blocked` / `risky` / `normal`. Blocked commands have no override path. Patterns are token/segment based with a quote-aware splitter, plus regex checks for redirects and remote-pipe-to-shell.
- Sensitive paths are detected by basename/segment/extension (`path-guard.js`). `.env.example`-style templates are exempt.
- `src/tools/preview.js` builds approval previews: unified diff for edits, `+` lines for new files, `$ command` for shell, pattern info for search. Preview generation is best-effort and never blocks a prompt.

## Providers

- `registry.js` — metadata for built-ins, model normalization, custom provider construction, built-in override merging. Tiers: `free`, `free-tier`, `trial`, `credits`, `freemium`, `local`, `custom`. OpenRouter requests identify the client as `X-Title: Lemurix` / `User-Agent: Lemurix/0.2.0`.
- `paths.js` — XDG config/data/cache/session paths under the `lemurix` app folder. `LEMURIX_CONFIG_DIR` / `LEMURIX_DATA_DIR` / `LEMURIX_CACHE_DIR` override them; legacy `FUSE_*_DIR` env vars are still honoured (new name wins when both are set). `migrateLegacyDirs()` runs once at CLI startup: when `~/.config/lemurix` (or data/cache) is missing or empty and the old `fusecode` folder exists, it copies files without overwriting (preserving modes such as `auth.json` `0600`) and leaves the legacy folder as a backup. Explicit env overrides disable migration.
- `oauth.js` — OpenRouter OAuth PKCE: `makePkce()` (verifier + S256 challenge), `buildOpenRouterAuthUrl()`, `exchangeOpenRouterCode()` (`POST /api/v1/auth/keys` with `{code, code_verifier, code_challenge_method:'S256'}`), `openRouterOAuth()` (temporary localhost callback server on any port, state check, denial/timeout/abort handling, exchange) and `openBrowser()`. The callback page uses the Lemurix Night Instrument palette (carbon `#0a0c0b`, paper `#ece9e0`, signal amber `#ffb000`) and keys are labelled `Lemurix`.
- `client.js` — `streamChat()` (SSE parser in `src/util/sse.js`), `listModels()`, `validateCredential()`, and `fetchOpenRouterKeyInfo()` (`GET /key` → plan, spend, `free_model_daily_requests`). Handles fragmented tool-call deltas, legacy `function_call`, reasoning fields, non-streaming JSON replies, empty usage, `stream_options`/`temperature` 400 retries, and connect timeouts. Timeouts are phase-aware: a headers deadline (30s cloud, 240s local — cold model loads legitimately take minutes), a per-chunk idle timeout while streaming, and transparent retries when a connection dies before any output was sent (stale keep-alive sockets / just-starting local servers). Cancellation uses `AbortSignal`; timeouts are separate from user aborts. **Ollama exception:** `native: 'ollama'` providers use the native `/api/chat` NDJSON transport with prompt-sized `num_ctx`, `keep_alive: '30m'`, native `thinking` streaming, and `/api/tags` + `/api/show` catalog enrichment (true context lengths) — fixing the OpenAI-shim failure modes (cold-load timeouts, context overflow, aggressive trimming). Local `model_not_found` never earns a cooldown (`health.js` v3 migration clears entries older versions poisoned for 24h).
- `errors.js` — maps HTTP/network failures to `ProviderError` with `code`, `retryable`, `fallback`, `retryAfter`, redacted detail, and parsed `errorType`/`providerCode`. `extractErrorInfo()` also reads OpenRouter's `error.metadata.raw` upstream detail, which is preferred as the error detail and included in 429 messages. HTTP 401 is `auth_error`, but 403 is only an auth error when the body actually mentions the key/credentials; plan restrictions such as Mistral's `tier_not_allowed` become `tier_not_allowed`, other refusals become `forbidden`, and 402 becomes `payment_required`. Auth/payment/tier/rate-limit/context/tools/model-not-found/network codes drive loop behaviour and hints.
- `catalog.js` — `modelsForProvider()` returns `{models, source: live|cache|static|offline, configured, error}`. Live lists are merged with curated metadata (recommended models first; retired static models dropped while a live list is available) and aliases are collapsed by `dedupeAliasModels()` (Mistral's 20+ alias rows become 6 families). Non-chat model IDs (whisper, TTS, embeddings, rerank, moderation, image, …) are filtered. OpenRouter uses its public catalog filtered to free, tool-capable text models. Cache lives at `~/.cache/lemurix/models.json` for 12 hours; `CACHE_VERSION` is 3.
- `health.js` — cross-session model health cache at `~/.cache/lemurix/health.json` (`0600`, best-effort atomic writes, capped at 400 models). `recordModelSuccess()` / `recordModelFailure()` update entries; `healthCooldowns()` feeds the router's `avoid` map; `healthSnapshot()` / `modelHealth()` feed the picker and doctor; `clearModelHealth()` resets. Cooldowns: `rate_limited` 5 min (3 min when the detail says "temporarily rate-limited upstream"), `tier_not_allowed` / `model_not_found` / `tools_unsupported` 24 h. Provider-wide codes are ignored so health stays about the model.
- `router.js` — explicit candidate first, then the auto chain; skips unconfigured providers. For OpenRouter it adds up to four concrete free models (recommended first, cooldown-aware) followed by `openrouter/free` as a safety net; for other providers it adds one model per provider and avoids duplicating an explicit candidate's provider. `avoid` (global health + per-session cooldowns) skips recently failed models — including the OpenRouter router when another provider is available — in the auto chain, falling back to ignoring cooldowns if that would leave zero candidates, so it never dead-ends. Returns `notes` describing why an explicit request was skipped. Cache format version lives in `catalog.js` (`CACHE_VERSION`) and is bumped when model ordering/flags change so stale caches refresh automatically.

### Adding a built-in provider

1. Add an entry to `BUILTIN_PROVIDERS` in `src/providers/registry.js` and to `PROVIDER_ORDER` (and `DEFAULT_CONFIG.autoOrder` if it should participate in `auto`). Required fields: `id`, `name`, `baseUrl`, `envKeys`, `tier`, `tierLabel`, `requiresKey`, `freeNote`, `staticModels`, optional `needsAccountId`/`accountIdEnv`/`local`/`headers`.
2. Each static model: `{ id, name, context, free, recommended, tags, note }`. `free: true` shows a FREE badge; `free: false` uses the provider's tier badge.
3. If the provider is not OpenAI-compatible, add a branch in `client.js` instead (all current providers are compatible).
4. Add it to `PROVIDER_COLORS` for its dot/chip colour in `src/ui/theme.js`.
5. Extend `test/providers.test.js` (registry entry, validation path if special) and optionally `test/agent.test.js` for failover.

No network code is needed for a standard OpenAI-compatible provider: `/models`, `/chat/completions`, streaming and validation work automatically. Special cases (OpenRouter's public free filter, `/key` validation) are small hooks in `catalog.js` and `client.js`.

### Adding a tool

1. Write `execute(args, ctx)` in `src/tools/files.js` or a new module. Return `{ output, meta }`; throw `ToolError` for model-fixable problems. `ctx` provides `{ cwd, extraRoots, signal, permissions, onToolOutput }`.
2. Register the tool in `TOOLS` (`src/tools/index.js`) with a precise description and JSON schema. Add a `summarizeToolCall` case and, if it needs special approval rules, a branch in `PermissionManager.check()` and a preview in `src/tools/preview.js`.
3. Add unit tests in `test/`; add an agent test with `toolCallAnswer` from `test/helpers/mock-server.js`.

## TUI

The TUI is a small hand-written renderer rather than a React/Ink app, keeping startup instant and dependencies at zero.

- **`keyboard.js`** — `KeyStream` converts raw stdin chunks into semantic keys. Handles arrows, Home/End, PgUp/PgDn, Shift+Tab/Shift+↑↓, Alt+Enter, F1 (`\x1bOP` / `\x1b[11~`), Alt+M / Alt+S (`\x1bm` / `\x1bs`), Ctrl+G (`\x07`), word movement, Ctrl+P/Ctrl+N as dedicated history keys, SGR and legacy X10 mouse reports (wheel 64/65 plus left-button press/drag/release with 0-based coordinates for transcript text selection), UTF-8, control keys, lone Esc timers, and bracketed paste (including split end markers). Ctrl+B / Ctrl+F are mapped from `\x02` / `\x06` to `ctrl-b` / `ctrl-f` for the picker filters. Unknown CSI sequences are swallowed gracefully. The app enables SGR mouse reporting (`?1000h` + `?1002h` button-event tracking + `?1006h`) so the wheel scrolls the transcript and mouse drags select text (highlighted via `applyAnsiBg` in the renderer, copied on release through the clipboard layer; `Shift+drag` still bypasses to terminal-native selection in most terminals); it is disabled on exit (set `ui.mouse: false` to opt out). The selection is anchored to a press-time frame snapshot plus the anchor row's text (`_trackSelection()` in `flush()`), so streaming output that scrolls the transcript keeps the highlight glued to the right text and release copies from the snapshot — selections survive live streaming. `Ctrl+F` opens transcript find over the rendered lines (`computeFindMatches` in `render.js`): every match is highlighted in place (current match in solid accent), Enter/Ctrl+N and Ctrl+P move between matches by adjusting `state.scroll`, and a slim bar above the composer shows `current/total` (matches are stashed on `state._find` during render for the key handler).
- **`mentions.js`** (`src/util/`) — `@file` mentions: `findMentions`/`activeMention` tokenising, a bounded lazy workspace index (`listWorkspaceFiles`, skips dependency/build/hidden dirs) with ranked fuzzy matching (`filterMentionFiles`), and strict expansion (`expandFileMentions`): only files inside the workspace roots (via `path-guard` realpath containment), never credential-like/binary/oversized files, per-file 16k / total 48k char caps; missing paths pass through untouched for the model's own tools. Image mentions (png/jpg/gif/webp, magic-byte sniffed via `imageMediaTypeFromBytes`, ≤10 MB and ≤6 per prompt) become `[image: path]` placeholders plus base64 `images` on the stored user message; `toApiMessages` emits OpenAI `image_url` parts, the native Ollama transport converts them back to its `images` array, and `runAgent` gates image turns to `modelSupportsVision` candidates (explicit `vision` flags win over a family heuristic) with a plain-language error when none is connected. The TUI expands in `startAgentTurn` (transcript shows the typed text via `displayText`; attachment notices are transcript items), the CLI in `cmdRun`; retries skip re-expansion because the stored user content is already expanded. Queue management lives in the `queue` overlay (`Alt+Q` / `/queue`: Shift+↑↓ reorder, Enter edits in the composer, ⌫ removes; auto-closes when the queue drains); the model picker remembers tab+query for the session (`state.pickerMemory`, synced in `handleModelKey`).
- **`editor.js`** — pure editing helpers (surrogate-pair aware) and `layoutInput()` which wraps text to visual rows with offsets back to the string, tracks the cursor across newlines/hard wraps, and windows rows.
- **`render.js`** — pure frame rendering:
  - `renderHeader` (brand pill **◆ LEMURIX**, workspace + `⌁ <git branch>` when in a repo, mode pill, model chip, optional context chip) and `renderFooter` (contextual hints, context meter, scroll state, elapsed run time + queued count, toasts). Hint items are appended in priority order only while they fit beside the right-hand status, so `ctx N%` / `◆ 42s · N queued` is never pushed off-screen. Toasts take precedence over overlay hints so picker feedback (pin/unpin, "no favorites yet") stays visible. `renderFooter` runs after overlay rendering so layout metrics such as approval diff scrollability are available on the first frame. The header pill width is measured dynamically so the longer **LEMURIX** wordmark never breaks alignment on narrow terminals.
  - Item renderers for user turns, streaming/final assistant Markdown (via `markdown.js`, which handles headings, emphasis, inline code, fenced code with `highlight.js`, lists/tasks, blockquotes, tables and horizontal rules), tool cards, notices/error boxes and the home screen. Markdown rendering is **streaming-safe**: a partial heading such as `## ` or a fence line with unusual trailing text is rendered literally and always advances the block loop (this used to be an infinite loop during streaming); inputs are capped at 200k characters and 2,500 rendered lines with a visible `… response truncated in view` marker. The TUI also installs `uncaughtException`/`unhandledRejection` handlers that restore raw mode, the alternate screen and mouse reporting before exiting, so a crash never leaves the shell stuck.
  - Overlays: model picker, login, approval, help, sessions, copy viewer, queue manager, provider health dashboard (`buildHealthRows()` groups providers into Cooling down / Degraded / Ready / Offline / Not configured from chips + catalog + `healthSnapshot()`; `r` refreshes, `x` clears a provider's cooldowns via `clearProviderCooldowns()`); plus the slash-command menu, reverse prompt-history search (`renderHistorySearch`, rendered just above the composer), and composer (`computeComposer` shows `N queued: "…"` in its top border while a run is in flight). The approval modal publishes `_previewRows` / `_previewBudget` / `_maxPreviewScroll` and shows above/below line indicators when its diff scrolls. `filteredSessions()` powers search in the sessions overlay. The login modal shows `Browser sign-in: press Ctrl+O` for OpenRouter and a `Waiting for OpenRouter authorization in your browser…` spinner with `Esc cancel browser sign-in` while OAuth is pending.
  - Branding: `src/ui/logo.js` builds the 5×6 pixel **LEMURIX** wordmark and ASCII fallback (used by both `--help` and the TUI home screen); `src/ui/theme.js` defines the Night Instrument design system: carbon surfaces (`#0a0c0b` background, `#111413`/`#161a18`/`#1e2421` panels), warm paper text (`#ece9e0`), signal-amber lemur-eye accents (`#ffb000` / `#ffd25e`), phosphor mint (`#3ecf8e`) reserved for live/success and steel cyan (`#6fc3df`) for tooling — one hero accent, no rainbow gradients. `render.js` adds motion on top: an orbit-block spinner (`▘▝▗▖`), breathing accent pulses, a spectrum shimmer sweeping through live status lines (`shimmerText`), an energy pulse travelling along the composer top border while the agent runs, and a one-time amber sheen sweep across the home wordmark; the 90ms tick in `tui.js` drives these via `needsAnimation()` (running/compacting/catalog-loading/home-entrance only, so an idle transcript never churns); `ui.animations: false` disables all motion in both the renderer and the tick. UX affordances in the same pass: home example prompts (`EXAMPLE_PROMPTS`, `Alt+1…3` inserts), no-provider send intercept that opens login setup while preserving the draft, `lastTurnFailed()` powering the footer's Enter-retry hint and Enter-on-empty retry, and a context mini-bar in the footer. The home screen uses the new wordmark, tagline and a compact `◆ LEMURIX` pill when space is tight; the transcript labels assistant turns **Lemurix** and the composer placeholder says `Ask Lemurix…`.
  - Model picker rows show a gutter marker (selection pointer, `★` for favorites, `!` for recent health failures), title filters (`[free]`, `[★ only]`, search query), status notes (`rate-limited recently`, `failed recently`, `needs key`, `fallback router`, `recommended`), footer hints and explanatory empty states.
  - `renderFrame()` always returns exactly `height` rows of `width` visible cells. Background home content is hidden behind modals; transcript stays visible around them.
  - Every untrusted string (model output, files, command output, previews, titles, paths) passes through `sanitizeTerminal()`; with `NO_COLOR` the output contains no escape sequences at all. Tests assert this.
- **`tui.js`** — `TuiApp` owns state, terminal lifecycle (alternate screen, raw mode, bracketed paste, mouse reporting, hidden cursor, synchronized output `?2026`, SIGWINCH, SIGTERM/SIGHUP cleanup), a 16 ms throttled full redraw, a 90 ms ticker for spinners/toasts, background catalog/session loading, key routing, overlays, agent events, compaction and slash commands. `/undo` trims the last user exchange from both `session.messages` and transcript items and restores the typed prompt into the composer; runs lasting ≥10s emit an OSC 777 desktop notification on completion (`ui.notify`: `auto` | `bell` | `off`). `Ctrl+X` / `/edit` edits the composer draft in `$VISUAL`/`$EDITOR`: the TUI suspends (leaves alt screen + raw mode, detaches the key reader), runs the editor synchronously on a `0600` temp file, then resumes and repaints. `/diff` opens a scrollable overlay from `getWorkingTreeDiff` (git diff vs HEAD or the index on fresh repos, shortstat summary, untracked names; honest "not a git repository" toast otherwise). The sessions overlay renames inline with F2/Alt+R (`SessionStore.rename`, live-updates the open session's title too). `/context` renders `buildContextReport` (segment estimates vs the last provider-reported usage, role tallies, instruction-file status from `listInstructionFiles`); `/tasks` manages the background registry (kill/output/clear, output reuses the diff overlay with a custom title); `/remember` appends via `rememberNote` in `prompt.js` (first existing instruction file wins, bullets under "## Remembered", refused in Plan mode); `/plan` toggles read-only mode and the footer leads with a PLAN hint while active.
  - **Scrolling model:** `renderFrame()` records `state.maxScroll` (rendered transcript height minus viewport) and draws a right-edge scrollbar (`scrollTrack` / `scrollThumb`) when there is scrollback. `state.scroll` counts lines up from the bottom (0 = follow live). Mouse wheel, PgUp/PgDn, Up/Down on an empty prompt, and Home/End on an empty prompt move scrolling; Ctrl+P/Ctrl+N and Up/Down while typing or browsing history handle prompt history. Esc (empty prompt) or End jumps back to live. Overlay lists also accept the wheel and Ctrl+P/N; long approval diffs scroll with PgUp/PgDn and Shift+↑/↓ via `overlay.previewScroll`.
  - **Model picker grouping:** `buildModelEntries()` labels each model with an explicit strict free flag (`model.free === true` or local provider), joins `config.favorites` and `healthSnapshot()` statuses, and assigns a group: `favorites` (pinned models, any tier), `free_top` (best free model per provider, providers in registry order), `free_more` (all remaining free models), `other_connected` (e.g. Mistral FREEMIUM, NVIDIA credits) and `other_locked` (unconnected, non-free). `buildPickerRows()` inserts the section headers around those groups. Mistral/NVIDIA never enter the free groups. `pickerFilteredEntries()` applies `freeOnly` (`Ctrl+F`), `favoritesOnly` (`Ctrl+B`) and search (including health/favorite keywords); `Ctrl+T` toggles a favorite, persists `config.favorites` with `saveConfig()`, and rebuilds the overlay keeping the selection.
  - **Commands:** `startAgentTurn()` accepts `displayText`, `appendUserItem` and `appendSessionUser` so `/retry` can re-run the trailing user message without duplicating it; `/limits` calls `fetchOpenRouterKeyInfo()`, appends formatted lines + warnings as notices and toasts; OpenRouter login starts `openRouterOAuth()` with an abort controller wired to `Esc`/dispose and feeds the returned key into the normal validation/save flow.
  - **Ergonomics:** `detectGitBranch()` reads `.git/HEAD` (including linked worktrees) without spawning a process; `historyFromSession()` seeds prompt history from the resumed session. Global shortcuts route `F1` (help), `Ctrl+G`/`Alt+M` (toggle model picker), `Alt+S` (sessions) and `Ctrl+R` (reverse-i-search over `input.history`, filtering, cycling and restoring the draft on `Esc`). While `running`, `Enter` queues up to 3 follow-up prompts (`state.queued`); `drainQueue()` starts them in FIFO order when the current turn ends, and `abortRun()` drops them.
- **State shape** (also mirrored in tests): `items[]` is the display transcript (`user`, `assistant`, `tool`, `notice`), `overlay` is the single active modal, `running`/`compacting` gate submissions, `runStartedAt`/`queued` drive the footer elapsed/queue display, `historySearch` holds reverse-i-search state, `gitBranch` drives the header, `input` is the composer plus history, and `context` feeds the header/footer meter.

### Rendering invariants

1. A frame has exactly `rows` lines joined with `\r\n` (raw mode output), each padded/truncated to `cols` visible columns so redraws erase stale content.
2. Wide characters count as two columns (`stringWidth`); `wrapAnsi()` preserves SGR state across line breaks.
3. Modals fit inside the body height (lists are windowed around the selection). Below 44×12 the UI shows a resize message.
4. The composer is at most 9 rows (slash menu + 6 input rows + borders); the reverse-history box is capped from the remaining height; body height is recomputed every frame.

### TUI event → state mapping

`request_start` creates a streaming assistant item; deltas append; `request_reset` removes it; `assistant_done` finalises it and updates the context meter; `tool_start` adds a running card; `tool_output` updates its live tail; `tool_end` finalises summary/meta/content; `done` clears running state and any stray streaming item. Loading a session rehydrates these items from stored messages (matching tool results to tool calls for summaries/args).

## Sessions

- `SessionStore` writes `~/.local/share/lemurix/sessions/<id>.json` atomically with `0600`. IDs look like `ses_<base36 time><random>`. Prefix lookup requires an unambiguous prefix (copy the full id or a longer prefix).
- Stored messages are OpenAI-shaped plus display metadata (`model`, `provider`, `usage`, `durationMs`, `reasoning`, `reasoning_details`, compact tool `meta`). Hidden prompts may carry `displayText` (shown in replay/retry). `at` timestamps and UI-only fields are stripped by `toApiMessages()`. Exported Markdown uses `# Lemurix session` / `## Lemurix` headings.
- Session fields include `summary` (after `/compact`), `lastUsedSpec`, `mode`, `model`, `usage`. `lemurix sessions show <id>` or `/export` renders Markdown.

## Testing

```bash
node --test test/*.test.js
npm run check
```

| File | Coverage |
| --- | --- |
| `test/core.test.js` | ANSI wrapping/painters, SSE parser, diff, Markdown, path guard/symlinks/sensitive files, file tools, grep/glob ignores, command classifier, shell execution/timeouts/abort, permissions, executeTool |
| `test/providers.test.js` | Registry/custom providers, streaming text & fragmented tool calls, field-retry logic, non-stream responses, error classification (including Mistral 403 `tier_not_allowed` vs bad-key 403, 402 no-budget, generic 403), listModels, OpenRouter validation, catalog merge/cache, alias dedupe, router chains, OpenRouter free filter, global cooldown avoidance |
| `test/agent.test.js` | Streaming turn, multi-tool loop, ask/session approvals, denials, plan mode, failover, unknown provider fallback, no-provider error, retry exhaustion, 403 tier hint, cancellation, malformed tool args, context trimming, wire conversion, prompt loading (`LEMURIX.md` wins, legacy `FUSE.md` still read), session store/export |
| `test/tui.test.js` | KeyStream (split sequences, pastes, lone Esc, wheel, Ctrl+B/Ctrl+F, F1/Ctrl+G/Alt+M/Alt+S), editor/layout, rendered frames for home/transcript/streaming/slash menu/model picker/login/approval/help/sessions with the **LEMURIX** brand, favorites/filters/health markers, git branch, scrollbar, elapsed/queue footer, history search, sessions search, approval diff scrolling, isolated `TuiApp` interaction tests (global shortcuts, Ctrl+R, prompt queue, sessions filter, approval scroll), `detectGitBranch`, OpenRouter OAuth waiting state, narrow sizes, sanitisation, CLI arg parsing/flags |
| `test/features.test.js` | Health cache cooldowns/expiry/tolerance, OpenRouter raw 429 detail, OAuth PKCE URL/exchange/localhost callback/denial/abort, limits formatting + `/key` API, `doctor --deep` live probes, CLI `models --free` and `limits --json`, FuseCode→Lemurix folder migration (modes preserved, idempotent) and legacy env override |

98 tests total. Mock OpenAI-compatible servers in `test/helpers/mock-server.js` make tests deterministic and offline. No test reads real user config or credentials (`LEMURIX_CONFIG_DIR`/`LEMURIX_DATA_DIR`/`LEMURIX_CACHE_DIR` are redirected to temp folders; legacy `FUSE_*_DIR` is still supported by `src/paths.js`).

## Design decisions & trade-offs

- **One protocol, many providers** over provider-specific SDKs: tiny code, instant support for any gateway, but provider quirks must be handled generically (optional field retries, non-stream JSON, legacy function calls, reasoning passthrough).
- **Sequential tool execution** over parallel calls: safer and easier to approve; slightly slower for batches of reads.
- **Hand-written TUI** over Ink/React: zero dependencies and full control over every cell, at the cost of maintaining layout code (guarded heavily by frame snapshot tests).
- **Permission layer, not OS sandbox:** portable and transparent; for hostile code use containers/VMs.
- **Full-frame redraw** at 16 ms throttle with synchronized output: simple and flicker-free on modern terminals; a diff renderer could be added later for very slow links.

See the README's roadmap for what is intentionally not here yet.
