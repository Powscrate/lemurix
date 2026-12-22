// Built-in provider catalog. All cloud providers speak the OpenAI Chat
// Completions protocol, so one client covers them all. Model lists here are
// curated fallbacks for UIs and routing; live lists are refreshed when a
// provider is connected (see catalog.js).

export const PROVIDER_ORDER = [
  'openrouter',
  'gemini',
  'groq',
  'cerebras',
  'sambanova',
  'mistral',
  'cohere',
  'nvidia',
  'cloudflare',
  'ollama',
  'lmstudio',
];

export const BUILTIN_PROVIDERS = [
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKeys: ['OPENROUTER_API_KEY'],
    keysUrl: 'https://openrouter.ai/settings/keys',
    homepage: 'https://openrouter.ai',
    tier: 'free',
    tierLabel: 'Free models',
    requiresKey: true,
    freeNote:
      'One key, dozens of free tool-capable models. Free :free models rotate often and have daily caps that depend on your account; Lemurix refreshes the live list and fails over when a model is busy.',
    // No HTTP-Referer domain: Lemurix does not require a website to work.
    // X-Title + User-Agent identify the client on OpenRouter instead.
    headers: {
      'X-Title': 'Lemurix',
    },
    dynamic: 'openrouter-free',
    staticModels: [
      // Concrete free models first; the generic router is only a last-resort fallback.
      { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron 3 Ultra (free)', context: 1000000, free: true, recommended: true, tags: ['reasoning', 'agentic'] },
      { id: 'z-ai/glm-5.3:free', name: 'GLM 5.3 (free)', context: 1048576, free: true, recommended: true, tags: ['coding', 'agentic'] },
      { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B (free)', context: 262144, free: true, recommended: true, tags: ['coding'] },
      { id: 'prime-intellect/intellect-4:free', name: 'INTELLECT-4 (free)', context: 1048576, free: true, recommended: true, tags: ['reasoning'] },
      { id: 'openrouter/free', name: 'Free Models Router', context: 200000, free: true, recommended: false, tags: ['fallback'], note: 'Fallback router — Lemurix tries concrete free models first, then lets OpenRouter route' },
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    shortName: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'],
    keysUrl: 'https://aistudio.google.com/apikey',
    homepage: 'https://aistudio.google.com',
    tier: 'free-tier',
    tierLabel: 'Free tier',
    requiresKey: true,
    freeNote:
      'Generous model lineup on the free tier, but daily quotas are tight on Flash models (some allow only about 20 requests/day). Lemurix automatically falls through to your next provider when the quota runs out.',
    staticModels: [
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', context: 1000000, free: true, recommended: true, tags: ['agentic', 'coding'], note: 'Strong agentic model; free quota is small' },
      { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', context: 1000000, free: true, tags: ['agentic', 'coding'] },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', context: 1000000, free: true, tags: ['fast'], note: 'Higher free daily quota than Flash' },
      { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite', context: 1000000, free: true, tags: ['fast'] },
    ],
  },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKeys: ['GROQ_API_KEY'],
    keysUrl: 'https://console.groq.com/keys',
    homepage: 'https://console.groq.com',
    tier: 'free-tier',
    tierLabel: 'Free tier',
    requiresKey: true,
    freeNote:
      'Very fast open-weight inference. The free plan covers the gpt-oss and Qwen models with daily token limits (around 200K tokens/day and 1,000 requests/day as of late 2026).',
    staticModels: [
      { id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B', context: 131072, free: true, recommended: true, tags: ['reasoning', 'coding'] },
      { id: 'openai/gpt-oss-20b', name: 'GPT-OSS 20B', context: 131072, free: true, tags: ['fast', 'reasoning'] },
      { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B', context: 131072, free: true, tags: ['coding', 'fast'] },
    ],
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    envKeys: ['CEREBRAS_API_KEY'],
    keysUrl: 'https://cloud.cerebras.ai/',
    homepage: 'https://www.cerebras.ai',
    tier: 'free-tier',
    tierLabel: 'Free trial / credits',
    requiresKey: true,
    freeNote:
      'Extremely fast inference with a free/trial tier. Daily token limits are generous but per-minute caps are tight; account terms vary.',
    staticModels: [
      { id: 'gpt-oss-120b', name: 'GPT-OSS 120B', context: 65536, free: true, recommended: true, tags: ['ultra-fast', 'reasoning'] },
      { id: 'qwen-3.8-27b', name: 'Qwen 3.8 27B', context: 65536, free: true, tags: ['ultra-fast', 'coding'] },
      { id: 'inkling-2-small', name: 'Inkling 2 Small', context: 65536, free: true, tags: ['fast'], note: 'Preview' },
    ],
  },
  {
    id: 'sambanova',
    name: 'SambaNova',
    baseUrl: 'https://api.sambanova.ai/v1',
    envKeys: ['SAMBANOVA_API_KEY', 'SAMBA_API_KEY'],
    keysUrl: 'https://cloud.sambanova.ai/apis',
    homepage: 'https://cloud.sambanova.ai',
    tier: 'free-tier',
    tierLabel: 'Free tier',
    requiresKey: true,
    freeNote:
      'Fast open-weight models with a small developer free tier (around 20 requests/day per model). Great as a quick failover when another provider is rate-limited.',
    staticModels: [
      { id: 'gpt-oss-120b', name: 'GPT-OSS 120B', context: 131072, free: true, recommended: true, tags: ['fast', 'reasoning'] },
    ],
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    envKeys: ['MISTRAL_API_KEY'],
    keysUrl: 'https://console.mistral.ai/api-keys',
    homepage: 'https://mistral.ai',
    tier: 'freemium',
    tierLabel: 'Free mode (apps only) · API needs plan/credits',
    requiresKey: true,
    freeNote:
      "Mistral's Free mode covers its own apps, while API calls may require a paid plan or credits (Mistral documents HTTP 402 for API requests on Free mode as of Dec 2026). Lemurix supports Mistral fully when you have API access; auto mode prefers providers with free API tiers first.",
    staticModels: [
      { id: 'mistral-5-flash', name: 'Mistral 5 Flash', context: 1000000, free: false, recommended: true, tags: ['agentic', 'coding', 'preview'] },
      { id: 'mistral-5-nano', name: 'Mistral 5 Nano', context: 1000000, free: false, tags: ['fast', 'agentic', 'preview'] },
      { id: 'mistral-large-latest', name: 'Mistral Large (latest)', context: 262144, free: false, tags: ['flagship', 'coding'] },
      { id: 'mistral-medium-latest', name: 'Mistral Medium (latest)', context: 262144, free: false, tags: ['balanced'] },
      { id: 'mistral-small-latest', name: 'Mistral Small (latest)', context: 262144, free: false, tags: ['fast'] },
    ],
  },
  {
    id: 'cohere',
    name: 'Cohere',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    envKeys: ['COHERE_API_KEY', 'CO_API_KEY'],
    keysUrl: 'https://dashboard.cohere.com/api-keys',
    homepage: 'https://cohere.com',
    tier: 'trial',
    tierLabel: 'Free trial key',
    requiresKey: true,
    freeNote:
      'Trial keys are free and rate-limited, with a monthly call cap. Good for agentic tasks with Command models; not meant for production load.',
    staticModels: [
      { id: 'command-a-03-2025', name: 'Command A', context: 256000, free: true, recommended: true, tags: ['agentic', 'coding', 'tools'] },
      { id: 'command-r-plus-08-2024', name: 'Command R+', context: 128000, free: true, tags: ['reasoning'] },
      { id: 'command-r-08-2024', name: 'Command R', context: 128000, free: true, tags: ['fast'] },
      { id: 'command-r7b-12-2024', name: 'Command R7B', context: 128000, free: true, tags: ['fast'] },
    ],
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    shortName: 'NVIDIA',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    envKeys: ['NVIDIA_API_KEY', 'NGC_API_KEY', 'NVIDIA_NIM_API_KEY'],
    keysUrl: 'https://build.nvidia.com/',
    homepage: 'https://build.nvidia.com',
    tier: 'credits',
    tierLabel: 'Free developer credits',
    requiresKey: true,
    freeNote:
      'Build.nvidia.com gives free developer credits for hosted open models. The catalog is large and changes frequently; Lemurix refreshes it live when connected.',
    staticModels: [
      { id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B', context: 131072, free: false, recommended: true, tags: ['reasoning'] },
      { id: 'qwen/qwen3-coder-480b-a35b-instruct', name: 'Qwen3 Coder 480B', context: 262144, free: false, tags: ['coding', 'agentic'] },
      { id: 'deepseek-ai/deepseek-v3.1', name: 'DeepSeek V3.1', context: 131072, free: false, tags: ['coding', 'reasoning'] },
      { id: 'moonshotai/kimi-k2-instruct', name: 'Kimi K2 Instruct', context: 131072, free: false, tags: ['coding', 'agentic'] },
    ],
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Workers AI',
    shortName: 'Cloudflare',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1',
    envKeys: ['CLOUDFLARE_API_TOKEN', 'CF_API_TOKEN'],
    accountIdEnv: 'CLOUDFLARE_ACCOUNT_ID',
    keysUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    homepage: 'https://developers.cloudflare.com/workers-ai/',
    tier: 'free-tier',
    tierLabel: 'Free daily allocation',
    requiresKey: true,
    needsAccountId: true,
    freeNote:
      'Workers AI includes a free daily allocation. Create an API token with Workers AI access and paste both the token and your Cloudflare Account ID.',
    staticModels: [
      { id: '@cf/openai/gpt-oss-120b', name: 'GPT-OSS 120B (Workers AI)', context: 131072, free: true, recommended: true, tags: ['reasoning'] },
      { id: '@cf/qwen/qwen3-30b-a3b-fp8', name: 'Qwen3 30B (Workers AI)', context: 131072, free: true, tags: ['coding', 'fast'] },
      { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', name: 'Llama 3.3 70B (Workers AI)', context: 131072, free: true, tags: ['fast'] },
    ],
  },
  {
    id: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://ollama.com',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    freeNote:
      'Runs entirely on your machine: no key, no rate limits, fully private. Tool calling depends on the model — qwen3-coder, devstral, gpt-oss and llama3.3 are good picks.',
    staticModels: [],
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://lmstudio.ai',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    freeNote:
      'Local models served by LM Studio. Start the local server in LM Studio and load a tool-capable model.',
    staticModels: [],
  },
];

const BUILTIN_BY_ID = new Map(BUILTIN_PROVIDERS.map((p) => [p.id, p]));

export function isLocalUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(String(url || ''));
}

/**
 * Strict "can this be used for free?" check. Only models explicitly marked
 * free, or local models, qualify. Tiers like Mistral's freemium and NVIDIA's
 * credits are deliberately excluded so paid/plan-gated models never appear in
 * the free sections of pickers.
 */
export function isFreeModel(provider, model) {
  if (model && model.free === true) return true;
  if (model && model.free === false) return false;
  return provider?.tier === 'local';
}

export function normalizeModel(m, provider) {
  if (typeof m === 'string') m = { id: m };
  if (!m || !m.id) return null;
  return {
    ...m,
    id: String(m.id),
    name: m.name || prettyModelName(m.id, provider),
    context: Number(m.context) || null,
    free: m.free === undefined ? null : m.free,
    recommended: Boolean(m.recommended),
    tags: Array.isArray(m.tags) ? m.tags : [],
    note: m.note || '',
  };
}

export function prettyModelName(id, provider) {
  let s = String(id);
  if (provider?.id === 'openrouter') {
    s = s.replace(/:free$/, '').replace(/^~/, '');
    const parts = s.split('/');
    if (parts.length > 1) return `${titleCase(parts.slice(1).join('/'))} (free)`;
  }
  if (provider?.id === 'ollama') {
    const base = s.replace(/:latest$/, '');
    const tagged = /^(.*):([0-9.]+b)$/i.exec(base);
    if (tagged) return titleCase(`${tagged[1].replace(/[-_]/g, ' ')} ${tagged[2]}`);
    return titleCase(base.split(/[/:]/).pop().replace(/[-_]/g, ' '));
  }
  const last = s.split('/').pop();
  return titleCase(last.replace(/[-_]/g, ' '));
}

function titleCase(s) {
  return s
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(\d+)b\b/gi, (m) => m.toUpperCase());
}

function mergeCustomOverrides(base, override) {
  const out = { ...base };
  for (const [k, v] of Object.entries(override || {})) {
    if (k === 'models' || k === 'staticModels') continue;
    if (v === undefined) continue;
    if (k === 'headers') out.headers = { ...(base.headers || {}), ...(v || {}) };
    else out[k] = v;
  }
  // Extra/override models declared in config come first.
  const extra = (override.models || override.staticModels || []).map((m) => normalizeModel(m, out)).filter(Boolean);
  if (extra.length) {
    const extraIds = new Set(extra.map((m) => m.id));
    out.staticModels = [...extra, ...(base.staticModels || []).filter((m) => !extraIds.has(m.id)).map((m) => normalizeModel(m, out))];
  } else {
    out.staticModels = (base.staticModels || []).map((m) => normalizeModel(m, out));
  }
  if (override.tier === 'local' || override.requiresKey === false) {
    out.local = override.local ?? (override.tier === 'local' ? true : base.local) ?? false;
  }
  return out;
}

function buildCustomProvider(id, def) {
  const baseUrl = def.baseUrl || def.baseURL;
  if (!baseUrl) {
    return {
      id,
      name: def.name || id,
      invalid: true,
      invalidReason: 'custom provider needs a "baseUrl"',
      tier: 'custom',
      tierLabel: 'Custom',
      requiresKey: true,
      envKeys: [],
      staticModels: [],
    };
  }
  const provider = {
    id,
    name: def.name || id,
    baseUrl: String(baseUrl).replace(/\/+$/, ''),
    envKeys: Array.isArray(def.envKeys) ? def.envKeys : def.envKey ? [def.envKey] : [],
    keysUrl: def.keysUrl || null,
    homepage: def.homepage || null,
    tier: def.tier || (isLocalUrl(baseUrl) ? 'local' : 'custom'),
    tierLabel: def.tierLabel || (isLocalUrl(baseUrl) ? 'Custom local endpoint' : 'Custom endpoint'),
    requiresKey: def.requiresKey === undefined ? !isLocalUrl(baseUrl) : Boolean(def.requiresKey),
    needsAccountId: Boolean(def.needsAccountId),
    accountIdEnv: def.accountIdEnv || null,
    local: def.local ?? isLocalUrl(baseUrl),
    custom: true,
    freeNote: def.freeNote || def.description || 'Custom OpenAI-compatible endpoint defined in your config.',
    headers: def.headers && typeof def.headers === 'object' ? def.headers : {},
    dynamic: def.dynamic !== false,
    staticModels: (def.models || []).map((m) => normalizeModel(m, { id })).filter(Boolean),
    defaultContext: Number(def.context) || null,
  };
  provider.baseUrl = provider.baseUrl.replace(/\{account_id\}/g, '{account_id}');
  return provider;
}

/**
 * Return all enabled providers, built-ins merged with config.providers overrides
 * and custom OpenAI-compatible endpoints. Built-ins keep PROVIDER_ORDER; custom
 * providers follow in config order.
 */
export function getProviders(config = {}) {
  const overrides = config.providers && typeof config.providers === 'object' ? config.providers : {};
  const list = [];
  const seen = new Set();
  for (const id of PROVIDER_ORDER) {
    seen.add(id);
    const base = BUILTIN_BY_ID.get(id);
    const ov = overrides[id];
    if (ov && ov.enabled === false) continue;
    list.push(ov && typeof ov === 'object' ? mergeCustomOverrides(base, ov) : mergeCustomOverrides(base, {}));
  }
  for (const [id, def] of Object.entries(overrides)) {
    if (seen.has(id)) continue;
    if (!def || typeof def !== 'object' || def.enabled === false) continue;
    list.push(buildCustomProvider(id, def));
  }
  return list;
}

export function getProvider(id, config) {
  return getProviders(config).find((p) => p.id === id) || null;
}

/** Resolve {account_id} in a provider base URL. */
export function resolveBaseUrl(provider, credential = {}) {
  let url = String(provider.baseUrl || '').replace(/\/+$/, '');
  if (url.includes('{account_id}')) {
    const accountId = credential.accountId || process.env[provider.accountIdEnv || ''] || '';
    url = url.replace(/\{account_id\}/g, encodeURIComponent(accountId || ''));
  }
  return url;
}

/** All static models for a provider (used as fallback/preview). */
export function staticModels(provider) {
  return (provider.staticModels || []).map((m) => normalizeModel(m, provider)).filter(Boolean);
}

/** Pick a preferred local model from a list of ids/names. */
export function pickBestLocalModel(models) {
  if (!models?.length) return null;
  const score = (m) => {
    const id = String(m.id || m).toLowerCase();
    let s = 0;
    if (/qwen3?[-_.]?coder|qwen.*coder/.test(id)) s += 100;
    if (/devstral/.test(id)) s += 95;
    if (/gpt-oss.*120/.test(id)) s += 90;
    if (/gpt-oss/.test(id)) s += 80;
    if (/deepseek.*(coder|v3|r1)/.test(id)) s += 75;
    if (/glm.*(4|5)/.test(id)) s += 70;
    if (/kimi|minimax/.test(id)) s += 60;
    if (/llama.*(3\.3|4)/.test(id)) s += 55;
    if (/codestral|magistral|mistral-small/.test(id)) s += 50;
    if (/qwen3/.test(id)) s += 45;
    if (/llama/.test(id)) s += 20;
    if (/(embed|whisper|vision-only|guard|tts|rerank|nomic|bge|minicpm-v)/.test(id)) s -= 200;
    // Prefer smaller quantizations when the same model is present multiple times.
    if (/q4_k_m|q4_k_s|q5_k_m/.test(id)) s += 5;
    if (/q2|q3/.test(id)) s -= 10;
    return s;
  };
  return [...models].sort((a, b) => score(b) - score(a))[0];
}
