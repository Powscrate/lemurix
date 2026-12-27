# Provider guide

Lemurix talks to every provider through the OpenAI-compatible **Chat Completions** protocol (streaming SSE, tool calls, optional usage). Anything that exposes `/models` and `/chat/completions` can be plugged in.

> Free tiers and model catalogs change frequently. The details below reflect December 2026. Lemurix fetches live model lists when a provider is connected and labels models using curated metadata, but providers remain the source of truth. Run `lemurix providers`, `lemurix models --all` and `lemurix doctor` to see the current state.

## Connecting a provider

Three ways, in priority order:

1. **Stored keys** — `lemurix login <provider>` (CLI) or `/login` (TUI). Logging in again adds another key to the provider's pool (use `--label` to name keys); `lemurix keys <provider> list|use|rm|add` and `/keys` manage the pool, always masked. Keys are written to `~/.config/lemurix/auth.json` (`0600`). Requests rotate through the pool: an auth-rejected or rate-limited key is cooled down per-key and the next key is tried before failover moves to another model/provider. For OpenRouter you can sign in through the browser instead of pasting a key (see below).
2. **Environment variable** — e.g. `export GROQ_API_KEY=...`. Environment keys join the same pool after any stored keys, so both can be used for rotation.
3. **No key** — Ollama, LM Studio and keyless custom endpoints.

**Upgrading from FuseCode:** on the first `lemurix` run, the old `~/.config/fusecode`, `~/.local/share/fusecode` and `~/.cache/fusecode` folders are copied into the `lemurix` equivalents (keys, config, favorites, sessions, catalogs, health), keeping `0600` permissions. The old folders remain as a backup; the copy is skipped if the new folder already has data or if `LEMURIX_*_DIR` overrides are set. Project instruction files named `FUSE.md` are still read after `LEMURIX.md` / `.lemurix/instructions.md`.

**OpenRouter browser sign-in (OAuth PKCE):** `lemurix login openrouter` offers **Browser (recommended)** or **key paste**. Browser mode starts a temporary localhost callback server on any free port, opens `https://openrouter.ai/auth` with a PKCE `code_challenge` (S256), and exchanges the returned code at `POST https://openrouter.ai/api/v1/auth/keys` for a key tied to your account. The result is stored exactly like a pasted key and validated with `GET /key`. Headless machines (SSH, no `DISPLAY`) or `--headless` print the URL and ask you to paste the authorization code. In the TUI login screen for OpenRouter, press `Ctrl+O` to start the same browser flow; the modal shows `Waiting for OpenRouter authorization in your browser…` and `Esc` cancels it.

Environment variables can be convenient in containers and CI. Stored keys are tried first; run `lemurix logout <provider>` (all stored keys) or `lemurix keys <provider> rm <id>` (one key) if a stale stored key keeps being preferred.

Check everything with:

```bash
lemurix doctor            # human-readable checklist, exit code 1 on failures
lemurix doctor --deep     # also sends a tiny live chat probe per connected provider
lemurix doctor --json     # machine-readable
lemurix providers         # states, credential source, free notes, signup links
lemurix limits            # live OpenRouter usage + free daily request quota
lemurix models --free     # only genuinely free models across providers
```

## Built-in providers

### OpenRouter — free models

- Keys: <https://openrouter.ai/settings/keys> · env `OPENROUTER_API_KEY` · browser sign-in: `lemurix login openrouter` (OAuth PKCE) or `Ctrl+O` in the TUI login modal.
- Base URL: `https://openrouter.ai/api/v1`
- Models: fetched live from the public `/models` endpoint, filtered to IDs ending in `:free` (or zero-priced) that support the `tools` parameter and output text. ScaleDown `toolcall*` models are excluded because they are tool-choice-only, not general coding models. Models that are aliases of each other are collapsed to one friendly `-latest` entry (this is mainly for Mistral's catalog).
- **Ordering:** concrete free models are ranked strongest-first (Nemotron 3 Ultra, GLM 5.3, Gemma 4 31B, INTELLECT-4, …) and the first four are marked recommended. `openrouter/free` (the Free Models Router) is kept only as the **last fallback** with a `fallback router` label — it is no longer auto-selected ahead of concrete models.
- **Reality of upstream limits:** individual `:free` models are frequently rate-limited upstream (`429 temporarily rate-limited upstream`) while others work. Lemurix's `auto` tries up to four concrete OpenRouter free models first, then `openrouter/free` (which reroutes to an available free model), then other providers. OpenRouter puts the useful upstream detail inside `error.metadata.raw`; Lemurix surfaces it in notices/errors (e.g. `temporarily rate-limited upstream`, or the account-level `free-models-per-day` message with the "Add 10 credits…" hint when the daily cap is hit).
- **Free daily cap and limits:** without credits, a free-tier OpenRouter key has a daily free-model request cap (commonly 50/day; adding credits raises it). `lemurix limits` (or `/limits` in the TUI) calls `GET /api/v1/key` and prints plan, spend, spending limit, and `free_model_daily_requests` as `used / limit / remaining`, marking `LIMIT REACHED` and warning when only a few requests are left. Only OpenRouter exposes this live quota data via API.
- **Cooldowns & health:** failed models get a 3-minute cooldown for upstream 429s and 5 minutes for account-level 429s; `tier_not_allowed`, `model_not_found` and unsupported-tools get 24 hours. Cooldowns are stored both per-session and in the shared `~/.cache/lemurix/health.json` cache, so a model that just failed is skipped by `auto` in every session and marked `!` / `rate-limited recently` or `failed recently` in the picker. A cooling `openrouter/free` is skipped too, so `auto` moves to Groq/Gemini/etc. instead of dead-ending; if every candidate is cooling down, auto falls back to ignoring cooldowns. Press `Alt+H` (or `/health`) in the TUI to see exactly which models are cooling down and when each releases; `x` there clears a provider's cooldowns. When `openrouter/free` is used, the response header shows the actual upstream model (e.g. `openrouter/free → nvidia/nemotron-3.5-lightning:free`).
- **Global free-first picker:** free models across **all** providers come first: pinned **★ Favorites**, then **Free · top pick from each provider** (OpenRouter, Gemini, Groq, Cerebras, SambaNova, Cohere, Cloudflare, local models), then **More free models**. OpenRouter's generic router appears at the end of the free list. Only models with an explicit `free: true` flag (or local providers) enter free groups.
- Why it is first in `autoOrder`: one key unlocks many free tool-capable models. Rate limits and catalog membership depend on your OpenRouter account; Lemurix refreshes the live list and fails over automatically.
- Key validation uses `GET /key` (because `/models` is public).

### Google Gemini — free tier

- Keys: <https://aistudio.google.com/apikey> · env `GEMINI_API_KEY`, `GOOGLE_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY`
- Base URL: `https://generativelanguage.googleapis.com/v1beta/openai`
- Free-tier models include Gemini 3.8 Flash, 3.6 Flash, 3.5 Flash-Lite and 3.1 Flash-Lite (curated). Daily quotas are tight on Flash models (roughly 20 requests/day at time of writing) and depend on region/project; Flash-Lite models have larger quotas.
- Lemurix trims `stream_options`/`temperature` automatically if a Gemini-compatible endpoint rejects them.
- Full model list (including paid-only models) appears after connecting.

### Groq — free tier

- Keys: <https://console.groq.com/keys> · env `GROQ_API_KEY`
- Base URL: `https://api.groq.com/openai/v1`
- Free plan (late 2026): `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` with about 30 RPM, 1,000 requests/day and 200K tokens/day. Llama 3.3/3.1 moved to enterprise-only and are not in the curated list.
- Very low latency; a good default for interactive edits.

### Cerebras — free tier / trial

- Keys: <https://cloud.cerebras.ai/> · env `CEREBRAS_API_KEY`
- Base URL: `https://api.cerebras.ai/v1`
- Free/trial shared inference: `gpt-oss-120b`, `qwen-3.8-27b`, `inkling-2-small` (preview), with 64K free-tier context. Very fast; per-minute caps are tight while daily token limits are generous. Account terms can vary (some accounts receive trial credits).

### SambaNova — free tier

- Keys: <https://cloud.sambanova.ai/apis> · env `SAMBANOVA_API_KEY` (or `SAMBA_API_KEY`)
- Base URL: `https://api.sambanova.ai/v1`
- Small developer free tier (about 20 requests/day per model at time of writing). Keep it later in `autoOrder` as a quick failover.
- **Billing caveat (Dec 2026):** a key can pass validation and list models while chat completions still return **HTTP 402 "A payment method is required."** on some accounts. Lemurix reports this as a payment/plan restriction and fails over to another provider; add a payment method in SambaNova's billing dashboard if you want to use it. `lemurix doctor --deep` surfaces this immediately.

### Mistral AI — fully supported, API may be paid

- Keys: <https://console.mistral.ai/api-keys> · env `MISTRAL_API_KEY`
- Base URL: `https://api.mistral.ai/v1`
- Curated models: `mistral-5-flash`, `mistral-5-nano` (public preview, 1M context), `mistral-large-latest`, `mistral-medium-latest`, `mistral-small-latest`; the live catalog supplies the current IDs/aliases.
- **Billing reality (Dec 2026):** Mistral's Free mode includes usage of Mistral's own apps (Vibe/Studio) but not API calls. A valid key can still call `GET /models` successfully, so "connected" does not guarantee chat access. Two distinct errors matter:
  - **HTTP 403 `tier_not_allowed`** (`code: "1910"`, "This model is not available in your subscription tier") — the model exists in the catalog your key can list, but your plan does not include it. `mistral-5-flash` and `mistral-5-nano` (preview) commonly return this on accounts without preview access. It is **not** a bad-key error; Lemurix reports it as a plan/tier restriction and moves on.
  - **HTTP 402 `billing_no_api_budget_configured`** (`code: "2314"`, "You need a subscription to access this API.") — chat completions are blocked because Free mode has no API budget. Models such as `mistral-medium-latest` and `mistral-small-latest` appear in `/models` yet return this on chat.
  - Lemurix handles both explicitly:
    - `lemurix doctor` lists the key as connected but adds "API usage needs credits/plan" for Mistral.
    - `lemurix login` / TUI login saves the key with a clear warning instead of pretending the free tier exists.
    - After login from the model picker, if the preview model you clicked is not in your account's live catalog (e.g. `mistral-5-flash`), Lemurix selects a model that is actually listed instead and tells you.
    - In `auto` mode, Lemurix moves on to free-API providers; if Mistral is your only provider, the error hint explains that the account/plan does not include the model or API usage.
  - **No free API chat models:** checking every chat family listed for a Free-mode key (Mistral Medium, Mistral Small, Magistral, Codestral, Ministral, Mistral Vibe CLI, Voxtral) returns HTTP 402. Free mode covers only Mistral's own apps (Vibe/Studio), so Lemurix never puts Mistral models in its free sections — they appear under **Connected · may need credits / plan** with a `FREEMIUM` badge.
- **Alias dedupe:** Mistral's live `/models` lists the same model under many aliases (`mistral-medium-latest`, `mistral-medium`, …). Lemurix groups aliases and keeps one friendly entry (preferring `-latest`, avoiding `vibe`/`magistral`/`fim` internals), so the catalog shows the 6 distinct families instead of 20+ duplicate rows.
  - To use Mistral for chat, add prepaid credits / a plan with API usage. Otherwise keep the key saved for later and connect a provider with a free API tier (OpenRouter, Groq, Gemini, Cerebras, …).
- Mistral is placed after the free-API providers in the default `autoOrder`. Use `lemurix -m mistral/mistral-small-latest "…"` or `/model mistral/...` to select it directly when you have API access.

### Cohere — trial key

- Keys: <https://dashboard.cohere.com/api-keys> · env `COHERE_API_KEY` (or `CO_API_KEY`)
- Base URL: `https://api.cohere.ai/compatibility/v1`
- Trial keys are free, rate-limited and capped monthly. Curated Command models: `command-a-03-2025` (tools/agentic), `command-r-plus-08-2024`, `command-r-08-2024`, `command-r7b-12-2024`. Live `/models` is used when connected, so newer Command releases appear automatically.

### NVIDIA NIM — free developer credits

- Keys: <https://build.nvidia.com/> · env `NVIDIA_API_KEY` (or `NGC_API_KEY`)
- Base URL: `https://integrate.api.nvidia.com/v1`
- Free developer credits at build.nvidia.com; the catalog is large and dynamic. Curated preview entries include GPT-OSS 120B, Qwen3 Coder 480B, DeepSeek V3.1 and Kimi K2 Instruct; connect to see what your account can call. Not marked `FREE` because access depends on credits.

### Cloudflare Workers AI — free daily allocation

- Token: <https://dash.cloudflare.com/profile/api-tokens> (needs Workers AI permission) · Account ID from the Cloudflare dashboard.
- Env: `CLOUDFLARE_API_TOKEN` (or `CF_API_TOKEN`) **and** `CLOUDFLARE_ACCOUNT_ID`.
- Base URL: `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1` — `{account_id}` is substituted from the stored credential or env var.
- `lemurix login cloudflare` asks for the API token, then the Account ID (non-interactive: `--key <token> --account-id <id>`, or pipe two lines).
- Curated models: `@cf/openai/gpt-oss-120b`, `@cf/qwen/qwen3-30b-a3b-fp8`, `@cf/meta/llama-3.3-70b-instruct-fp8-fast`. Tool-call support varies by hosted model; if tool calling is unavailable on the selected model, Lemurix falls through to the next provider.

### OpenCode Zen — free models with a free account key

- Keys: <https://opencode.ai/auth> → `OPENCODE_API_KEY`
- Base URL: `https://opencode.ai/zen/v1`
- Several models are permanently free with a free OpenCode account key (Nemotron 3 Ultra/Lightning, MiMo-V2.5, Big Pickle, Ling 3.0…), with per-day request caps. Paid Zen models exist too; Lemurix lists only the free ones.

### Requesty — free models, no card

- Keys: <https://app.requesty.ai/api-keys> → `REQUESTY_API_KEY`
- Base URL: `https://router.requesty.ai/v1`
- A rotating set of zero-price tool-capable models (200 requests/day shared across free models, no card, no expiry). Lemurix reads the live zero-price catalog and lists only models that declare tool support.

### Novita AI — free models

- Keys: <https://novita.ai/console> → `NOVITA_API_KEY`
- Base URL: `https://api.novita.ai/v3/openai`
- Some models are $0/token (including the `nvrouter/auto` router), no card required; the rest of the catalog is cheap pay-as-you-go.

### ModelScope — free daily quota

- Keys: <https://modelscope.cn/my/tokens> → `MODELSCOPE_API_KEY`
- Base URL: `https://api-inference.modelscope.cn/v1`
- 2,000 requests/day free in total (up to 500 per model), no card. Signup requires an Alibaba account or a Chinese phone number. Qwen3.5 and GLM-5.2 class models work well for agents here.

### ChatAnywhere — free key, small quotas

- Claim a key: <https://api.chatanywhere.tech> (GitHub registration) → `CHATANYWHERE_API_KEY`
- Base URL: `https://api.chatanywhere.org/v1` (China: `https://api.chatanywhere.tech/v1` via config override)
- Small per-model daily quotas (hundreds/day on mini models, far fewer on flagships). Terms: personal/non-commercial use only.

### Pollinations — keyless, heavily throttled

- Base URL: `https://text.pollinations.ai/openai` · no key needed (optional free key: <https://enter.pollinations.ai>)
- GPT-OSS 20B on the anonymous lane, limited to roughly one request per 45 seconds per IP. Best-effort legacy service — Lemurix keeps it as the last resort in `auto`, after local providers.

### Newer free gateways (December 2026)

All verified against current pricing/docs; tiers stay honest — Lemurix never labels grant-funded models "free".

- **AiHubMix** — `https://aihubmix.com/v1`, env `AIHUBMIX_API_KEY`. 42 genuinely free models (GLM 5.x coding, MiniMax M3, MiMo…): 10 trial calls with no card, then a one-time $1 top-up switches the free catalog to permanent daily quotas (100 requests/day, 10/min, 1M tokens/day). Lemurix lists only zero-price `*-free` models from the live catalog (dynamic `aihubmix-free`).
- **Puter** — `https://api.puter.com/puterai/openai/v1`, env `PUTER_AUTH_TOKEN` (from your Puter dashboard). Puter's "User Pays" gateway bills requests to your free Puter account, so there is no per-token bill from Lemurix itself.
- **LLM7.io** — `https://api.llm7.io/v1`, no key needed for the anonymous lane (optional `LLM7_API_KEY`). Turbo-class models answer anonymously, but limits are unpublished/rotating and the gateway went pay-as-you-go in late 2026 — treat it as a best-effort bonus lane, not a migration target.
- **Bytez** — `https://api.bytez.com/models/v2/openai/v1`, env `BYTEZ_API_KEY`. Free plan grants $1 of credit every 4 weeks (open models up to 7B; closed models at provider price +2%), no card required.
- **Gonka** — `https://api.proxy.gonka.gg/v1`, env `GONKA_API_KEY`. Decentralized inference network behind Gonka's proxy: 1M free tokens on signup, then per-token billing. Model availability follows the network; Lemurix loads the live list.

### Trial-token hosts (country endpoints) and honest PAYG

- **Tencent TokenHub** — `https://tokenhub-intl.tencentcloudmaas.com/v1`, env `TENCENT_TOKENHUB_API_KEY`. 1M free tokens per model (shared per account, 1-year validity; real-name verification required). Aggregates DeepSeek/GLM/Kimi/Hunyuan. China endpoint: `https://tokenhub.tencentmaas.com/v1`.
- **Volcengine Ark** — `https://ark.cn-beijing.volces.com/api/v3`, env `ARK_API_KEY`. 500k free inference tokens per model after identity verification (30-day window; enable models in the console first). Endpoint IDs (`ep-…`) work as model names too.
- **302.AI** — `https://api.302.ai/v1`, env `AI302_API_KEY`. Pure pay-as-you-go (~$5 minimum top-up, balance never expires); no standing free tier.
- **Ollama Cloud** — `https://ollama.com/v1`, env `OLLAMA_API_KEY`. Ollama's hosted `*-cloud` models. The free cloud tier ended in late 2026 — usage now draws prepaid credits, so this is **not** free (local Ollama remains free and unlimited).

### Credit-based hosts (starter credits, then pay-as-you-go)

These grant a small free credit so you can try their catalogs; models are **never** labelled free in Lemurix's picker free sections.

- **SiliconFlow** — `https://api.siliconflow.com/v1`, `SILICONFLOW_API_KEY`, $1 starter credit. The `.cn` site has genuinely free models (Qwen3-8B, GLM-4-9B…) but requires Chinese real-name verification.
- **DeepInfra** — `https://api.deepinfra.com/v1/openai`, `DEEPINFRA_API_KEY`, $5 signup + recurring monthly credit, no card to start.
- **Fireworks AI** — `https://api.fireworks.ai/inference/v1`, `FIREWORKS_API_KEY`, $1 trial credit (10 RPM without a payment method).
- **Scaleway** — `https://api.scaleway.ai/v1`, `SCW_SECRET_KEY`, 1M free tokens for every new customer, EU-hosted.
- **Vercel AI Gateway** — `https://ai-gateway.vercel.sh/v1`, `AI_GATEWAY_API_KEY`, monthly included credit; 600+ models at provider list price, BYOK supported.
- **Hugging Face Inference Providers** — `https://router.huggingface.co/v1`, `HF_TOKEN` (needs the "Make calls to Inference Providers" permission). Free accounts currently include no monthly credit; PRO includes $2/mo. Append `:fastest`/`:cheapest` to model ids for routing.
- **Qwen (DashScope)** — `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`, `DASHSCOPE_API_KEY`. Singapore endpoint only: 1M free tokens per eligible model for 90 days. Keys are region-specific; enable "free quota only" on Alibaba's side if you never want a bill.
- **Xiaomi MiMo** — `https://api.xiaomimimo.com/v1`, `XIAOMIMIMO_API_KEY`. Large free token grant on signup (+$2 referral), then very cheap PAYG.
- **StepFun** — `https://api.stepfun.ai/v1`, `STEPFUN_API_KEY`. New-user trials are currently paused; Step-3.5 Flash is cheap PAYG, and a `:free` variant runs on OpenRouter.
- **Hyperbolic** — `https://api.hyperbolic.xyz/v1`, `HYPERBOLIC_API_KEY`, small starter credits.
- **Upstage Solar** — `https://api.upstage.ai/v1`, `UPSTAGE_API_KEY`, dev-plan trial credits.

### DeepSeek · Kimi (Moonshot) · MiniMax — cheap pay-as-you-go, no standing free tier

Included so one Lemurix key pool covers them; they are **not** presented as free anywhere.

- **DeepSeek** — `https://api.deepseek.com`, `DEEPSEEK_API_KEY`. Prepaid PAYG; some new accounts receive a one-time granted balance (check your dashboard — granted balance is spent first).
- **Kimi** — `https://api.moonshot.ai/v1`, `MOONSHOT_API_KEY`. No free tier; a $1 minimum recharge unlocks the API (and $5 cumulative adds a $5 voucher). China-platform keys (`.cn`) are separate.
- **MiniMax** — `https://api.minimax.io/v1`, `MINIMAX_API_KEY`. Trial credits sometimes granted at signup; M Plan subscriptions use a separate subscription key.

### Ollama — local, unlimited, private (native transport)

- Download: <https://ollama.com>
- Base URL: `http://localhost:11434/v1` (override with `providers.ollama.baseUrl` in config)
- Start with `ollama serve`, pull a tool-capable model (for example `ollama pull qwen3-coder`), then run `lemurix login ollama` (or just open `lemurix`; the catalog probe marks it ready automatically, and re-probes every minute / at each turn if the server appears later).
- No key. Lemurix talks to Ollama's **native API** (`/api/chat`, `/api/tags`, `/api/show`), not the OpenAI-compat shim: it sizes `num_ctx` to your actual prompt (no mid-conversation context-overflow failures), sends `keep_alive` so the model stays loaded between steps, and reads true context lengths from `/api/show`. Cold model loads get a generous multi-minute window, and dropped pre-response connections are retried.
- A `model_not_found` error means the model is not pulled yet — Lemurix tells you the exact `ollama pull <model>` command and does **not** sideline the model (older versions imposed a 24h cooldown here, which made Ollama look broken for a day; those entries are cleared automatically).
- Tool calling depends on the model's template; Qwen3 Coder, Devstral, GPT-OSS and Llama 3.3/4 work well; reasoning models stream their thinking natively.

### LM Studio — local, unlimited, private

- <https://lmstudio.ai>
- Base URL: `http://localhost:1234/v1`
- Start the local server in LM Studio and load a tool-capable model, then `lemurix login lmstudio` to verify or simply open `lemurix`.

### Other local servers — llama.cpp · vLLM · LocalAI · SGLang · Aphrodite · KoboldCpp · Oobabooga · GPT4All · Jan · Xinference · LMDeploy · LiteLLM

All register as local providers with their default ports (`llama-server` 8080, LocalAI 8080, vLLM 8000, SGLang 30000, Aphrodite 2242, KoboldCpp 5001, text-generation-webui `--extensions openai` 5000, GPT4All 4891, Jan 1337, Xinference 9997, LMDeploy 23333, LiteLLM proxy 4000). `lemurix login <id>` prints the exact start command; override `baseUrl` in config if your server uses a non-default port (LocalAI and llama.cpp share 8080 by default — only one can own it). LiteLLM can also front your cloud keys behind one local endpoint; set `LITELLM_API_KEY` if your proxy requires auth.

## Custom OpenAI-compatible endpoints

Add a provider in `config.json`:

```json
{
  "providers": {
    "my-gateway": {
      "name": "My Gateway",
      "baseUrl": "https://gateway.example.com/v1",
      "requiresKey": true,
      "envKeys": ["MY_GATEWAY_API_KEY"],
      "tier": "custom",
      "tierLabel": "Custom endpoint",
      "freeNote": "Internal gateway with a free tier for staff.",
      "models": [
        { "id": "fast-coder", "name": "Fast Coder", "context": 128000, "recommended": true, "free": true }
      ],
      "headers": { "X-Team": "platform" }
    }
  }
}
```

- `baseUrl` is required. `/models` and `/chat/completions` are appended to it.
- `requiresKey` defaults to `true` (or to `false` when `baseUrl` is localhost). `envKeys` are fallback env var names; stored keys work for every provider.
- `tier` affects badges/UI: `free`, `free-tier`, `trial`, `credits`, `freemium`, `local` or `custom`. For a localhost URL, the provider is treated as local (no key required by default, picked earlier for `/models` probing failures handled as "offline").
- `models` is used as the curated metadata/fallback list. Live `/models` results are merged in when reachable; models absent from the live list are hidden while connected. Set `"dynamic": false` to disable live listing.
- `models` entries also accept `free: false` to avoid showing a FREE badge, and `note`, `tags` for hints/search.
- Built-in providers can be overridden the same way (`name`, `baseUrl`, `headers`, `envKeys`, `models` extra models prepended, `enabled: false` to hide).

## Health dashboard

In the TUI, `Alt+H` or `/health` opens the provider health dashboard: every provider grouped as **Cooling down** (models auto is skipping, with per-model release times), **Degraded** (recent failures, still tried), **Ready**, **Offline** (local servers, with the command to start them) and **Not configured**, built live from the catalog and the persisted health cache. `r` refreshes catalogs, `x` clears the highlighted provider's cooldowns (failure history stays as degraded), `Enter` shows the setup hint. The same health data drives `lemurix doctor`.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `HTTP 401` | Wrong/revoked key | `lemurix login <provider>` to add a fresh key, `lemurix keys <provider> rm <id>` to drop the bad one, or `lemurix logout <provider>` to remove all stored keys |
| `HTTP 403` "doesn't include model …" (`tier_not_allowed`) | Key is valid; the model is not in your plan's catalog | Pick another model with `/model` or `/model auto`; after login Lemurix avoids models missing from your live catalog |
| `HTTP 402` | No API credits / plan excludes API (Mistral Free mode, some SambaNova accounts needing a payment method) | Add credits/a payment method, or pick a provider with a free API tier; `lemurix doctor --deep` shows which providers can actually chat |
| `HTTP 429` / "rate-limited" | Free quota exhausted (upstream per-model cap or OpenRouter `free-models-per-day`) | Run `lemurix limits` / `/limits` to see OpenRouter's daily counter; add another provider so failover has somewhere to go (`lemurix login gemini`, `lemurix login groq`, …); wait for reset or pick a different model with `/model` |
| Model marked `!` / `rate-limited recently` in picker | Recent failure recorded in `~/.cache/lemurix/health.json` | Wait for the short cooldown (3–5 min) or pick another model; `lemurix doctor --deep` refreshes health with a live probe |
| OpenRouter browser sign-in callback fails | Authorization denied/expired, port blocked, or remote/SSH session | Retry (`lemurix login openrouter` or `Ctrl+O`); on headless machines use `lemurix login openrouter --oauth --headless` and paste the code; `--key <key>` still works |
| "not reachable" for a local provider | Local server not running (or on a different port) | Start it (`lemurix login <id>` shows how) or override `providers.<id>.baseUrl` in config; Lemurix re-probes locals at every turn, so it recovers by itself once the server is up |
| Ollama `model_not_found` | Model not pulled yet | `ollama pull <model>` — no cooldown applies to local models |
| "needs your Account ID" | Cloudflare without account id | `lemurix login cloudflare` or set `CLOUDFLARE_ACCOUNT_ID` |
| "model does not support tool calling" | Chosen model lacks tools | Lemurix falls back if another provider is connected; choose a tool-capable model (`lemurix models --provider <id>`) |
| Live list looks stale | 12h cache | `lemurix models --refresh`, or press `Ctrl+R` in the model picker |
| Context errors | Model window smaller than the conversation | Lemurix trims automatically; use `/compact` to summarise and reset |

Need a provider added? See [architecture.md](architecture.md#adding-a-built-in-provider).
