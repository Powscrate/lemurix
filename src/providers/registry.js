// Built-in provider catalog. All cloud providers speak the OpenAI Chat
// Completions protocol, so one client covers them all. Model lists here are
// curated fallbacks for UIs and routing; live lists are refreshed when a
// provider is connected (see catalog.js).

export const PROVIDER_ORDER = [
  'openrouter',
  'kilo',
  'vaaya',
  'requesty',
  'opencode-zen',
  'zai',
  'gemini',
  'groq',
  'cerebras',
  'sambanova',
  'ovh',
  'novita',
  'modelscope',
  'chatanywhere',
  'mistral',
  'cohere',
  'nvidia',
  'siliconflow',
  'deepinfra',
  'fireworks',
  'scaleway',
  'vercel',
  'huggingface',
  'qwen',
  'mimo',
  'stepfun',
  'hyperbolic',
  'upstage',
  'deepseek',
  'moonshot',
  'minimax',
  'cloudflare',
  'puter',
  'llm7',
  'aihubmix',
  'tokenhub',
  'volcengine',
  'bytez',
  'gonka',
  'ai302',
  'ollama-cloud',
  'pollinations',
  'ollama',
  'lmstudio',
  'llamacpp',
  'localai',
  'vllm',
  'sglang',
  'aphrodite',
  'koboldcpp',
  'textgen',
  'gpt4all',
  'jan',
  'xinference',
  'lmdeploy',
  'litellm',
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
      { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron 3 Ultra (free)', context: 1000000, free: true, tools: true, recommended: true, tags: ['reasoning', 'agentic'] },
      { id: 'z-ai/glm-5.3:free', name: 'GLM 5.3 (free)', context: 1048576, free: true, tools: true, recommended: true, tags: ['coding', 'agentic'] },
      { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B (free)', context: 262144, free: true, tools: true, recommended: true, tags: ['coding'] },
      { id: 'prime-intellect/intellect-4:free', name: 'INTELLECT-4 (free)', context: 1048576, free: true, tools: true, recommended: true, tags: ['reasoning'] },
      { id: 'openrouter/free', name: 'Free Models Router', context: 200000, free: true, tools: true, recommended: false, tags: ['fallback'], note: 'Fallback router — Lemurix tries concrete free models first, then lets OpenRouter route' },
    ],
  },
  {
    id: 'kilo',
    name: 'Kilo AI Gateway',
    shortName: 'Kilo',
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    envKeys: ['KILO_API_KEY'],
    keysUrl: 'https://kilo.ai/docs/gateway/authentication',
    homepage: 'https://kilo.ai',
    tier: 'free',
    tierLabel: 'Free models · works anonymously',
    requiresKey: false,
    freeNote:
      'Free :free tool-capable models work without any key (anonymous ~200 requests/hour/IP, prompts may be logged). Add a KILO_API_KEY for higher limits. Lemurix lists only free models that declare tool support.',
    dynamic: 'kilo-free',
    staticModels: [
      { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron 3.5 Lightning (free)', context: 1000000, free: true, tools: true, recommended: true, tags: ['fast', 'agentic'] },
      { id: 'prime-intellect/intellect-4:free', name: 'INTELLECT-4 (free)', context: 1048576, free: true, tools: true, recommended: true, tags: ['reasoning'] },
      { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron 3 Ultra (free)', context: 1000000, free: true, tools: true, tags: ['reasoning', 'agentic'] },
      { id: 'particle-ai/particle-1:free', name: 'Particle 1 (free)', context: 1048576, free: true, tools: true, tags: ['coding', 'reasoning'] },
      { id: 'recursive/flint-v1.1:free', name: 'Flint v1.1 (free)', context: 262144, free: true, tools: true, tags: ['coding'] },
    ],
  },
  {
    id: 'vaaya',
    name: 'Vaaya',
    baseUrl: 'https://vaaya.ai/api/llm/v1',
    envKeys: ['VAAYA_API_KEY'],
    keysUrl: 'https://vaaya.ai',
    homepage: 'https://vaaya.ai',
    tier: 'free-tier',
    tierLabel: 'Free tier',
    requiresKey: true,
    freeNote:
      'Free key gives free :free tool-capable models with a daily token allowance (about 200K tokens/day, 30 req/min). Lemurix lists only free chat models with tool calling.',
    dynamic: 'vaaya-free',
    staticModels: [
      { id: 'openai/gpt-oss-120b:free', name: 'GPT-OSS 120B (free)', context: 131072, free: true, tools: true, recommended: true, tags: ['reasoning', 'coding'] },
      { id: 'deepseek/deepseek-v4.1-flash:free', name: 'DeepSeek V4.1 Flash (free)', context: 1048576, free: true, tools: true, recommended: true, tags: ['coding', 'fast'] },
      { id: 'google/gemma-4-26b-a4b-it:free', name: 'Gemma 4 26B (free)', context: 262144, free: true, tools: true, tags: ['fast'] },
      { id: 'openai/gpt-oss-20b:free', name: 'GPT-OSS 20B (free)', context: 131072, free: true, tools: true, tags: ['fast', 'reasoning'] },
      { id: 'vaaya/free', name: 'Vaaya Free Router', context: 131072, free: true, tools: true, recommended: false, tags: ['fallback'], note: 'Free models router — used as a last-resort fallback' },
    ],
  },
  {
    id: 'zai',
    name: 'Z.AI',
    shortName: 'Z.AI',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    envKeys: ['ZAI_API_KEY', 'Z_AI_API_KEY', 'GLM_API_KEY'],
    keysUrl: 'https://z.ai/manage-apikey/apikey-list',
    homepage: 'https://z.ai/model-api',
    tier: 'free-tier',
    tierLabel: 'Free models',
    requiresKey: true,
    freeNote:
      'GLM-4.7-Flash and GLM-4.5-Flash are completely free with tool/function calling on the Z.AI PaaS endpoint. Other GLM models are paid and are hidden by Lemurix.',
    dynamic: 'zai-free',
    staticModels: [
      { id: 'glm-4.7-flash', name: 'GLM 4.7 Flash', context: 200000, free: true, tools: true, recommended: true, tags: ['coding', 'agentic', 'fast'] },
      { id: 'glm-4.5-flash', name: 'GLM 4.5 Flash', context: 200000, free: true, tools: true, tags: ['reasoning', 'fast'] },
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
      // The Gemini OpenAI-compatibility endpoint uses "models/..." IDs.
      // Only tool-capable chat models belong here (no image/live/tts/gemma).
      { id: 'models/gemini-2.5-flash', name: 'Gemini 2.5 Flash', context: 1000000, free: true, tools: true, recommended: true, tags: ['agentic', 'coding', 'fast'], note: 'Verified tool calling on the free tier; daily quota is small' },
      { id: 'models/gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', context: 1000000, free: true, tools: true, tags: ['fast'], note: 'Higher free daily quota than Flash' },
      { id: 'models/gemini-3.8-flash', name: 'Gemini 3.8 Flash', context: 1000000, free: true, tools: true, tags: ['agentic', 'coding'], note: 'Strong agentic model; free quota is small' },
      { id: 'models/gemini-3.6-flash', name: 'Gemini 3.6 Flash', context: 1000000, free: true, tools: true, tags: ['agentic', 'coding'] },
      { id: 'models/gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite', context: 1000000, free: true, tools: true, tags: ['fast'] },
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
      { id: 'gpt-oss-120b', name: 'GPT-OSS 120B', context: 131072, free: true, tools: true, recommended: true, tags: ['fast', 'reasoning'] },
    ],
  },
  {
    id: 'ovh',
    name: 'OVHcloud AI Endpoints',
    shortName: 'OVH',
    baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    envKeys: ['OVH_AI_ENDPOINTS_ACCESS_TOKEN', 'OVH_API_TOKEN'],
    keysUrl: 'https://endpoints.ai.cloud.ovh.net',
    homepage: 'https://www.ovhcloud.com/en/public-cloud/ai-endpoints/',
    tier: 'free-tier',
    tierLabel: 'Free models + credits',
    requiresKey: true,
    freeNote:
      'OVHcloud offers free models with function calling (Olala 7A1B). Lemurix checks the public OVH catalog and lists only zero-price models that declare function_calling; paid models stay hidden.',
    dynamic: 'ovh-free',
    staticModels: [
      { id: 'Olala-v1.0-mini-7A1B', name: 'Olala 7A1B Mini', context: 32768, free: true, tools: true, recommended: true, tags: ['reasoning', 'fast'], note: 'Free OVH model with function calling' },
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
    id: 'puter',
    name: 'Puter',
    baseUrl: 'https://api.puter.com/puterai/openai/v1',
    envKeys: ['PUTER_AUTH_TOKEN'],
    keysUrl: 'https://puter.com/dashboard',
    homepage: 'https://puter.com',
    tier: 'free',
    tierLabel: 'Free via your Puter account',
    requiresKey: true,
    freeNote:
      'Puter\'s OpenAI-compatible gateway ("User Pays"): requests bill to your free Puter account, so there is no per-token bill from Lemurix. Paste an auth token from the Puter dashboard. Model availability follows your account; the live list loads when connected.',
    staticModels: [
      { id: 'gpt-5-mini', name: 'GPT-5 Mini (Puter)', context: 400000, free: true, tools: true, recommended: true, tags: ['coding', 'agentic'] },
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5 (Puter)', context: 200000, free: true, tools: true, tags: ['coding'] },
    ],
  },
  {
    id: 'llm7',
    name: 'LLM7.io',
    shortName: 'LLM7',
    baseUrl: 'https://api.llm7.io/v1',
    envKeys: ['LLM7_API_KEY'],
    keysUrl: 'https://llm7.io/dashboard',
    homepage: 'https://llm7.io',
    tier: 'free',
    tierLabel: 'Free · keyless (best-effort)',
    requiresKey: false,
    freeNote:
      'Anonymous free lane: turbo-class models answer with no key at all, but limits are unpublished and rotate. The gateway moved pay-as-you-go in late 2026, so treat this as a best-effort bonus lane, not a primary provider. A free LLM7 token (LLM7_API_KEY) raises limits when offered.',
    staticModels: [
      { id: 'gpt-oss:20b', name: 'GPT-OSS 20B (LLM7)', context: 131072, free: true, tools: true, recommended: true, tags: ['fast', 'coding'] },
      { id: 'codestral-latest', name: 'Codestral (LLM7)', context: 256000, free: true, tools: true, tags: ['coding'] },
      { id: 'mistral-nemo', name: 'Mistral Nemo (LLM7)', context: 128000, free: true, tools: true, tags: ['fast'] },
    ],
  },
  {
    id: 'aihubmix',
    name: 'AiHubMix',
    baseUrl: 'https://aihubmix.com/v1',
    envKeys: ['AIHUBMIX_API_KEY'],
    keysUrl: 'https://aihubmix.com/apikeys',
    homepage: 'https://aihubmix.com',
    tier: 'free',
    tierLabel: '42 free models · no card to start',
    requiresKey: true,
    dynamic: 'aihubmix-free',
    freeNote:
      '42 genuinely free models (GLM 5.x, MiniMax M3, MiMo…) served at $0: every account starts with 10 trial calls and no card; a one-time $1 top-up switches the free catalog to permanent daily quotas (100 requests/day, 10/min, 1M tokens/day). Lemurix lists only *-free models from the live catalog.',
    staticModels: [
      { id: 'coding-glm-5.3-free', name: 'GLM 5.3 Coding (free)', context: 1048576, free: true, tools: true, recommended: true, tags: ['coding', 'agentic'] },
      { id: 'coding-glm-5.3-flash-free', vision: true, name: 'GLM 5.3 Flash (free)', context: 1000000, free: true, tools: true, tags: ['fast', 'coding'] },
      { id: 'coding-glm-5.4-free', vision: true, name: 'GLM 5.4 (free)', context: 1048576, free: true, tools: true, tags: ['coding', 'agentic'] },
      { id: 'coding-minimax-m3-free', name: 'MiniMax M3 Coding (free)', context: 1000000, free: true, tools: true, tags: ['coding'] },
      { id: 'xiaomi-mimo-v2.6-pro-free', name: 'MiMo V2.6 Pro (free)', context: 262144, free: true, tools: true, tags: ['reasoning', 'coding'] },
      { id: 'coding-glm-5.2-free', name: 'GLM 5.2 (free)', context: 1000000, free: true, tools: true, tags: ['coding'] },
      { id: 'coding-glm-5.1-free', name: 'GLM 5.1 (free)', context: 200000, free: true, tools: true, tags: ['coding'] },
      { id: 'agents-a1-free', vision: true, name: 'Agents A1 (free)', context: 262144, free: true, tools: true, tags: ['agentic'] },
    ],
  },
  {
    id: 'tokenhub',
    name: 'Tencent TokenHub',
    shortName: 'TokenHub',
    baseUrl: 'https://tokenhub-intl.tencentcloudmaas.com/v1',
    envKeys: ['TENCENT_TOKENHUB_API_KEY', 'TOKENHUB_API_KEY'],
    keysUrl: 'https://console.tencentcloud.com/tokenhub',
    homepage: 'https://www.tencentcloud.com/products/tokenhub',
    tier: 'trial',
    tierLabel: '1M free tokens per model (trial)',
    requiresKey: true,
    freeNote:
      'Tencent\'s international TokenHub endpoint grants 1M free tokens per model (shared per account, 1-year validity; real-name verification required). It aggregates DeepSeek, GLM, Kimi and Hunyuan models — Lemurix loads the live list. In China use https://tokenhub.tencentmaas.com/v1 instead.',
    staticModels: [],
  },
  {
    id: 'volcengine',
    name: 'Volcengine Ark',
    shortName: 'Volcengine',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    envKeys: ['ARK_API_KEY', 'VOLCENGINE_API_KEY'],
    keysUrl: 'https://console.volcengine.com/ark',
    homepage: 'https://www.volcengine.com/product/ark',
    tier: 'trial',
    tierLabel: '500k free tokens per model',
    requiresKey: true,
    freeNote:
      'Ark grants 500k free inference tokens per model after identity verification (30-day window; enable each model in the console first). Lemurix loads the live list; endpoint IDs (ep-…) also work if you paste one as the model.',
    staticModels: [
      { id: 'doubao-seed-1-6-250615', name: 'Doubao Seed 1.6', context: 256000, free: false, tools: true, recommended: true, tags: ['coding', 'agentic'] },
    ],
  },
  {
    id: 'bytez',
    name: 'Bytez',
    baseUrl: 'https://api.bytez.com/models/v2/openai/v1',
    envKeys: ['BYTEZ_API_KEY'],
    keysUrl: 'https://bytez.com/api',
    homepage: 'https://bytez.com',
    tier: 'credits',
    tierLabel: '$1 free credit every 4 weeks',
    requiresKey: true,
    freeNote:
      'Free plan, no card: $1 of credit refreshed every 4 weeks. Open models up to 7B (1 concurrent request); closed models at provider price +2%. A renewable trickle — good for sampling their huge open-model catalog.',
    staticModels: [
      { id: 'Qwen/Qwen3-4B', name: 'Qwen3 4B (Bytez)', context: 131072, free: false, tools: true, recommended: true, tags: ['fast', 'coding'] },
    ],
  },
  {
    id: 'gonka',
    name: 'Gonka',
    baseUrl: 'https://api.proxy.gonka.gg/v1',
    envKeys: ['GONKA_API_KEY'],
    keysUrl: 'https://proxy.gonka.gg/dashboard',
    homepage: 'https://gonka.gg',
    tier: 'credits',
    tierLabel: '1M free tokens on signup',
    requiresKey: true,
    freeNote:
      'Decentralized inference network behind Gonka\'s proxy: registration starts you with 1M free tokens, then usage bills per token. Models come and go with the network — Lemurix loads the live list.',
    staticModels: [
      { id: 'zai-org/GLM-5.3-Flash', name: 'GLM 5.3 Flash (Gonka)', context: 200000, free: false, tools: true, tags: ['fast', 'coding'] },
      { id: 'deepseek-ai/DeepSeek-V4-Flash', name: 'DeepSeek V4 Flash (Gonka)', context: 1048576, free: false, tools: true, tags: ['coding', 'reasoning'] },
    ],
  },
  {
    id: 'ai302',
    name: '302.AI',
    shortName: '302.AI',
    baseUrl: 'https://api.302.ai/v1',
    envKeys: ['AI302_API_KEY', 'API_302_KEY'],
    keysUrl: 'https://dash.302.ai/',
    homepage: 'https://302.ai',
    tier: 'credits',
    tierLabel: 'PAYG · ~$5 minimum top-up',
    requiresKey: true,
    freeNote:
      'Pay-as-you-go aggregator (about $5 minimum top-up; balance never expires, new accounts sometimes receive a small grant). No standing free tier — only connect it if you already fund 302.AI.',
    staticModels: [
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini (302.AI)', context: 128000, free: false, tools: true, tags: ['fast'] },
      { id: 'deepseek-v3', name: 'DeepSeek V3 (302.AI)', context: 131072, free: false, tools: true, tags: ['coding'] },
    ],
  },
  {
    id: 'ollama-cloud',
    name: 'Ollama Cloud',
    shortName: 'Ollama Cloud',
    baseUrl: 'https://ollama.com/v1',
    envKeys: ['OLLAMA_API_KEY'],
    keysUrl: 'https://ollama.com/settings/keys',
    homepage: 'https://ollama.com/cloud',
    tier: 'credits',
    tierLabel: 'Ollama Cloud · pay-as-you-go',
    requiresKey: true,
    freeNote:
      'Ollama\'s hosted cloud models (gpt-oss:120b-cloud, qwen3-coder:480b-cloud…). The free cloud tier ended in late 2026 — usage now draws prepaid credits, so this is not free. Local Ollama stays free and unlimited.',
    staticModels: [
      { id: 'gpt-oss:120b-cloud', name: 'GPT-OSS 120B Cloud', context: 131072, free: false, tools: true, recommended: true, tags: ['reasoning'] },
      { id: 'qwen3-coder:480b-cloud', name: 'Qwen3 Coder 480B Cloud', context: 262144, free: false, tools: true, tags: ['coding', 'agentic'] },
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
    // Ollama's native API (/api/chat, /api/tags) instead of the OpenAI-compat
    // shim: explicit num_ctx sizing, keep_alive, and true context lengths
    // from /api/show make local runs far more reliable (see client.js).
    native: 'ollama',
    defaultContext: 32768,
    startHint: 'Start it with: ollama serve  (then: ollama pull qwen3-coder)',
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
    startHint: 'Open LM Studio, load a model and start the local server.',
  },
  {
    id: 'requesty',
    name: 'Requesty',
    baseUrl: 'https://router.requesty.ai/v1',
    envKeys: ['REQUESTY_API_KEY'],
    keysUrl: 'https://app.requesty.ai/api-keys',
    homepage: 'https://requesty.ai',
    tier: 'free',
    tierLabel: 'Free models · no card',
    requiresKey: true,
    freeNote:
      'Free account, no card: a rotating set of genuinely free tool-capable models (200 requests/day shared across them, 20/min). Lemurix lists only zero-price models from its live catalog.',
    dynamic: 'requesty-free',
    staticModels: [
      { id: 'nvidia/nemotron-3-ultra-550b-a55b', name: 'Nemotron 3 Ultra (free)', context: 1000000, free: true, tools: true, recommended: true, tags: ['reasoning', 'agentic'] },
      { id: 'nvidia/nemotron-3.5-lightning-30b-a3b', name: 'Nemotron 3.5 Lightning (free)', context: 1000000, free: true, tools: true, tags: ['fast', 'agentic'] },
      { id: 'google/gemma-4-31b-it', name: 'Gemma 4 31B (free)', context: 262144, free: true, tools: true, tags: ['coding'] },
      { id: 'poolside/laguna-m.1', name: 'Laguna M.1 (free)', context: 32768, free: true, tools: true, tags: ['coding', 'fast'] },
    ],
  },
  {
    id: 'opencode-zen',
    name: 'OpenCode Zen',
    shortName: 'Zen',
    baseUrl: 'https://opencode.ai/zen/v1',
    envKeys: ['OPENCODE_API_KEY', 'OPENCODE_ZEN_API_KEY'],
    keysUrl: 'https://opencode.ai/auth',
    homepage: 'https://opencode.ai',
    tier: 'free',
    tierLabel: 'Free models · free account key',
    requiresKey: true,
    freeNote:
      'OpenCode Zen serves several free tool-capable models (Nemotron 3 Ultra, MiMo-V2.5, Big Pickle…) behind a free OpenCode account key, with per-day request caps. Paid Zen models exist too; Lemurix lists only the free ones.',
    staticModels: [
      { id: 'nemotron-3-ultra-free', name: 'Nemotron 3 Ultra (free)', context: 262144, free: true, tools: true, recommended: true, tags: ['reasoning', 'agentic'] },
      { id: 'nemotron-3.5-lightning-free', name: 'Nemotron 3.5 Lightning (free)', context: 262144, free: true, tools: true, tags: ['fast', 'agentic'] },
      { id: 'mimo-v2.5-free', name: 'MiMo-V2.5 (free)', context: 262144, free: true, tools: true, tags: ['coding', 'fast'] },
      { id: 'big-pickle', name: 'Big Pickle (free)', context: 131072, free: true, tools: true, tags: ['coding'] },
      { id: 'ling-3.0-flash-fin-free', name: 'Ling 3.0 Flash (free)', context: 131072, free: true, tools: true, tags: ['fast'] },
    ],
  },
  {
    id: 'novita',
    name: 'Novita AI',
    baseUrl: 'https://api.novita.ai/v3/openai',
    envKeys: ['NOVITA_API_KEY'],
    keysUrl: 'https://novita.ai/console',
    homepage: 'https://novita.ai',
    tier: 'free-tier',
    tierLabel: 'Free models',
    requiresKey: true,
    freeNote:
      'Novita serves some models at $0/token (including its nvrouter/auto router) with no card required, alongside cheap paid models. Lemurix pre-marks the known free models; the live catalog refreshes the rest.',
    staticModels: [
      { id: 'nvrouter/auto', name: 'Novita Auto Router (free)', context: 131072, free: true, tools: true, recommended: true, tags: ['fallback'], note: 'Free router — routes across Novita free models' },
      { id: 'qwen/qwen2.5-7b-instruct', name: 'Qwen2.5 7B Instruct (free)', context: 32768, free: true, tools: true, tags: ['fast', 'coding'] },
      { id: 'zhipu/glm-4-9b-0414', name: 'GLM-4 9B (free)', context: 32768, free: true, tools: true, tags: ['fast'] },
    ],
  },
  {
    id: 'modelscope',
    name: 'ModelScope',
    baseUrl: 'https://api-inference.modelscope.cn/v1',
    envKeys: ['MODELSCOPE_API_KEY'],
    keysUrl: 'https://modelscope.cn/my/tokens',
    homepage: 'https://modelscope.cn',
    tier: 'free-tier',
    tierLabel: 'Free daily quota · no card',
    requiresKey: true,
    freeNote:
      'Alibaba ModelScope inference is free within a daily quota (2,000 requests/day total, up to 500 per model) with no card. Signing up needs an Alibaba account or a Chinese phone number. Qwen3.5 / GLM-5.2 class models work well here.',
    staticModels: [
      { id: 'Qwen/Qwen3.5-35B-A3B', name: 'Qwen3.5 35B A3B', context: 131072, free: true, tools: true, recommended: true, tags: ['coding', 'agentic'] },
      { id: 'Qwen/Qwen3.5-27B', name: 'Qwen3.5 27B', context: 131072, free: true, tools: true, tags: ['coding'] },
      { id: 'ZhipuAI/GLM-5.2', name: 'GLM-5.2', context: 131072, free: true, tools: true, tags: ['agentic', 'reasoning'] },
    ],
  },
  {
    id: 'chatanywhere',
    name: 'ChatAnywhere',
    baseUrl: 'https://api.chatanywhere.org/v1',
    envKeys: ['CHATANYWHERE_API_KEY'],
    keysUrl: 'https://api.chatanywhere.tech/v1/oauth/free/render',
    homepage: 'https://api.chatanywhere.tech',
    tier: 'free-tier',
    tierLabel: 'Free key · small daily quota',
    requiresKey: true,
    freeNote:
      'Free key by registering with GitHub: small daily request quotas per model (hundreds/day on the mini models, far fewer on flagships), personal/non-commercial use only per their terms. China users should switch baseUrl to https://api.chatanywhere.tech/v1 in config.',
    staticModels: [
      { id: 'gpt-5-mini', name: 'GPT-5 Mini', context: 128000, free: true, tools: true, recommended: true, tags: ['coding', 'fast'] },
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini', context: 128000, free: true, tools: true, tags: ['fast'] },
      { id: 'deepseek-r1', name: 'DeepSeek R1', context: 64000, free: true, tools: true, tags: ['reasoning'] },
    ],
  },
  {
    id: 'pollinations',
    name: 'Pollinations',
    listTimeoutMs: 6000,
    baseUrl: 'https://text.pollinations.ai/openai',
    envKeys: ['POLLINATIONS_API_KEY', 'POLLINATIONS_TOKEN'],
    keysUrl: 'https://enter.pollinations.ai',
    homepage: 'https://pollinations.ai',
    tier: 'free',
    tierLabel: 'Free · keyless',
    requiresKey: false,
    freeNote:
      'Keyless legacy lane: GPT-OSS 20B with no signup, but anonymous use is throttled to roughly one request per 45 seconds per IP and the lane is best-effort. Lemurix keeps it as a last resort after local providers, or bring your own free key from enter.pollinations.ai for better limits.',
    staticModels: [
      { id: 'gpt-oss-20b', name: 'GPT-OSS 20B (keyless)', context: 131072, free: true, tools: true, recommended: true, tags: ['reasoning', 'slow'], note: 'Anonymous lane is heavily rate-limited; tool support depends on the relay' },
    ],
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.com/v1',
    envKeys: ['SILICONFLOW_API_KEY'],
    keysUrl: 'https://cloud.siliconflow.com/account/ak',
    homepage: 'https://siliconflow.com',
    tier: 'credits',
    tierLabel: '$1 starter credit',
    requiresKey: true,
    freeNote:
      'International site grants a $1 starter credit (no card to start, 10 RPM until a payment method is added). The .cn site has genuinely free models (Qwen3-8B, GLM-4-9B…) but requires Chinese real-name verification — override baseUrl to https://api.siliconflow.cn/v1 if that is your account.',
    staticModels: [
      { id: 'deepseek-ai/DeepSeek-V4-Flash', name: 'DeepSeek V4 Flash', context: 1048576, free: false, tools: true, recommended: true, tags: ['coding', 'reasoning'] },
      { id: 'Qwen/Qwen3-32B', name: 'Qwen3 32B', context: 131072, free: false, tools: true, tags: ['coding'] },
      { id: 'zai-org/GLM-4.7', name: 'GLM-4.7', context: 200000, free: false, tools: true, tags: ['agentic'] },
    ],
  },
  {
    id: 'deepinfra',
    name: 'DeepInfra',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    envKeys: ['DEEPINFRA_API_KEY'],
    keysUrl: 'https://deepinfra.com/dash/api_keys',
    homepage: 'https://deepinfra.com',
    tier: 'credits',
    tierLabel: '$5/mo free credit',
    requiresKey: true,
    freeNote:
      'New accounts get $5 of signup credit plus a recurring monthly free credit (no card required to start), spendable across the open-model catalog at list prices. Lemurix refreshes the live model list when connected.',
    staticModels: [
      { id: 'deepseek-ai/DeepSeek-V4-Flash', name: 'DeepSeek V4 Flash', context: 1048576, free: false, tools: true, recommended: true, tags: ['coding', 'reasoning'] },
      { id: 'Qwen/Qwen3-32B', name: 'Qwen3 32B', context: 131072, free: false, tools: true, tags: ['coding'] },
    ],
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    envKeys: ['FIREWORKS_API_KEY', 'FIREWORKS_AI_API_KEY'],
    keysUrl: 'https://app.fireworks.ai/settings/users/api-keys',
    homepage: 'https://fireworks.ai',
    tier: 'credits',
    tierLabel: '$1 trial credit',
    requiresKey: true,
    freeNote:
      'New accounts receive a $1 trial credit with no card (10 requests/minute until a payment method is added). Serverless open-weight catalog; Lemurix refreshes live models when connected.',
    staticModels: [
      { id: 'accounts/fireworks/models/deepseek-v4p1-flash', name: 'DeepSeek V4.1 Flash (Fireworks)', context: 1048576, free: false, tools: true, recommended: true, tags: ['coding', 'reasoning'] },
      { id: 'accounts/fireworks/models/glm-5.3', name: 'GLM 5.3 (Fireworks)', context: 200000, free: false, tools: true, tags: ['agentic'] },
      { id: 'accounts/fireworks/models/kimi-k3', name: 'Kimi K3 (Fireworks)', context: 262144, free: false, tools: true, tags: ['agentic'] },
    ],
  },
  {
    id: 'scaleway',
    name: 'Scaleway',
    baseUrl: 'https://api.scaleway.ai/v1',
    envKeys: ['SCW_SECRET_KEY', 'SCALEWAY_API_KEY'],
    keysUrl: 'https://console.scaleway.com/iam/api-keys',
    homepage: 'https://www.scaleway.com/en/generative-apis/',
    tier: 'credits',
    tierLabel: '1M free tokens',
    requiresKey: true,
    freeNote:
      'Every new Scaleway customer gets 1,000,000 free tokens across Generative APIs serverless models (EU-hosted, OpenAI-compatible), then pay-as-you-go per million tokens. Lemurix refreshes the live list when connected.',
    staticModels: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', context: 1048576, free: false, tools: true, recommended: true, tags: ['coding', 'reasoning'] },
      { id: 'llama-3.3-70b-instruct', name: 'Llama 3.3 70B', context: 131072, free: false, tools: true, tags: ['fast'] },
    ],
  },
  {
    id: 'vercel',
    name: 'Vercel AI Gateway',
    shortName: 'Vercel',
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    envKeys: ['AI_GATEWAY_API_KEY', 'VERCEL_AI_GATEWAY_API_KEY'],
    keysUrl: 'https://vercel.com/dashboard',
    homepage: 'https://vercel.com/ai-gateway',
    tier: 'credits',
    tierLabel: 'Monthly free credit',
    requiresKey: true,
    freeNote:
      'Vercel AI Gateway routes 600+ models through one OpenAI-compatible endpoint at provider list price (no markup). The free tier is a monthly included credit covering a subset of models with lower per-model limits; BYOK avoids gateway charges entirely.',
    staticModels: [
      { id: 'anthropic/claude-opus-5', name: 'Claude Opus 5 (via Vercel)', context: 200000, free: false, tools: true, recommended: true, tags: ['flagship', 'coding'] },
      { id: 'openai/gpt-5-nano', name: 'GPT-5 Nano (via Vercel)', context: 400000, free: false, tools: true, tags: ['fast'] },
    ],
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    shortName: 'HF',
    baseUrl: 'https://router.huggingface.co/v1',
    envKeys: ['HF_TOKEN', 'HUGGINGFACE_API_KEY', 'HUGGING_FACE_HUB_TOKEN'],
    keysUrl: 'https://huggingface.co/settings/tokens',
    homepage: 'https://huggingface.co/docs/inference-providers',
    tier: 'credits',
    tierLabel: 'PRO includes $2/mo credits',
    requiresKey: true,
    freeNote:
      'Inference Providers router: one token reaches open models across many hosts (append :fastest or :cheapest to a model id for routing). Free accounts currently include no monthly inference credit; PRO ($9/mo) includes $2/mo and purchased credits work too. Lemurix marks these paid-by-credit, never free.',
    staticModels: [
      { id: 'deepseek-ai/DeepSeek-V4.1-Flash:fastest', name: 'DeepSeek V4.1 Flash (fastest)', context: 1048576, free: false, tools: true, recommended: true, tags: ['coding', 'reasoning'] },
      { id: 'Qwen/Qwen3-32B:fastest', name: 'Qwen3 32B (fastest)', context: 131072, free: false, tools: true, tags: ['coding'] },
    ],
  },
  {
    id: 'qwen',
    name: 'Qwen (DashScope)',
    shortName: 'Qwen',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    envKeys: ['DASHSCOPE_API_KEY'],
    keysUrl: 'https://modelstudio.console.alibabacloud.com',
    homepage: 'https://www.alibabacloud.com/en/product/modelstudio',
    tier: 'credits',
    tierLabel: '1M free tokens/model (90 days)',
    requiresKey: true,
    freeNote:
      'Singapore (intl) endpoint: new Model Studio accounts get 1M free tokens per eligible model for 90 days, then pay-as-you-go. Keys are region-specific — use the Beijing endpoint (dashscope.aliyuncs.com) for China keys via a config override. Enable "free quota only" on Alibaba side if you never want a bill.',
    staticModels: [
      { id: 'qwen4-35b-a3b', name: 'Qwen4 35B A3B', context: 262144, free: false, tools: true, recommended: true, tags: ['coding', 'fast'] },
      { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', context: 262144, free: false, tools: true, tags: ['fast'] },
    ],
  },
  {
    id: 'mimo',
    name: 'Xiaomi MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    envKeys: ['XIAOMIMIMO_API_KEY', 'MIMO_API_KEY', 'XIAOMI_API_KEY'],
    keysUrl: 'https://platform.xiaomimimo.com',
    homepage: 'https://platform.xiaomimimo.com',
    tier: 'credits',
    tierLabel: 'Free signup tokens',
    requiresKey: true,
    freeNote:
      'MiMo API grants a large free token allowance on signup (plus $2 with a referral code), then very cheap pay-as-you-go. MiMo-V2.5 class models are strong, fast coding agents with big context windows.',
    staticModels: [
      { id: 'mimo-v2.5-pro', name: 'MiMo-V2.5 Pro', context: 1048576, free: false, tools: true, recommended: true, tags: ['coding', 'agentic', 'reasoning'] },
      { id: 'mimo-v2.5', name: 'MiMo-V2.5', context: 262144, free: false, tools: true, tags: ['coding', 'fast'] },
      { id: 'mimo-v2-flash', name: 'MiMo-V2 Flash', context: 262144, free: false, tools: true, tags: ['fast'] },
    ],
  },
  {
    id: 'stepfun',
    name: 'StepFun',
    baseUrl: 'https://api.stepfun.ai/v1',
    envKeys: ['STEPFUN_API_KEY', 'STEP_API_KEY'],
    keysUrl: 'https://platform.stepfun.ai',
    homepage: 'https://platform.stepfun.ai',
    tier: 'credits',
    tierLabel: 'Cheap PAYG · trial paused',
    requiresKey: true,
    freeNote:
      'International platform (.ai; the .com platform is separate with its own keys). New-user free trials are currently paused for capacity, but Step-3.5 Flash is among the cheapest agent-grade APIs ($0.10/$0.30 per M tokens) and a :free variant runs on OpenRouter.',
    staticModels: [
      { id: 'step-3.5-flash', name: 'Step 3.5 Flash', context: 262144, free: false, tools: true, recommended: true, tags: ['agentic', 'fast'] },
      { id: 'step-5-preview', name: 'Step 5 Preview', context: 262144, free: false, tools: true, tags: ['coding'] },
    ],
  },
  {
    id: 'hyperbolic',
    name: 'Hyperbolic',
    baseUrl: 'https://api.hyperbolic.xyz/v1',
    envKeys: ['HYPERBOLIC_API_KEY'],
    keysUrl: 'https://app.hyperbolic.xyz/settings',
    homepage: 'https://hyperbolic.xyz',
    tier: 'credits',
    tierLabel: 'Starter credits',
    requiresKey: true,
    freeNote:
      'Open-model inference with small starter credits for new accounts, then prepaid pay-as-you-go. Lemurix refreshes the live model list when connected.',
    staticModels: [
      { id: 'deepseek-ai/DeepSeek-V3.2', name: 'DeepSeek V3.2', context: 131072, free: false, tools: true, recommended: true, tags: ['coding', 'reasoning'] },
      { id: 'Qwen/Qwen3-32B', name: 'Qwen3 32B', context: 131072, free: false, tools: true, tags: ['coding'] },
    ],
  },
  {
    id: 'upstage',
    name: 'Upstage Solar',
    shortName: 'Upstage',
    baseUrl: 'https://api.upstage.ai/v1',
    envKeys: ['UPSTAGE_API_KEY'],
    keysUrl: 'https://console.upstage.ai',
    homepage: 'https://www.upstage.ai',
    tier: 'credits',
    tierLabel: 'Dev-plan credits',
    requiresKey: true,
    freeNote:
      'Upstage Solar API with a free developer plan granting trial credits; Solar models are fast and tool-capable. Lemurix refreshes the live model list when connected.',
    staticModels: [
      { id: 'solar-mini', name: 'Solar Mini', context: 32768, free: false, tools: true, recommended: true, tags: ['fast'] },
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    envKeys: ['DEEPSEEK_API_KEY'],
    keysUrl: 'https://platform.deepseek.com/api_keys',
    homepage: 'https://www.deepseek.com',
    tier: 'credits',
    tierLabel: 'PAYG · check for signup grant',
    requiresKey: true,
    freeNote:
      'No published standing free tier: usage is prepaid pay-as-you-go (very cheap, and any granted balance is spent first). Some new accounts receive a one-time grant — check your balance page. The same models are free on OpenRouter/OpenCode Zen when quotas allow.',
    staticModels: [
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', context: 1048576, free: false, tools: true, recommended: true, tags: ['coding', 'reasoning'] },
      { id: 'deepseek-flash', name: 'DeepSeek Flash', context: 1048576, free: false, tools: true, tags: ['fast', 'coding'] },
    ],
  },
  {
    id: 'moonshot',
    name: 'Kimi (Moonshot)',
    shortName: 'Kimi',
    baseUrl: 'https://api.moonshot.ai/v1',
    envKeys: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
    keysUrl: 'https://platform.kimi.ai/console/api-keys',
    homepage: 'https://platform.kimi.ai',
    tier: 'credits',
    tierLabel: 'Min $1 recharge',
    requiresKey: true,
    freeNote:
      'Kimi international platform: no free tier, but a $1 minimum recharge unlocks the API (and $5 cumulative recharge adds a $5 voucher). Keys do not work on the China platform (api.moonshot.cn). Kimi models are also free via OpenCode Zen while quotas last.',
    staticModels: [
      { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', context: 262144, free: false, tools: true, recommended: true, tags: ['agentic', 'coding'] },
    ],
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    baseUrl: 'https://api.minimax.io/v1',
    envKeys: ['MINIMAX_API_KEY'],
    keysUrl: 'https://platform.minimax.io',
    homepage: 'https://www.minimax.io',
    tier: 'credits',
    tierLabel: 'Trial credits · PAYG',
    requiresKey: true,
    freeNote:
      'International platform (.io; China accounts use api.minimaxi.com with separate keys). No standing free tier — new accounts sometimes receive trial credits, and the M Plan subscription uses a separate subscription key. MiniMax-M3 is a strong 1M-context coding model.',
    staticModels: [
      { id: 'MiniMax-M3', name: 'MiniMax-M3', context: 1048576, free: false, tools: true, recommended: true, tags: ['coding', 'agentic'] },
      { id: 'MiniMax-M3.1-Flash', name: 'MiniMax-M3.1 Flash', context: 1048576, free: false, tools: true, tags: ['fast', 'coding'] },
    ],
  },
  {
    id: 'llamacpp',
    name: 'llama.cpp',
    shortName: 'llama.cpp',
    baseUrl: 'http://localhost:8080/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://github.com/ggml-org/llama.cpp',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start llama-server with a model (e.g. llama-server -m model.gguf), default port 8080.',
    freeNote: 'llama.cpp server with an OpenAI-compatible endpoint. Load a tool-capable GGUF (qwen3-coder, devstral, gpt-oss…) and start it with --jinja for tool calling.',
    staticModels: [],
  },
  {
    id: 'localai',
    name: 'LocalAI',
    baseUrl: 'http://localhost:8080/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://localai.io',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start LocalAI (default port 8080; if llama.cpp owns 8080, run LocalAI on another port and override baseUrl in config).',
    freeNote: 'LocalAI’s OpenAI-compatible endpoint for locally hosted models. Shares port 8080 with llama.cpp by default — only one can own it.',
    staticModels: [],
  },
  {
    id: 'vllm',
    name: 'vLLM',
    baseUrl: 'http://localhost:8000/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://docs.vllm.ai',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start with: vllm serve <model>  (default port 8000).',
    freeNote: 'vLLM OpenAI-compatible server. Serve a tool-capable instruct model (--enable-auto-tool-choice --tool-call-parser hermes for Qwen-class models).',
    staticModels: [],
  },
  {
    id: 'sglang',
    name: 'SGLang',
    baseUrl: 'http://localhost:30000/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://github.com/sgl-project/sglang',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start with: python -m sglang.launch_server --model-path <model>  (default port 30000).',
    freeNote: 'SGLang OpenAI-compatible server with fast structured/tool decoding for supported models.',
    staticModels: [],
  },
  {
    id: 'aphrodite',
    name: 'Aphrodite',
    baseUrl: 'http://localhost:2242/v1',
    envKeys: [],
    keysUrl: null,
    homepage: null,
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start aphrodite-endpoint with your model (default port 2242).',
    freeNote: 'Aphrodite Engine OpenAI-compatible server (vLLM fork) for local inference.',
    staticModels: [],
  },
  {
    id: 'koboldcpp',
    name: 'KoboldCpp',
    baseUrl: 'http://localhost:5001/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://koboldai.org',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start KoboldCpp and enable the OpenAI-compatible API (default port 5001).',
    freeNote: 'KoboldCpp local inference with an OpenAI-compatible endpoint. Model/tool support depends on the loaded model and template.',
    staticModels: [],
  },
  {
    id: 'textgen',
    name: 'Text Generation Web UI',
    shortName: 'Oobabooga',
    baseUrl: 'http://localhost:5000/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://github.com/oobabooga/text-generation-webui',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start it with --api --extensions openai (default port 5000).',
    freeNote: 'oobabooga text-generation-webui with the OpenAI-compatible extension enabled.',
    staticModels: [],
  },
  {
    id: 'gpt4all',
    name: 'GPT4All',
    baseUrl: 'http://localhost:4891/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://gpt4all.io',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start the GPT4All server from the app settings (default port 4891).',
    freeNote: 'GPT4All’s local OpenAI-compatible server. Tool calling depends heavily on the model; larger instruct/coder models work best.',
    staticModels: [],
  },
  {
    id: 'jan',
    name: 'Jan',
    baseUrl: 'http://localhost:1337/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://jan.ai',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start the Jan local server in the app (default port 1337).',
    freeNote: 'Jan desktop app local API server (OpenAI-compatible). Load a tool-capable model in Jan first.',
    staticModels: [],
  },
  {
    id: 'xinference',
    name: 'Xinference',
    baseUrl: 'http://localhost:9997/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://inference.readthedocs.io',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start xinference-local and launch a model (default port 9997).',
    freeNote: 'Xorbits Inference (Xinference) OpenAI-compatible endpoint once a model is launched.',
    staticModels: [],
  },
  {
    id: 'lmdeploy',
    name: 'LMDeploy',
    baseUrl: 'http://localhost:23333/v1',
    envKeys: [],
    keysUrl: null,
    homepage: 'https://lmdeploy.readthedocs.io',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start with: lmdeploy serve <model>  (default port 23333).',
    freeNote: 'LMDeploy OpenAI-compatible serving for local models.',
    staticModels: [],
  },
  {
    id: 'litellm',
    name: 'LiteLLM Proxy',
    baseUrl: 'http://localhost:4000/v1',
    envKeys: ['LITELLM_API_KEY', 'LITELLM_MASTER_KEY'],
    keysUrl: null,
    homepage: 'https://docs.litellm.ai',
    tier: 'local',
    tierLabel: 'Local · unlimited & private',
    requiresKey: false,
    local: true,
    startHint: 'Start with: litellm --config your_config.yaml  (default port 4000).',
    freeNote:
      'Your own LiteLLM proxy: every provider you configured there (including free tiers and failover groups) behind one local OpenAI-compatible endpoint. If your proxy requires a key, set LITELLM_API_KEY or store one with lemurix login litellm --key ….',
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
    tools: m.tools === undefined || m.tools === null ? null : Boolean(m.tools),
    vision: m.vision === undefined || m.vision === null ? null : Boolean(m.vision),
    recommended: Boolean(m.recommended),
    tags: Array.isArray(m.tags) ? m.tags : [],
    note: m.note || '',
  };
}

// Non-chat / non-tool model families that must never enter the coding catalog.
const NON_TOOL_RE =
  /(whisper|tts|text-to-speech|speech|transcribe|audio|realtime|embed|embedding|rerank|moderation|guard|safeguard|safety|orpheus|lyria|imagen|dall-?e|sora|veo|aqa|ocr|vision-encoder|reranker|classifier|reward|codex-mini|computer-use|antigravity|deep-research|customtools|nano-banana|translate|summarise|solaria|kokoro|stable-diffusion|image|live-preview|-live\b|robotics|decision-\d|bge-|minilm|paraphrase|gte-|jina-)/i;

/**
 * Can this model accept image input? Explicit `vision` flags win; otherwise
 * a conservative family heuristic (Gemini, GPT-4o/5-class, Claude 3+, Qwen-VL,
 * GLM-4V, Llama vision/4, Pixtral, Kimi-VL, Gemma 3+…). Unknown models are
 * treated as text-only so image turns fail over to a capable model instead of
 * erroring mid-request.
 */
export function modelSupportsVision(provider, model) {
  if (!model) return false;
  if (model.vision === true) return true;
  if (model.vision === false) return false;
  const raw = String(model.id || model.model || '');
  const id = raw.toLowerCase().replace(/^models\//, '');
  if (!id) return false;
  if (/(embed|tts|transcri|audio|whisper|imagen|nano-banana|image-gen|dall-?e|sora|veo|rerank)/.test(id)) return false;
  if (/(^|\/)gemini-/.test(id)) return true;
  if (/(^|\/)gpt-4o|(^|\/)gpt-4\.1|(^|\/)gpt-5|chatgpt-4o/.test(id)) return true;
  if (/(^|\/)o1(-|$)|(^|\/)o3(-|$)|(^|\/)o4(-|$)/.test(id)) return true;
  if (/(^|\/)claude-(3|4|5|sonnet|opus|haiku)/.test(id)) return true;
  if (/qwen\d*(\.\d+)?-vl/.test(id)) return true;
  if (/(^|\/)glm-4(\.\d+)?v(-|$)/.test(id)) return true;
  if (/(^|\/)gemma-[34]/.test(id)) return true;
  if (/llama-?3\.2-vision|llama-4|llava|moondream|internvl|minicpm-v|pixtral|kimi-vl|phi-3-vision|phi-4-vision/.test(id)) return true;
  return false;
}

export function isToolCapableModelId(id, name = '', providerId = '') {
  const s = `${id} ${name}`.toLowerCase();
  if (NON_TOOL_RE.test(s)) return false;
  if (providerId === 'gemini') {
    // Gemma on the Gemini OpenAI-compat endpoint is unreliable/503 and
    // Gemini "omni" models are multimodal live-style endpoints.
    if (/^models\/(gemma-|gemini-.*omni|gemini-.*-image)/.test(id)) return false;
    if (!/^models\/gemini-/.test(id)) return false;
  }
  if (/^scaledown\/toolcall/i.test(id)) return false;
  return true;
}

/**
 * Strict "can this model be used as a tool-calling chat model?" check.
 *
 * Providers that publish `supported_parameters` (OpenRouter, Kilo) are filtered
 * on the explicit `tools` capability. For providers that do not publish it,
 * curated/static models are marked `tools: true` and the rest must pass the
 * strict non-tool ID filter (image/audio/embedding/live/router families are
 * always rejected).
 */
export function modelSupportsTools(provider, model) {
  if (!model) return false;
  if (model.tools === false) return false;
  if (model.tools === true) return true;
  if (!isToolCapableModelId(model.id, model.name || '', provider?.id)) return false;
  if (Array.isArray(model.supported_parameters)) return model.supported_parameters.includes('tools');
  return true;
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
    native: def.native || null,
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
    // Keep the placeholder when the account is missing. The client uses this
    // as an explicit configuration error instead of silently calling a URL
    // with an empty account segment.
    if (accountId) url = url.replace(/\{account_id\}/g, encodeURIComponent(accountId));
  }
  return url;
}

/** All static models for a provider (curated = verified tool-capable). */
export function staticModels(provider) {
  return (provider.staticModels || [])
    .map((m) => normalizeModel({ ...m, tools: m.tools === false ? false : true }, provider))
    .filter((m) => isToolCapableModelId(m.id, m.name || '', provider?.id));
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
