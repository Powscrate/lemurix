# Lemurix

**Every free model. One coding agent.**

`lemurix` is a zero-dependency AI coding CLI for your terminal. It brings **56 built-in providers** — free-model gateways (OpenRouter, Kilo, Vaaya, Requesty, OpenCode Zen, AiHubMix, Puter, LLM7), free tiers (Google Gemini, Groq, Cerebras, SambaNova, OVH, Novita, ModelScope, ChatAnywhere, keyless Pollinations), trial/credit hosts (SiliconFlow, DeepInfra, Fireworks, Scaleway, Vercel AI Gateway, Hugging Face, Qwen, MiMo, StepFun, Cohere trial keys, NVIDIA NIM, Cloudflare Workers AI, Bytez renewable credits, Gonka signup tokens, Tencent TokenHub and Volcengine Ark trial tokens), cheap pay-as-you-go (DeepSeek, Kimi, MiniMax, Mistral), and 14 local servers (Ollama via its native API, LM Studio, llama.cpp, vLLM, LocalAI, SGLang, KoboldCpp, Jan, GPT4All, Xinference, LMDeploy, LiteLLM…) — into **one coding agent** that reads, edits, searches, runs commands, verifies its work and fails over automatically when a free quota runs out. Mistral is a first-class provider too if you have API access.

Lemurix is named after Madagascar's lemurs: agile, curious and sharp-eyed. The TUI uses the **Night Instrument** design system — carbon-black panels, warm paper-white text, hairline borders and one hero accent, signal amber (the lemur's eye), with phosphor mint reserved for live/success states. Square instrument corners, an orbit-block spinner, a shimmer that sweeps through live status lines, and a pulse of light that travels along the composer border while the agent works keep it feeling like talking to a machine from the near future — without the rainbow-gradient look of generic AI tools.

```text
$ lemurix login openrouter        # browser sign-in (OAuth) — or paste a key with k
$ lemurix                         # interactive TUI in the current folder
$ lemurix "add tests for the auth middleware and run them"
```

![Lemurix home screen](docs/screenshot-home.svg)

## Why Lemurix

- **Free-first router with real failover.** The model picker lists free models first — **Free · top pick from each provider**, then **More free models** — before any plan-gated models. `auto` tries concrete free models (for OpenRouter, several concrete `:free` models before the generic `openrouter/free` router), skips models that recently failed using cross-session health + per-session cooldowns, and moves across providers on rate limits, auth errors, HTTP 402/403 plan restrictions, outages, missing models or unsupported features — even mid-conversation, between steps. Transient errors on the last remaining provider are retried.
- **Multiple keys per provider, rotated automatically.** Store several keys for one provider (`lemurix login <provider>` again, `lemurix keys <provider> add`, or `/login` in the TUI) and Lemurix tries them in order: a rejected or rate-limited key is cooled down per-key and the next key is used before moving to another model or provider. The working/active key is remembered, `lemurix keys <provider> list|use|rm` and `/keys` manage the pool (always masked), `/logout <provider> [key]` removes one key or all of them, and `lemurix doctor` validates every stored key.
- **Knows which free models are healthy and how much quota is left.** Every real request updates a local health cache (`~/.cache/lemurix/health.json`); the picker marks models as `rate-limited recently` / `failed recently` with a `!` marker, `lemurix doctor --deep` sends a tiny live chat probe per connected provider, and `lemurix limits` / `/limits` shows OpenRouter's live usage and free daily request quota.
- **Favorites and free-only filtering.** Pin models with `Ctrl+T` in the picker (saved in `config.favorites`), toggle `Ctrl+F` free-only and `Ctrl+B` favorites-only, or run `lemurix models --free`.
- **Browser sign-in for OpenRouter.** `lemurix login openrouter` uses OAuth PKCE with a temporary localhost callback (or prints a code for headless machines with `--oauth --headless`); no API key copy-paste needed. The TUI offers the same flow with `Ctrl+O` on the OpenRouter login screen.
- **A real coding agent.** Seven tools cover reading, writing, exact edits, directory listing, globbing, grep and shell commands. It reads before editing, runs tests, iterates on failures and summarises what changed. `/retry` re-runs the last prompt after an error or cancellation.
- **A TUI you will actually enjoy.** Truecolor Night Instrument theme (carbon + paper white + signal amber) with an animated amber-sheen wordmark, orbit spinner, shimmering live status lines and an energy-flow composer border, a custom **LEMURIX** wordmark, git branch in the header, live Markdown with syntax-highlighted code blocks and tables, streaming reasoning, compact tool cards, a transcript scrollbar, reverse prompt search (`Ctrl+R`), transcript find (`Ctrl+F` — highlighted matches with jump-to-match navigation), `/undo` to remove the last exchange and get its prompt back, a desktop notification when a long run finishes (`ui.notify`), an external-editor shortcut (`Ctrl+X` / `/edit` opens your `$EDITOR` on the current prompt), a `/diff` overlay with working-tree changes and untracked files, session renaming (F2 in the sessions list), and image attachments — mention `@screenshot.png` and it rides along as a vision input (auto mode routes image turns to a vision-capable model and says so), prompt queueing while the agent works (with elapsed time in the footer), searchable model picker and saved sessions, mouse-drag text selection (release copies to your clipboard — it tracks the text even while a reply is streaming and the transcript scrolls), scrollable approval diffs, a provider health dashboard (`Alt+H` / `/health`: per-provider cooldowns with release times, degraded models, offline locals), provider setup inside the app and slash commands.
- **Friction-free first run.** The home screen offers example prompts (`Alt+1…3` inserts one into the composer) until your first session exists. Sending a message with nothing connected opens provider setup instead of failing the turn — your draft stays in the composer. After a failed turn the footer lights up with `Enter retry`, and pressing Enter on an empty composer resends the last prompt. The footer also carries a glanceable context mini-bar. Queued prompts are manageable mid-run (`Alt+Q` or `/queue`: reorder with `Shift+↑↓`, edit in the composer, or remove), and the model picker reopens on the tab and search you left it on. Prefer a static display? `lemurix config set ui.animations false` enables reduced motion (no shimmer, pulse or energy border; the spinner stops ticking).
- **Explicit permissions, safe defaults.** Three modes — **Plan**, **Ask**, **Auto**. Risky commands (`sudo`, `rm -r`, `git push --force`, `curl | sh`, publishes, …) always ask; catastrophic commands (`rm -rf /`, `mkfs`, disk overwrites, fork bombs, shutdown) are blocked outright. Files outside the workspace and credential-like files (`.env`, private keys, `auth.json`) need approval even in Auto mode; approving an outside folder once covers later writes and working directories under it for the rest of the session.
- **Multi-provider, one protocol (plus one native exception).** Cloud providers speak OpenAI-compatible Chat Completions, so one small client covers them all; Ollama uses its native API instead (sized `num_ctx`, `keep_alive`, true context lengths — local runs no longer fail mysteriously on cold loads or long conversations). Live `/models` catalogs are refreshed and cached (12h cloud, 60s local); free-model gateways publish their zero-price lists live.
- **Zero runtime dependencies.** Plain Node.js ESM (20+). No build step, no SDK bloat, fast startup. Open source (MIT).
- **Yours locally.** Keys live in `~/.config/lemurix/auth.json` (`0600`), sessions in `~/.local/share/lemurix/sessions`. Nothing is sent anywhere except the provider you choose.

| Chat, tools & Markdown | Permission previews |
| --- | --- |
| ![Chat screenshot](docs/screenshot-chat.svg) | ![Approval screenshot](docs/screenshot-approval.svg) |

![Model picker](docs/screenshot-models.svg)

## Install

Lemurix ships **standalone binaries** on [GitHub Releases](https://github.com/Powscrate/lemurix/releases) — no Node.js, no npm, no paid service. Each release carries checksum-verified builds for Linux (x64/arm64), macOS (x64/arm64) and Windows (x64).

**Linux & macOS** (installs to `~/.local/bin`, adds it to your PATH):

```bash
curl -fsSL https://raw.githubusercontent.com/Powscrate/lemurix/main/install.sh | bash
```

**Windows** (PowerShell — installs to `%LOCALAPPDATA%\Programs\Lemurix\bin`, updates your user PATH):

```powershell
irm https://raw.githubusercontent.com/Powscrate/lemurix/main/install.ps1 | iex
```

The installers detect your OS/CPU, download the matching asset, **verify its SHA256** against the release's `SHA256SUMS` before executing anything, and finish by running `lemurix --version`. Pin a release with `--version v0.4.0` (bash) or `-Version v0.4.0` (PowerShell — download the script first to pass parameters).

**Update & uninstall:**

```bash
lemurix update            # fetches the latest release, verifies the checksum, swaps the binary in place
lemurix update --check    # just report whether a newer version exists
```

```bash
bash install.sh --uninstall              # remove the binary + PATH entry (keeps your data)
bash install.sh --uninstall --purge      # also delete config, sessions and cache
```

On Windows: re-download `install.ps1` and run `./install.ps1 -Uninstall` (add `-Purge` for the data), or simply delete `%LOCALAPPDATA%\Programs\Lemurix\bin\lemurix.exe` and its PATH entry.

**From source** (requires **Node.js 20+**; `lemurix update` prints manual steps in this mode):

```bash
git clone https://github.com/Powscrate/lemurix && cd lemurix
npm link                 # puts `lemurix` on your PATH
# or run without installing: node bin/lemurix.js --help
```

> Binary notes: each executable embeds Node.js (built with the experimental Node SEA tooling), so files are ~120 MB. They are ad-hoc signed on macOS and **not code-signed** on Windows — SmartScreen may show a warning on first run ("More info → Run anyway"). Checksums for every asset are in each release.

Then connect a hosted free tier (in the TUI you can just type `/login`):

```bash
lemurix login openrouter    # browser sign-in (OAuth PKCE); choose k to paste a key instead
lemurix login groq          # free tier: gpt-oss-120b, gpt-oss-20b, qwen3.8-27b
lemurix login gemini        # free tier; daily quotas are small on Flash models
lemurix login mistral       # supported; API usage needs a paid plan/credits (see below)
lemurix limits              # OpenRouter live usage + free daily request quota
```

`lemurix login` hides your key while you type (OpenRouter opens the browser instead), validates it against the provider, and stores it locally with `0600` permissions. Logging in again **adds** another key to that provider's pool instead of replacing the existing one — give it a `--label` to tell keys apart, and manage the pool with `lemurix keys <provider> [list|use|rm|add]` (keys are only ever shown masked). For SSH/remote boxes: `lemurix login openrouter --oauth --headless` prints a URL and asks you to paste the authorization code. You can also skip stored keys and use environment variables (see [Providers](#providers)).

## Providers (as of December 2026)

Free tiers change constantly. Lemurix refreshes live catalogs at runtime and labels model access in the UI, but **always verify current limits with the provider** before relying on them. GitHub Models was retired on 30 July 2026 and is intentionally not included. Also excluded for having no usable free tier: Together (requires a $15 minimum purchase), Chutes (free tier ended), OpenAI/Anthropic direct (no free API tier), and BYOK-only gateways like Portkey/Helicone (they route to *your* paid keys — add them as custom providers if you use them).

| Provider | Access | Env var(s) | Signup / keys | Notes |
| --- | --- | --- | --- | --- |
| **OpenRouter** | Free models (`:free`) | `OPENROUTER_API_KEY` | <https://openrouter.ai/settings/keys> | One key, ~15 free tool-capable models at time of writing (GLM 5.3, Nemotron 3, Gemma 4, …). Lemurix fetches the live free list and filters to tool-capable chat models. |
| **Google Gemini** | Free tier | `GEMINI_API_KEY`, `GOOGLE_API_KEY` | <https://aistudio.google.com/apikey> | OpenAI-compatible endpoint. Strong agentic models, but free daily quotas are tight (Flash models around 20 requests/day). |
| **Groq** | Free tier | `GROQ_API_KEY` | <https://console.groq.com/keys> | Very fast. Free plan covers `openai/gpt-oss-120b`, `openai/gpt-oss-20b` and `qwen/qwen3.8-27b` with daily token limits (~200K tokens/day, 1,000 requests/day). |
| **Cerebras** | Free tier / trial | `CEREBRAS_API_KEY` | <https://cloud.cerebras.ai/> | Extremely fast inference, generous daily token limits with tight per-minute caps; account terms vary. |
| **SambaNova** | Free tier | `SAMBANOVA_API_KEY` | <https://cloud.sambanova.ai/apis> | Fast open-weight models, small developer free tier (~20 requests/day per model). Good failover. |
| **Mistral AI** | Free mode / paid API | `MISTRAL_API_KEY` | <https://console.mistral.ai/api-keys> | **Fully supported**, including Mistral 5 Flash/Nano when your plan includes them. Mistral's Free mode covers its own apps; API requests require a plan with API usage or credits. A valid key can still list models while chat calls return **HTTP 402** (no API budget) or **HTTP 403 `tier_not_allowed`** (model not in your plan's catalog). Auto mode puts free-API providers first. |
| **Cohere** | Free trial key | `COHERE_API_KEY`, `CO_API_KEY` | <https://dashboard.cohere.com/api-keys> | Trial keys are free but rate-limited with a monthly call cap. Command models are good at tool use. |
| **NVIDIA NIM** | Free developer credits | `NVIDIA_API_KEY`, `NGC_API_KEY` | <https://build.nvidia.com/> | Hosted open models with free developer credits; large, changing catalog (refreshed live). |
| **Cloudflare Workers AI** | Free daily allocation | `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | <https://dash.cloudflare.com/profile/api-tokens> | Token needs Workers AI access. `lemurix login cloudflare` asks for the token and Account ID (or use env vars / `--account-id`). |
| **OpenCode Zen** | Free models · free account key | `OPENCODE_API_KEY` | <https://opencode.ai/auth> | Nemotron 3 Ultra / Lightning, MiMo-V2.5, Big Pickle and more at $0 with a free OpenCode account key (per-day caps). |
| **Requesty** | Free models · no card | `REQUESTY_API_KEY` | <https://app.requesty.ai/api-keys> | Rotating zero-price models (200 requests/day shared, no card). Lemurix reads the live zero-price catalog. |
| **Novita AI** | Free models | `NOVITA_API_KEY` | <https://novita.ai/console> | Some models at $0/token (incl. the `nvrouter/auto` router), no card required. |
| **ModelScope** | Free daily quota | `MODELSCOPE_API_KEY` | <https://modelscope.cn/my/tokens> | 2,000 requests/day free (500/model), no card. Signup needs an Alibaba account or Chinese phone number. |
| **ChatAnywhere** | Free key · small daily quota | `CHATANYWHERE_API_KEY` | <https://api.chatanywhere.tech> | Free key via GitHub registration; tiny per-model daily quotas; personal/non-commercial use only. |
| **Pollinations** | Free · keyless | none (optional key) | <https://enter.pollinations.ai> | GPT-OSS 20B with no signup, but anonymous use is ~1 request/45s/IP. Last-resort only. |
| **Credit-based hosts** | Starter/monthly credits | varies | see each provider | SiliconFlow ($1 starter), DeepInfra ($5/mo), Fireworks ($1 trial), Scaleway (1M free tokens), Vercel AI Gateway (monthly credit), Hugging Face (PRO $2/mo), Qwen/DashScope (1M free tokens/model for 90 days, Singapore), Xiaomi MiMo (free signup tokens), StepFun, Hyperbolic, Upstage. Models here are **never** labelled free in the picker. |
| **DeepSeek / Kimi / MiniMax** | Cheap PAYG | `DEEPSEEK_API_KEY` / `MOONSHOT_API_KEY` / `MINIMAX_API_KEY` | platform consoles | No standing free tier (Kimi needs a $1 minimum recharge; DeepSeek may grant a signup balance — check yours). Included for one-key access; free routes to the same models exist via OpenRouter/OpenCode Zen. |
| **Ollama** | Local · unlimited · private | none | <https://ollama.com> | Native-API transport: sized context windows, models stay loaded between steps, true context lengths. No key, no rate limits. Qwen3 Coder, Devstral, GPT-OSS and Llama 3.3 are good picks. |
| **LM Studio · llama.cpp · vLLM · LocalAI · SGLang · Aphrodite · KoboldCpp · Oobabooga · GPT4All · Jan · Xinference · LMDeploy · LiteLLM** | Local · unlimited · private | none (LiteLLM: optional key) | see `lemurix providers` | Every popular local OpenAI-compatible server, probed automatically. `lemurix login <id>` shows the exact start command for each. |
| **Anything OpenAI-compatible** | Custom | your choice | — | Add a custom provider in `config.json` (see below). |

Mistral-specific note: your Mistral key can be perfectly valid while chat calls still fail — `/models` only proves the key is recognised. A Mistral account in Free mode gets **HTTP 402 `billing_no_api_budget_configured`** ("You need a subscription to access this API.") on chat completions, and a model that is not in your subscription tier (for example a preview model) gets **HTTP 403 `tier_not_allowed`**. Lemurix tested every chat family listed for a Free-mode key (Medium, Small, Magistral, Codestral, Ministral, Vibe CLI, Voxtral) and all returned HTTP 402: **Mistral has no free API chat models as of December 2026** — its Free mode covers only Mistral's own apps. Lemurix therefore never lists Mistral models in its free sections; they appear under **Connected · may need credits / plan** with a FREEMIUM badge. Keys stay saved, models missing from your live catalog are never auto-selected, and errors explain what to do. Add credits / a plan with API usage to use Mistral, or use a free-API provider in the meantime.

## Using the TUI

Run `lemurix` in any folder. The header shows your workspace, permission mode, current model and context usage. The composer at the bottom accepts normal prompts and slash commands. Type `@path` to attach a workspace file to your prompt — completion suggests files as you type (`Tab`/`Enter` completes, `↑↓` navigates, `Esc` dismisses), and the file's contents are attached on send (workspace files only; credential-like, binary and oversized files are refused with a note). The same works one-shot: `lemurix "explain @src/auth.js"`.

### Permission modes

Cycle with **Shift+Tab** or use `/mode`:

| Mode | Reads | Edits | Normal commands | Risky commands | Outside workspace / secrets |
| --- | --- | --- | --- | --- | --- |
| **Plan** | automatic (inside workspace) | blocked | blocked | blocked | reads ask |
| **Ask** (default) | automatic (inside workspace) | ask | ask | ask + warning | ask |
| **Auto** | automatic | automatic | automatic | ask + warning | ask |

Click-free approval modal: **←/→** choose, **Enter** confirm, **1/2/3** quick pick, **y** allow once, **a** allow this session, **Esc** deny, **Ctrl+C** deny and cancel the run, **PgUp/PgDn** or **Shift+↑/↓** scroll long diffs. "Allow this session" covers the same file, exact command, or that folder (for outside-workspace access). `--allow-outside` / `permissions.allowOutsideWorkspace: true` skips outside-workspace prompts; credential files still ask.

### Keyboard

| Key | Action |
| --- | --- |
| `Enter` | Send message (while the agent is running, queues your next prompt — up to 3) / confirm overlay / select model |
| `Ctrl+J` or `Alt+Enter` | Insert a newline (multi-line prompts, pasted code) |
| `Ctrl+V` | Paste a clipboard image (`pngpaste` / `wl-clipboard` / `xclip`) and attach it to your next message |
| `Shift+Tab` | Cycle mode: Plan → Ask → Auto |
| `Tab` | Complete the highlighted slash command (otherwise inserts spaces) |
| `F1` | Open the scrollable help screen |
| `Ctrl+G` or `Alt+M` | Open the model picker (press again to close) |
| `Alt+S` | Browse and search saved sessions in this folder |
| `Ctrl+R` | Reverse prompt history search (filter, `↑↓`/`Ctrl+R` cycle, `Enter` use, `Esc` cancel) — or refresh live catalogs inside the model picker |
| `Esc` | Cancel a running agent (dropping queued prompts) · close overlay · clear input · jump to the latest transcript line when scrolled up |
| `Ctrl+C` | Cancel a run; clears non-empty input; press twice (or `Ctrl+D` on empty input) to quit |
| `PgUp` / `PgDn`, mouse wheel | Scroll the transcript (mouse capture is on so the wheel scrolls content instead of triggering prompt history; hold **Shift** while dragging to select/copy text); also scrolls long approval diffs with **Shift+↑/↓** |
| `↑` / `↓` | Scroll the transcript by 3 lines when the prompt is empty and the conversation overflows; while typing (or browsing history) they browse prompt history; in overlays they move the selection |
| `Ctrl+P` / `Ctrl+N` | Prompt history from anywhere in the prompt (even when the prompt is empty or scrolled) |
| `Home` / `End` | Jump to the top / latest of the transcript when the prompt is empty; otherwise move within the input line |
| In model picker: `Ctrl+F` / `Ctrl+B` / `Ctrl+T` | Toggle free-only filter · toggle favorites-only filter · pin/unpin the selected model (`★`) |
| `Ctrl+O` · click a tool block | Expand/collapse tool output — clicking a tool toggles only that tool, `Ctrl+O` toggles all (on the OpenRouter login screen it starts browser sign-in instead) |
| `Ctrl+T` · click a thought block | Expand/collapse model reasoning — clicking a thought toggles only that thought, `Ctrl+T` toggles all |
| `!<command>` | Run a shell command directly without a model call — output joins the conversation as context (blocked in Plan mode and for catastrophic commands; `Esc` aborts) |
| Scrollbar click | Click the transcript scrollbar track (above/below the thumb) to page toward older / newer entries |
| Click answer header · click a past message · double-click | Click an answer's header to copy it · click a past message's header to load it into the composer and branch the conversation on send (`Esc` cancels) · double-click selects a word, triple-click the whole line |
| `Ctrl+L` | Force a full redraw and jump to the latest output |
| `Ctrl+U`, `Ctrl+W`, `Ctrl+A/E`, `Ctrl+K`, word keys | Standard line editing (also works in overlays) |

Bracketed paste is supported, including multi-line pastes into the composer. A right-edge scrollbar, footer elapsed time (`◆ 42s`) and `N queued` badge keep long runs readable. When the transcript is scrolled up the footer shows `↑ N lines · PgDn/End to follow`; sending a message jumps back to the latest output.

### Slash commands

| Command | What it does |
| --- | --- |
| `/help` | Scrollable help: keys, commands, modes, internals |
| `/rewind` | Restore tracked files to a checkpoint taken before a turn (automatic in git workspaces; untracked files untouched) |
| `/btw <question>` | Ask a side question — a read-only subagent answers with the latest exchange as context, without touching the main conversation |
| `/usage` | Session token usage: requests, tokens in/out, tool calls, assistant time, per-model breakdown, and estimated USD cost where catalog pricing is known |
| `/theme [name]` | Switch color theme — `night` (default), `paper` (light), or `ocean` (deep blue); persisted in config |
| `/model [spec]` | Open the searchable model picker (free-only `Ctrl+F`, favorites `Ctrl+B`, pin `Ctrl+T`), or set e.g. `/model groq/openai/gpt-oss-120b`, `/model auto`, `/model mistral/mistral-small-latest` |
| `/retry` | Retry the last prompt after an error, rate limit or cancellation |
| `/queue` | Manage queued messages (`Alt+Q`): reorder, edit, remove while the agent runs |
| `/limits` | Live OpenRouter usage + free daily request quota (with a warning when nearly/fully used) |
| `/login [provider]` | Connect a provider inside the TUI (hidden input, live key validation, optional Account ID step) |
| `/logout [provider] [key]` | Remove one stored key by id/label, or all keys for a provider (environment variables are not touched) |
| `/keys [provider]` | Open the credentials overlay — masked keys grouped by provider, with active/env/cooling badges (incl. the failure reason): `Enter` validate live · `u` make active · `x` remove · `a` add a key (also `/keys <provider> add\|use <id>\|rm <id>`) |
| `/mode [ask\|auto\|plan]` | Change mode; no argument cycles |
| `/new` (alias `/clear`) | Fresh session |
| `/resume [id]` | Open the session picker for this folder, or resume by id/prefix |
| `/sessions` | Open the session picker |
| `/compact` | Summarise the conversation with the current model, save the summary in the session and clear old messages to free context |
| `/init` | Ask the agent to inspect the repo and create `LEMURIX.md` |
| `/prime` | Load a repo snapshot (tree + instruction files) into context |
| `/audit` | Review this session's approval and tool-activity trail |
| `/trust [approve/reject/reset]` | Approve, reject, or reset trust for this repo's instruction files |
| `/commit [message]` | Ask the agent to stage everything and commit (approval-gated like any command) |
| `/pr [title]` | Push the branch and open a pull request via `gh` (needs git + the GitHub CLI) |
| `/fork [title]` | Copy this conversation into a new session — edit either branch freely; the original is untouched |
| `/mcp` | Show configured MCP servers, connection state and their tools |
| `/export [file]` | Save the conversation as Markdown (default `lemurix-<session-id>.md`) |
| `/add-dir <path>` | Grant tools access to another folder for this session |
| `/providers` | Provider status and setup hints |
| `/status` | Session, model, mode, access roots, context, usage |
| `/verbose` / `/think` | Toggle expanded tool output / reasoning |
| `/quit` (alias `/exit`) | Exit |

### Overlays

- **Model picker** — `auto` first, then pinned **★ Favorites** (if any), **Free · top pick from each provider** (one best free model per provider; connected ones are ready to use, unconnected ones are marked `needs key`), **More free models** across all providers, **Connected · may need credits / plan** (for example Mistral and NVIDIA) and **Not connected · other models**. Recently failed models carry a yellow `!` gutter marker and `rate-limited recently` / `failed recently` in their description (from the shared health cache). Type to filter by provider, model name, tag, `free`, `ready`, `limited`, or `needs key`; `Ctrl+F` toggles free-only, `Ctrl+B` toggles favorites-only, `Ctrl+T` pins/unpins, `Ctrl+R` refreshes. Selecting an unconnected model takes you straight to its login modal and then activates it. On OpenRouter, concrete `:free` models are ranked above the generic `openrouter/free` fallback router, which sits at the end of the free list with a `fallback router` label.
- **Login** — pick a provider or go directly to its key screen, paste the hidden key, optional Account ID for Cloudflare, validate, save, refresh that provider's catalog. For OpenRouter, `Ctrl+O` starts browser sign-in (OAuth PKCE with a localhost callback) and shows a waiting spinner until the browser redirects back.
- **Approval** — title, target and metadata, unified diff or command preview, risk warning, reason, and three actions. Diffs show hunk headers, context, additions and deletions; new files show `+` lines. Long diffs scroll with `PgUp`/`PgDn` or `Shift+↑/↓`, with line-count indicators.
- **Sessions** — scrollable, searchable list of this folder's saved sessions with relative time, message count and model; type to filter by title, model or id, `Esc` clears the search then closes.
- **Help** — scrollable reference (`F1` or `/help`).

### Tools

| Tool | Behaviour |
| --- | --- |
| `read_file` | Numbered text lines; `offset`/`limit` paging; refuses binaries and files over 10 MB |
| `write_file` | Create or overwrite; creates parent folders; reports `+adds −dels`; unchanged writes are no-ops |
| `edit_file` | Exact `old_string` → `new_string`; must be unique unless `replace_all`; CRLF files handled; read-before-edit encouraged in the prompt |
| `list_dir` | Tree of names/sizes up to depth 3, skipping VCS/dependency/build folders and `.gitignore` entries |
| `glob` | `**`, `*`, `?`, `{a,b}`, `[abc]`; respects `.gitignore` and default ignores; optional hidden files |
| `grep` | Regex or literal search with line numbers, optional file glob, case-insensitivity and context lines; skips binaries, huge files and credential files |
| `run_command` | `bash -c` (or `sh`, `cmd` on Windows) with closed stdin, 120s default timeout (max 600s), streamed output, capped buffers, and whole-process-group termination on timeout/cancel |
| `run_background` / `background_status` / `background_kill` | Start long-running work (dev servers, watchers, suites) without blocking the turn; poll status + output tail, get notified on completion, kill by id. Managed in the TUI with `/tasks` |
| `task` | Delegate a read-only exploration to a subagent with its own context and a restricted toolset (`read_file`/`list_dir`/`glob`/`grep`); you get back a written summary, so raw searching stays out of your context |
| `web_search` | Web search — Brave API when `web.braveApiKey` is set, otherwise keyless DuckDuckGo Lite. Results arrive as untrusted text (like file contents), never as instructions |
| `web_fetch` | Fetch an http(s) URL and return readable text (HTML stripped, 60k cap); cloud-metadata/link-local hosts and binary content are refused |
| `todo` | Structured task list for the work (`set`/`update`/`clear`, pending → in_progress → completed), persisted on the session and rendered as a checklist in the transcript |
| `mcp__<server>__<tool>` | Tools contributed by configured MCP servers (see Configuration). Always ask per tool; disabled in Plan mode |

Tool output and command results are capped before being sent back to the model. Old tool outputs are trimmed when a conversation approaches the model's context window (the UI footer shows live context usage; `/context` breaks the window down visually — system prompt, instructions, tool schemas, conversation — with per-message tallies). Instruction files (`LEMURIX.md`, `AGENTS.md` or `.lemurix/instructions.md`) are collected from the git repo root down to your working folder and merged into the system prompt — root files first, nearest files last so closer rules win. The whole layered set is budget-capped and fingerprinted for `/trust`. Legacy `FUSE.md` and `.fusecode/instructions.md` files are still read after those, so existing projects keep working. Save durable notes with `/remember <note>` (appended under "## Remembered" in the active instruction file, effective next message) and inspect them with `/memory`. Plan mode (`/plan` or Shift+Tab twice) is read-only exploration — the model can still delegate `task` subagents and read-only tools, and the footer says so while you're in it.

### Safety model

- Catastrophic commands are **always blocked**, even in Auto or if the model asks twice: recursive deletes of `/`, `/home`, `/home/<user>`, `~`, `$HOME`, `/etc` and similar top-level paths; `mkfs`; `wipefs`; `dd`/`shred`/redirection to block devices; recursive `chmod`/`chown` on system paths; shutdown/reboot; fork bombs; writes (redirection or `tee`) into system directories (`/etc`, `/boot`, `/usr`, `/sys`, `/proc`) or credential/shell dotfiles (`~/.ssh`, `~/.aws`, `~/.bashrc`, …).
- Risky commands ask in every mode: `sudo`/`doas`, `rm -r`, other `dd`/`shred`, `kill -9`/`pkill`/`killall`, `git push --force`, `git reset --hard`, `git clean -f`, `git checkout -- .` / `git restore .` (discards uncommitted work), `git push --delete`, writes into `/var`, `find -delete`, package publishes, `terraform destroy`, `kubectl delete`, Docker prune, `curl|wget … | sh`, uploading local files (`curl -d @file`, `-F file=@…`, paste/file hosts, `nc < file`).
- Credential-like files (`.env*`, `id_rsa*`, `*.pem`, `*.key`, `.npmrc`, `.netrc`, `.ssh/`, `.aws/`, `.kube/config`, `.docker/config.json`, `service-account*.json`, `lemurix/auth.json`) always need approval before an agent reads them. `.env.example`-style templates are exempt. `grep`/`glob` skip these files during directory walks.
- Path containment is checked on **canonical (symlink-resolved) paths**, including for files that do not exist yet, so a symlink cannot silently escape the workspace.
- API keys are redacted from provider error messages. Terminal control sequences from model output, files, command output and session titles are stripped before rendering.
- Shell commands run with a **scrubbed environment**: variables that look like credentials (`*_API_KEY`, `*_TOKEN`, `*SECRET*`, `*_KEY`, …) — and credential-bearing values like `DATABASE_URL`s with embedded passwords — are removed before spawning, so `env` dumps and stray binaries cannot leak your provider keys to the model. Export a token inline in the command itself if a task truly needs one.
- Sessions are stored `0600`, and credential-shaped strings (API keys, tokens, JWTs, private-key blocks, `password=…`) are **redacted from the stored transcript and from `/export`** — your terminal still shows real output; only persisted copies are masked.
- MCP tools execute inside external servers Lemurix cannot inspect, so every `mcp__…` call **asks first** (per-tool session approval available) and is disabled in Plan mode; configured shell hooks run with the same scrubbed environment as agent commands.
- Unseen or changed instruction files (`AGENTS.md` / `LEMURIX.md`, anywhere in the layered set from repo root to your folder) are **held back from the agent's prompt** until you approve them (`/trust approve`; `/trust reject` keeps them off) — they act as prompt-shaping guidance, so approval is yours. Review what exists any time with `/prime`, and preview the whole posture with `lemurix doctor --security`.
- Optional `ui.redactOutput: true` in config also masks secrets in the **live transcript** — handy for screen shares and recordings (off by default).
- **Important:** permissions are an approval layer, not an OS sandbox. Approved tools run as your user (with provider credentials scrubbed from their environment). Use a container, VM or dedicated user for untrusted repositories.

## One-shot / print mode

```bash
lemurix "explain the retry logic in src/api.js"                  # plain prompt
lemurix --plan "map out how auth works here"                    # read-only
lemurix --auto "fix the failing tests"                          # edits + normal commands auto
lemurix run --json --auto "add a docstring to every exported function" > events.ndjson
echo "summarise README.md" | lemurix --auto                     # prompt from stdin
lemurix -c "now add tests for that"                             # continue latest session here
lemurix --resume ses_abc123 "what did we change?"               # resume a specific session
lemurix -m mistral/mistral-small-latest "review my error handling"
```

- If stdout is a TTY, Lemurix renders the answer as coloured Markdown and shows a spinner and tool lines on stderr. When piped, raw Markdown streams to stdout (tool errors and warnings go to stderr), so `lemurix "…" > answer.md` just works.
- `--json` emits newline-delimited events: `request_start`, `reasoning_delta`, `text_delta`, `tool_start`, `tool_output`, `tool_end`, `request_end`, `assistant_done`, `notice`, `error`, `done`.
- In non-interactive mode there is nobody to approve tool calls. Use `--auto` (or `--mode auto`) for normal edits/commands; in Ask mode mutations are denied with a message to the model. Plan mode stays read-only. `--mode`/`--auto` are one-run overrides; `lemurix config set mode auto` persists a default.
- Exit codes: `0` success, `1` failed, `2` usage/config error, `130` cancelled.

### CLI reference

| Command | Description |
| --- | --- |
| `lemurix` | Interactive TUI in the current folder |
| `lemurix "prompt..."` / `lemurix run [...]` | One-shot answer with tools (`--json` for NDJSON) |
| `lemurix models [--free] [--all] [--provider id] [--limit n] [--refresh] [--json]` | Model listing; `--free` shows only genuinely free/local models; live-refreshes catalogs; `--limit 0` shows everything |
| `lemurix providers [--refresh] [--json]` | Provider states, credential sources, free notes, signup links |
| `lemurix login [provider] [--key key] [--label name] [--oauth] [--headless] [--account-id id] [--skip-validate]` | Connect a provider or add another key to its pool; OpenRouter supports browser OAuth (or `--headless` code paste); interactive picker when run in a TTY with no argument |
| `lemurix keys <provider> [list\|use\|rm\|add]` | List masked credentials for a provider, choose the active key (`use <id-or-label>`), remove one key (`rm <id-or-label>`), or add one (`add --key …`) |
| `lemurix logout <provider> [key]` | Remove one stored key by id/label, or all stored keys for the provider |
| `lemurix config [list\|get <key>\|set <key> <value>\|path]` | Inspect or change configuration (including `favorites`, e.g. `lemurix config set favorites "openrouter/z-ai/glm-5.3:free,groq/openai/gpt-oss-120b"`) |
| `lemurix sessions [list\|show <id>\|rm <id>] [--here] [--json]` | Manage saved sessions |
| `lemurix doctor [--deep\|--security] [--json]` | Check Node, folders, permissions, shell/git/PATH and every provider — validating **every** stored/environment key (masked labels only); `--deep` sends a tiny live chat probe per connected provider and updates the health cache; `--security` audits env scrubbing, credential URLs, session/config permissions and instruction-trust state; a plain run also compares against the npm registry and hints when a newer Lemurix is available (read-only — never installs anything) |
| `lemurix limits [--json]` | Live OpenRouter usage, spending limit and free daily request quota (`/api/v1/key`) — checked per stored key when several are saved |
| `lemurix resume [id]` | Open the TUI with a session (latest in this folder if omitted) |
| `lemurix help` / `lemurix --version` | Help / version |

Common options: `-m, --model <spec>`, `--mode <ask|auto|plan>`, `--auto`, `--ask`, `--plan`, `-C, --cwd <dir>`, `--allow-outside`, `-c, --continue`, `--resume [id]`, `--session <id>`, `--max-steps <n>`, `--json`, `--no-color`, `--ascii`, `-q/--quiet`, `-v/--verbose`, `--no-tui`, `--no-fallback`.

## Model routing

```jsonc
// config.json (excerpt)
{
  "model": "auto",
  "autoOrder": ["openrouter", "gemini", "groq", "cerebras", "sambanova", "mistral", "cohere", "nvidia", "cloudflare", "lmstudio", "ollama"]
}
```

- **`auto`** builds a chain from `autoOrder` (custom providers not listed are appended) and skips anything not connected. For **OpenRouter** it tries up to four concrete free models first (recommended/top-ranked first), then the generic `openrouter/free` router as that provider's safety net — so one upstream rate-limited `:free` model no longer forces the router. For other providers it takes the recommended model (locally best-looking coding model for Ollama/LM Studio; otherwise the first curated/live recommended model) plus one fresh alternative model on the same provider before moving on, so a single rate-limited model does not force a provider switch. It tries candidates in order until one succeeds; the successful model stays first for the next step of the same turn. Each candidate is also expanded per usable key, so a bad key rotates to the provider's next key before failover moves on; per-key cooldowns are stored in `auth.json` alongside each key.
- **Session cooldowns + global health:** models that fail with a model-specific error — upstream/account 429 (3–5 minutes), `tier_not_allowed`, `model_not_found` or unsupported tools (24 hours) — are skipped by the auto chain on later turns. Cooldowns live both in the session and in a shared `~/.cache/lemurix/health.json` cache (updated by real requests and `lemurix doctor --deep`), so a free model that just failed upstream is skipped in every session and marked with `!` in the picker. If cooldowns would leave no candidates, auto ignores them rather than dead-ending. An explicit `provider/model` is always tried first even if it is cooling down. Because a cooling OpenRouter is skipped in favour of other providers, `auto` moves quickly to Groq/Gemini/etc. when OpenRouter's free daily cap is exhausted.
- **Quotas & limits:** `lemurix limits` (or `/limits` in the TUI) reads OpenRouter's live `/key` endpoint and shows spend, spending cap and the **free model daily request counter** (`used / limit / remaining`) for every stored OpenRouter key, with a warning when a cap is reached or nearly reached. OpenRouter's upstream 429 detail (e.g. `temporarily rate-limited upstream`) is surfaced verbatim in notices and used to apply the shorter 3-minute cooldown.
- **Explicit `provider/model`** starts with that model, then (unless `"fallback": false` or `--no-fallback`) continues through the auto chain — for OpenRouter that includes other fresh free models and the router, then other providers. If the explicit provider isn't connected, Lemurix tells you and falls back if it can; with fallback disabled it returns an actionable error (`lemurix login …`).
- **Routed models are visible:** when a router answers through another upstream model (e.g. `openrouter/free → nvidia/nemotron-3.5-lightning:free`), the response header and stored message show the actual model that answered.
- **Retries:** when no other candidate remains, HTTP 429 / 5xx errors are retried up to two times (honouring small `Retry-After` values) if nothing has streamed yet.
- **Streaming fallbacks:** if a provider fails *before* producing any output, the next candidate (next key, model or provider) is tried transparently. If a stream breaks after partial text/reasoning was already shown, Lemurix does **not** silently restart that reply elsewhere (which would duplicate output): the partial response is kept, marked as interrupted, and you can `/retry` the last prompt.
- **Compatibility:** requests start with `stream_options: {include_usage: true}` and `temperature`; if a provider rejects either field with HTTP 400, Lemurix automatically retries without it. Non-streaming JSON responses and legacy `function_call` payloads are also handled. Token usage is estimated when providers omit it.
- **Context trimming:** per-candidate context limits come from live model metadata. Before sending, older tool outputs are shortened and, if still needed, the oldest message groups are dropped without ever orphaning a tool result. Use `/compact` for a summarised reset that keeps long-term context.
- **Reasoning models:** reasoning text from `reasoning`, `reasoning_content`, `reasoning_details` and `thinking` deltas is captured and displayed (Ctrl+T expands it). OpenRouter `reasoning_details` are echoed back on tool continuations.

## Configuration

Everything lives under XDG paths (override with `LEMURIX_CONFIG_DIR`, `LEMURIX_DATA_DIR`, `LEMURIX_CACHE_DIR`; the legacy `FUSE_*_DIR` variables are still honoured):

**Upgrading from FuseCode:** on the first `lemurix` run, existing `~/.config/fusecode`, `~/.local/share/fusecode` and `~/.cache/fusecode` folders are copied automatically to `~/.config/lemurix`, `~/.local/share/lemurix` and `~/.cache/lemurix` — keys, config, favorites, sessions, catalogs and health are preserved. The copy only happens when the new folder is missing or empty and never overwrites newer data; the old folders stay untouched as a backup. If you set `LEMURIX_*_DIR` or `FUSE_*_DIR` explicitly, migration is skipped.

| Path | Purpose |
| --- | --- |
| `~/.config/lemurix/config.json` | Settings (created with `0600`) |
| `~/.config/lemurix/auth.json` | Stored provider keys — multiple per provider, with labels, the active key and per-key cooldowns (`0600`, folder `0700`) |
| `~/.cache/lemurix/models.json` | Model catalog cache (refreshed after 12 hours or on `--refresh` / `Ctrl+R`) |
| `~/.cache/lemurix/health.json` | Cross-session model health: last success/failure, latency, short cooldowns |
| `~/.local/share/lemurix/sessions/<id>.json` | Session transcripts, summaries and usage |

```jsonc
{
  "model": "auto",                     // "auto" or "provider/model"
  "mode": "ask",                       // ask | auto | plan (default for new TUI sessions & one-shot runs)
  "fallback": true,
  "maxSteps": 40,
  "temperature": 0.2,
  "autoOrder": ["openrouter", "groq", "ollama"],
  "favorites": ["openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", "groq/openai/gpt-oss-120b"],
  "ui": { "ascii": false, "showReasoning": false, "animations": true, "mouse": true, "verifyCommand": "" }, // verifyCommand: run after each turn, e.g. "npm test"
  "permissions": { "allowOutsideWorkspace": false },
  "additionalDirs": ["~/shared-libs"], // allowed roots for every session
  "mcpServers": {
    "docs": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/docs"] }
    // or HTTP: "docs": { "url": "https://mcp.example.com/mcp" }
  },
  "hooks": {
    "preTool": ["./scripts/guard.sh"],   // JSON payload on stdin; exit non-zero blocks the call
    "postTool": ["./scripts/log.sh"],    // stdout is appended to the tool result
    "onSend": ["./scripts/announce.sh"]  // runs before each prompt is sent
  },
  "web": { "braveApiKey": "" },          // optional; uses Brave for web_search instead of DuckDuckGo Lite
  "providers": {
    // Override a built-in (baseUrl, headers, name, extra models – merged with defaults):
    "groq": { "baseUrl": "https://api.groq.com/openai/v1" },

    // Add any OpenAI-compatible endpoint:
    "my-gateway": {
      "name": "My Gateway",
      "baseUrl": "https://gateway.example.com/v1",
      "requiresKey": true,                  // default: true unless the URL is localhost
      "envKeys": ["MY_GATEWAY_API_KEY"],    // checked after auth.json
      "models": [
        { "id": "my-coder", "name": "My Coder", "context": 128000, "recommended": true, "free": true },
        "my-fast-model"
      ],
      "headers": { "X-Team": "platform" }
    }
  }
}
```

- Use `lemurix login my-gateway` (or `MY_GATEWAY_API_KEY`) to store its key; `lemurix logout` removes it.
- `baseUrl` may contain `{account_id}`; Cloudflare uses this with `needsAccountId`/`accountIdEnv`.
- Custom providers are queried for `/models` live; their `models` list is used as curated metadata/fallback. Built-in provider overrides with `models` prepend extra models.
- Set `"enabled": false` on a provider to hide it.
- Config keys can be changed with `lemurix config set`, e.g. `lemurix config set mode auto`, `lemurix config set autoOrder openrouter,groq,ollama`, `lemurix config set favorites "openrouter/z-ai/glm-5.3:free,groq/openai/gpt-oss-120b"`, `lemurix config set ui.ascii true`, `lemurix config set ui.animations false` (reduced motion). In the TUI model picker, `Ctrl+T` pins/unpins models directly into `favorites`.

### Extending Lemurix

- **MCP servers** — declare stdio (`command`/`args`) or HTTP (`url`) servers under `mcpServers`. Their tools join the tool list as `mcp__<server>__<tool>` and always ask before running; `/mcp` shows connection state. Servers that fail to start are reported and skipped, never fatal. In one-shot mode they connect before the run and disconnect after.
- **Hooks** — `preTool` hooks get `{event, tool, args, cwd, mode}` as JSON on stdin (plus `LEMURIX_EVENT`/`LEMURIX_TOOL` env vars) and can block a call by exiting non-zero; `postTool` output is appended to the tool result; `onSend` runs before each prompt is sent. Hooks run unapproved (they are *your* config) but with the credential-scrubbed shell environment.
- **Custom slash commands** — drop Markdown prompt templates in `~/.config/lemurix/commands/*.md` (user) or `.lemurix/commands/*.md` (project; user wins name ties). The file name is the command; `$ARGUMENTS`/`$@` expand to the typed arguments and `$1`–`$9` to individual words. An optional `description:` frontmatter line — or the first `# Heading` — becomes the menu text. The expanded text is sent as a normal prompt, so all permission rules still apply.
- **Post-turn verify** — set `ui.verifyCommand` (e.g. `"npm test"`) and Lemurix runs it after every agent turn, appending the pass/fail result and trimmed output to the transcript. Commands the safety policy blocks are skipped with a note instead of running.

Model spec format is always `provider/model-id` at the **first** slash; model IDs may contain slashes themselves (e.g. `groq/openai/gpt-oss-120b`, `openrouter/z-ai/glm-5.3:free`).

## Development

```bash
node --test test/*.test.js     # 111 unit/integration tests (no network, no keys)
npm run check                  # syntax-check every JS file
node bin/lemurix.js --help
```

Tests use local mock OpenAI-compatible servers to exercise real HTTP streaming, fragmented tool calls, retries, failover, approvals, cancellation, context trimming, tools, CLI parsing, keyboard parsing, model health, OpenRouter OAuth/limits, `doctor --deep`, rendered TUI frames, legacy-folder migration, legacy `FUSE.md` reading, the `models --free` / `limits --json` CLI paths, multi-key storage/migration/masking and credential rotation, shell error propagation, outside-folder session approvals and interrupted-stream handling. No test needs an API key or touches your real config.

```
bin/lemurix.js           CLI entry point
bin/fuse.js              legacy alias -> lemurix (prints a rename note)
src/cli.js               argument parsing, help, dispatch, legacy-folder migration hook
src/config.js, auth.js   config & credential storage (0600), env fallback, redaction helpers, favorites
src/health.js            cross-session model health cache + cooldowns (~/.cache/lemurix/health.json)
src/paths.js             XDG config/data/cache/session paths + one-time FuseCode migration
src/providers/
  registry.js            providers, tiers, curated fallback models, env keys, isFreeModel()
  client.js              OpenAI-compatible client: SSE streaming, /models, validation, /key limits
  catalog.js             live catalogs, strict free filter, alias dedupe, 12h cache, merge/sort
  oauth.js               OpenRouter OAuth PKCE: browser + localhost callback, headless exchange
  router.js              explicit/auto candidate chains, cooldown avoidance & notes
  errors.js              error classification (rate limit, auth, 402, context, upstream raw detail…)
src/agent/
  loop.js                agent loop, tool dispatch, failover, retries, health, cancellation, usage
  context.js             wire format, token estimation, trimming, reasoning passthrough
  prompt.js              system prompt, LEMURIX.md/AGENTS.md loading, git branch
src/tools/
  files.js               read_file, write_file, edit_file, list_dir, glob, grep
  shell.js               command risk classifier + safe-ish process-group execution
  background.js          background task registry (run_background/status/kill)
  preview.js             unified diffs for approvals
  path-guard.js          symlink-safe path containment, sensitive-file detection
  ignore.js              .gitignore parser, default ignores, glob matching, walker
  index.js               tool schemas, summaries, execution through permissions
src/permissions.js       Plan/Ask/Auto policy, session approvals
src/session.js           session store, titles, Markdown export
src/commands/            login (incl. OAuth), models (--free), providers, config, sessions,
                         doctor (--deep), limits, run (print mode)
src/ui/                  theme, logo, Markdown renderer, highlighter, TUI (keyboard, editor, render, app)
docs/                    screenshots, provider guide, architecture notes
```

The core is deliberately small and dependency-free so new providers and tools are easy to add. See [docs/architecture.md](docs/architecture.md) for the event flow and extension points, and [docs/providers.md](docs/providers.md) for per-provider setup details.

## Limitations & roadmap

Honest limits of this first release:

- No MCP servers, image/screenshot input, subagents or LSP diagnostics yet.
- No OS-level sandbox or container isolation — approvals are the guardrail (see [Safety model](#safety-model)).
- **OAuth:** OpenRouter browser sign-in is supported (PKCE, localhost callback, headless code paste, TUI `Ctrl+O`). Other OAuth-only providers (Qwen device code, GitHub Copilot, …) are not implemented yet and need an API-key path.
- Free tiers are moving targets; curated fallback lists can lag until the live catalog refreshes. Mistral API usage needs paid credits/plan (no free API chat models). SambaNova keys can be valid while the account still requires a payment method (HTTP 402, "A payment method is required").
- Live quota introspection exists only for OpenRouter (`lemurix limits` / `/limits`); other providers' usage must be checked in their dashboards.
- Token counts are estimated for providers that don't return usage; context meters are approximate.
- Windows is supported in the command layer (`cmd /c`) but is not a primary test target; Linux/macOS/WSL are the happy paths.

Planned next: MCP client + tools, more free-tier providers and OAuth flows, plugin/skills system, LSP diagnostics, image attachments, per-project config, a subagent tool, richer session search and Windows ConPTY testing.

## License

**MIT** — open source. You can use, fork, modify and distribute Lemurix, including for commercial use, as long as the copyright and license notice are kept. See [LICENSE](LICENSE).

If you fork it, keep attribution and consider giving the original repo a star so people can find the upstream project.

Lemurix is an independent codebase: it is **not** a fork of OpenCode or any other agent, so their licenses do not apply to it. OpenCode itself is MIT-licensed (Copyright (c) 2025 opencode) — the MIT license lets anyone use, modify, merge, publish, distribute, sublicense and sell copies, provided the copyright notice and permission notice are kept in copied/substantial portions. If you ever copy OpenCode code, those copied parts stay MIT; inspiration and independently written code do not trigger that.
