import fs from 'node:fs';
import path from 'node:path';
import { cacheDir, ensureDir, modelsCacheFile } from '../paths.js';
import { getCredential, providerConfigured } from '../auth.js';
import {
  getProviders,
  isToolCapableModelId,
  modelSupportsTools,
  normalizeModel,
  pickBestLocalModel,
  prettyModelName,
  resolveBaseUrl,
  staticModels,
} from './registry.js';
import { listModels } from './client.js';
import { sleep, truncate } from '../util/misc.js';
import { isAbort } from './errors.js';

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
// Bump when cached model ordering/flags change so stale catalog caches refresh.
const CACHE_VERSION = 5;

export function isChatModelId(id, name = '', providerId = '') {
  return isToolCapableModelId(id, name, providerId);
}

function readCache() {
  try {
    const j = JSON.parse(fs.readFileSync(modelsCacheFile(), 'utf8'));
    if (j && typeof j === 'object' && j.version === CACHE_VERSION && j.providers) return j;
  } catch {
    /* no cache */
  }
  return { version: CACHE_VERSION, providers: {} };
}

function writeCache(cache) {
  try {
    ensureDir(cacheDir(), 0o700);
    const file = modelsCacheFile();
    const tmp = path.join(cacheDir(), `.models.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify({ version: CACHE_VERSION, providers: cache.providers || {} }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* caching is best-effort */
  }
}

function cacheEntry(providerId, entry) {
  const cache = readCache();
  cache.providers[providerId] = entry;
  writeCache(cache);
}

export function clearModelsCache(providerId = null) {
  if (!providerId) {
    writeCache({ providers: {} });
    return;
  }
  const cache = readCache();
  delete cache.providers[providerId];
  writeCache(cache);
}

function inferTags(id) {
  const s = String(id).toLowerCase();
  const tags = [];
  if (/coder|coding|code/.test(s)) tags.push('coding');
  if (/reason|thinking|nemotron|intellect|o[134](-|$)/.test(s)) tags.push('reasoning');
  if (/agent|glm|nemotron|kimi|minimax|gpt-oss/.test(s)) tags.push('agentic');
  if (/flash|lightning|fast|tiny|lite|small|nano/.test(s)) tags.push('fast');
  return [...new Set(tags)];
}

function firstSentence(text, max = 160) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const m = s.match(/^.*?[.!?](\s|$)/);
  return truncate(m ? m[0].trim() : s, max);
}

export const OPENROUTER_FREE_RECOMMENDED = 4;

function scoreFreeModel(m) {
  // openrouter/free is a router, not a concrete model. Keep it as the last fallback.
  if (m.id === 'openrouter/free') return -1e9;
  const id = m.id.toLowerCase();
  let s = Math.min(20, Math.log10(Math.max(1000, m.context || 1000)) * 4);
  if (/nemotron[-_]?3[-_.]?ultra/.test(id)) s += 160;
  if (/glm[-_]?5(\.\d+)?/.test(id)) s += 150;
  if (/intellect[-_]?4/.test(id)) s += 130;
  if (/gemma[-_]?4[-_.]?31b/.test(id)) s += 120;
  if (/gemma[-_]?4/.test(id)) s += 30;
  if (/qwen.*coder|deepseek|kimi|minimax|gpt-oss/.test(id)) s += 110;
  if (/nemotron[-_]?3\.5[-_]?super/.test(id)) s += 80;
  if (/nemotron[-_]?3\.5[-_]?lightning/.test(id)) s += 60;
  if (/nemotron[-_]?3[-_.]?nano/.test(id)) s += 50;
  if (/flint/.test(id)) s += 45;
  if (/(lfm|toolcall|guard|safety|1\.7b|tiny|mini|small)/.test(id)) s -= 70;
  if (/([-_.]vl\b|vision)/.test(id)) s -= 10;
  return s;
}

/** Fetch OpenRouter's public model catalog and keep free, tool-capable chat models. */
export async function fetchOpenRouterFreeModels({ signal } = {}) {
  const res = await fetch('https://openrouter.ai/api/v1/models', {
    headers: { Accept: 'application/json', 'User-Agent': 'Lemurix/0.1' },
    signal,
  });
  if (!res.ok) throw new Error(`OpenRouter models endpoint returned HTTP ${res.status}`);
  const json = await res.json();
  const raw = Array.isArray(json?.data) ? json.data : [];
  const models = [];
  const routers = [];
  for (const m of raw) {
    const id = String(m.id || '');
    if (!id) continue;
    // ScaleDown's toolcall models can only emit a tool choice when a tools
    // array is provided; they are not general coding models.
    if (/^scaledown\/toolcall/i.test(id)) continue;
    const isFree = id === 'openrouter/free' || id.endsWith(':free') || (Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0 && Number.isFinite(Number(m.pricing?.prompt)));
    if (!isFree) continue;
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    if (!params.includes('tools')) continue;
    const outMods = m.architecture?.output_modalities;
    if (Array.isArray(outMods) && outMods.length && !outMods.includes('text')) continue;
    if (!isChatModelId(id, m.name || '', 'openrouter') && id !== 'openrouter/free') continue;
    const isRouter = id === 'openrouter/free';
    const entry = {
      id,
      name: m.name || prettyModelName(id, { id: 'openrouter' }),
      context: Number(m.context_length) || null,
      free: true,
      tools: true,
      recommended: false,
      tags: isRouter ? ['fallback'] : inferTags(id),
      note: isRouter ? 'Fallback router — Lemurix tries concrete free models first, then lets OpenRouter route' : firstSentence(m.description || ''),
      created: m.created || 0,
    };
    (isRouter ? routers : models).push(entry);
  }
  models.sort((a, b) => scoreFreeModel(b) - scoreFreeModel(a) || (b.context || 0) - (a.context || 0));
  models.slice(0, OPENROUTER_FREE_RECOMMENDED).forEach((m) => {
    m.recommended = true;
  });
  // Concrete free models first; the generic router is the final fallback.
  return [...models, ...routers];
}

const FREE_TOOL_SOURCES = {
  'kilo-free': {
    url: 'https://ai-gateway.kilo.ai/api/v1/models',
    match: (m) => String(m.id || '').endsWith(':free') && Array.isArray(m.supported_parameters) && m.supported_parameters.includes('tools'),
  },
  'vaaya-free': {
    url: 'https://vaaya.ai/api/llm/v1/models',
    // Vaaya does not publish supported_parameters, so use the verified free
    // tool-capable chat model allowlist from its docs.
    match: (m) => [
      'openai/gpt-oss-120b:free',
      'openai/gpt-oss-20b:free',
      'deepseek/deepseek-v4.1-flash:free',
      'deepseek/deepseek-v4-flash:free',
      'google/gemma-4-26b-a4b-it:free',
      'vaaya/free',
    ].includes(String(m.id || '')),
  },
  'zai-free': {
    url: 'https://api.z.ai/api/paas/v4/models',
    match: (m) => ['glm-4.7-flash', 'glm-4.5-flash'].includes(String(m.id || '')),
  },
  'aihubmix-free': {
    url: 'https://aihubmix.com/v1/models',
    auth: true,
    // Free models are exactly the zero-price *-free IDs on AiHubMix's public
    // catalog; paid variants never carry the suffix.
    match: (m) => String(m.id || '').endsWith('-free'),
  },
  'requesty-free': {
    url: 'https://router.requesty.ai/v1/models',
    auth: true,
    // OpenRouter-shaped catalog: only explicit zero-price chat models that
    // declare tool support (or do not publish capabilities at all) qualify.
    match: (m) => {
      const pricing = m?.pricing;
      const zero = (v) => Number.isFinite(Number(v)) && Number(v) === 0;
      if (!pricing || !zero(pricing.prompt) || !zero(pricing.completion)) return false;
      if (Array.isArray(m.supported_parameters) && !m.supported_parameters.includes('tools')) return false;
      return true;
    },
  },
};

/** Fetch free tool-capable models from gateways that publish capabilities. */
export async function fetchFreeToolModels(dynamic, { signal, credential } = {}) {
  const src = FREE_TOOL_SOURCES[dynamic];
  if (!src) throw new Error(`Unknown dynamic catalog: ${dynamic}`);
  const headers = { Accept: 'application/json', 'User-Agent': 'Lemurix/0.2' };
  if (src.auth && credential?.key) headers.Authorization = `Bearer ${credential.key}`;
  const res = await fetch(src.url, { headers, signal });
  if (!res.ok) throw new Error(`Models endpoint returned HTTP ${res.status}`);
  const json = await res.json();
  const raw = Array.isArray(json?.data) ? json.data : [];
  return raw
    .filter((m) => m && m.id && src.match(m) && isChatModelId(String(m.id), m.name || ''))
    .map((m) => ({
      id: String(m.id),
      name: m.name || prettyModelName(String(m.id), { id: 'kilo' }),
      context: Number(m.context_length) || null,
      aliases: [],
    }));
}

/** Fetch OVH's free, function-calling models by joining its two public catalogs. */
export async function fetchOvhFreeToolModels({ signal } = {}) {
  const [modelsRes, catRes] = await Promise.all([
    fetch('https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models', { headers: { Accept: 'application/json', 'User-Agent': 'Lemurix/0.2' }, signal }),
    fetch('https://catalog.endpoints.ai.ovh.net/rest/v1/models_v2', { headers: { Accept: 'application/json', 'User-Agent': 'Lemurix/0.2' }, signal }),
  ]);
  if (!modelsRes.ok || !catRes.ok) throw new Error(`OVH catalog returned HTTP ${modelsRes.status}/${catRes.status}`);
  const [modelsJson, catJson] = await Promise.all([modelsRes.json(), catRes.json()]);
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const byNorm = new Map((Array.isArray(catJson) ? catJson : []).map((c) => [norm(c.id), c]));
  return (Array.isArray(modelsJson?.data) ? modelsJson.data : [])
    .filter((m) => {
      const c = byNorm.get(norm(m.id));
      const price = Number(m.pricing?.prompt);
      const outPrice = Number(m.pricing?.completion);
      // Missing pricing must not be treated as free: only explicit zero prices
      // qualify for the free catalog.
      return Number.isFinite(price) && Number.isFinite(outPrice) && price === 0 && outPrice === 0 && c?.metadata?.model_specs?.capabilities?.function_calling === true && isChatModelId(String(m.id), m.name || '');
    })
    .map((m) => ({
      id: String(m.id),
      name: m.name || prettyModelName(String(m.id)),
      context: Number(m.context_length) || null,
      aliases: [],
    }));
}

/**
 * Models for one provider, merging live lists with curated metadata.
 * Returns { providerId, models, source: 'live'|'cache'|'static'|'offline', fetchedAt, error, configured, stale }.
 */
export async function modelsForProvider(provider, config, { refresh = false, signal, allowNetwork = true } = {}) {
  const credential = getCredential(provider);
  const configured = providerConfigured(provider);
  const cache = readCache();
  const cached = cache.providers[provider.id];
  const now = Date.now();
  // Local servers come and go (and users pull new models): re-probe them
  // frequently instead of trusting a 12h catalog cache, otherwise Ollama
  // started after launch stays "offline" for the whole session.
  const ttlMs = provider.local ? 60_000 : CACHE_TTL_MS;
  const cacheFresh = cached && Array.isArray(cached.models) && now - cached.fetchedAt < ttlMs;
  const baseStatic = staticModels(provider);
  const result = {
    providerId: provider.id,
    models: baseStatic,
    source: 'static',
    fetchedAt: null,
    error: null,
    configured,
    local: Boolean(provider.local),
    stale: false,
  };

  if (!allowNetwork) {
    if (cacheFresh) {
      result.models = cached.models;
      result.source = 'cache';
      result.fetchedAt = cached.fetchedAt;
    }
    return result;
  }

  if (!refresh && cacheFresh) {
    result.models = cached.models;
    result.source = 'cache';
    result.fetchedAt = cached.fetchedAt;
    return result;
  }

  // Public catalogs can be listed without a key. Keyed dynamic catalogs
  // (zai-free, requesty-free) only fetch when a credential exists.
  const publicDynamic =
    provider.dynamicPublic === true || ['openrouter-free', 'kilo-free', 'vaaya-free', 'aihubmix-free'].includes(provider.dynamic);
  const canList = publicDynamic || !provider.requiresKey || (credential.key && (!provider.needsAccountId || credential.accountId));
  if (!canList) return result;

  try {
    let live;
    if (provider.dynamic === 'openrouter-free') {
      live = await fetchOpenRouterFreeModels({ signal });
    } else if (provider.dynamic === 'ovh-free') {
      live = await fetchOvhFreeToolModels({ signal });
    } else if (publicDynamic || (typeof provider.dynamic === 'string' && provider.dynamic.endsWith('-free'))) {
      live = await fetchFreeToolModels(provider.dynamic, { signal, credential });
    } else {
      const raw = await listModels(provider, credential, { signal, timeoutMs: provider.listTimeoutMs || (provider.local ? 10_000 : 15_000) });
      live = raw
        .filter((m) => isChatModelId(m.id, m.name || '', provider.id))
        .filter((m) => modelSupportsTools(provider, { ...m, tools: m.raw?.supported_parameters ? undefined : null }))
        .map((m) => ({
          id: m.id,
          name: m.name || null,
          context: m.context || null,
          supported_parameters: Array.isArray(m.raw?.supported_parameters) ? m.raw.supported_parameters : undefined,
          aliases: Array.isArray(m.raw?.aliases) ? m.raw.aliases.filter((a) => typeof a === 'string') : [],
        }));
    }
    const merged = mergeLiveWithStatic(provider, live);
    if (!merged.length && baseStatic.length) {
      // A live catalog that filtered everything out (or a stale endpoint
      // shape) must not strand a configured provider with zero models:
      // fall back to the curated static list.
      result.models = baseStatic;
      result.source = 'static';
      result.fetchedAt = now;
      result.error = 'live catalog returned no usable models';
      return result;
    }
    result.models = merged;
    result.source = 'live';
    result.fetchedAt = now;
    cacheEntry(provider.id, { fetchedAt: now, models: merged, source: 'live' });
    return result;
  } catch (err) {
    if (isAbort(err)) throw err;
    result.error = err?.message || String(err);
    if (cached && Array.isArray(cached.models)) {
      result.models = cached.models;
      result.source = 'cache';
      result.fetchedAt = cached.fetchedAt;
      result.stale = true;
    } else {
      result.models = baseStatic;
    }
    if (provider.local) result.source = result.source === 'static' ? 'offline' : result.source;
    return result;
  }
}

/**
 * Collapse provider aliases into a single entry. Mistral (for example) lists
 * the same model under many IDs (mistral-medium-latest, mistral-medium, …);
 * without this the picker shows 23 mostly-duplicate rows. The friendliest ID
 * wins: "-latest" preferred, internal aliases (vibe, magistral, fim) avoided.
 */
function dedupeAliasModels(live) {
  const byId = new Map(live.map((m) => [m.id, m]));
  const seenIds = new Set();
  const seenGroups = new Set();
  const out = [];
  const score = (id) => (id.endsWith('-latest') ? 10 : 0) - (/vibe/i.test(id) ? 4 : 0) - (/^magistral/.test(id) ? 3 : 0) - (/fim/i.test(id) ? 2 : 0) + (id.length <= 32 ? 1 : 0);
  for (const m of live) {
    if (seenIds.has(m.id)) continue;
    const aliases = Array.isArray(m.aliases) ? m.aliases : [];
    const groupIds = [...new Set([m.id, ...aliases])].filter((id) => byId.has(id));
    const groupKey = [...groupIds].sort().join('\u0000');
    seenIds.add(m.id);
    if (seenGroups.has(groupKey)) continue;
    seenGroups.add(groupKey);
    const repId = [...groupIds].sort((a, b) => score(b) - score(a) || a.length - b.length || a.localeCompare(b))[0] || m.id;
    const rep = byId.get(repId) || m;
    out.push({ ...rep, aliases: [] });
    for (const id of groupIds) seenIds.add(id);
  }
  return out;
}

function mergeLiveWithStatic(provider, live) {
  const isFreeDynamic = typeof provider.dynamic === 'string' && provider.dynamic.endsWith('-free');
  if (isFreeDynamic) {
    // Keep curated static metadata for ids that still exist, but trust live ordering.
    const staticById = new Map(staticModels(provider).map((m) => [m.id, m]));
    const seen = new Set();
    const out = [];
    for (const m of live) {
      const meta = staticById.get(m.id);
      const merged = normalizeModel(
        {
          ...(meta || {}),
          ...m,
          name: meta?.name || m.name || prettyModelName(m.id, provider),
          context: m.context || meta?.context || null,
          free: true,
          tools: true,
          // Trust the live ranking; generic routers are never "recommended".
          recommended: !/router$|\/free$/.test(m.id) && (m.recommended !== undefined ? Boolean(m.recommended) : Boolean(meta?.recommended)),
          tags: m.tags?.length ? m.tags : meta?.tags?.length ? meta.tags : [],
          note: m.note || meta?.note || '',
        },
        provider,
      );
      out.push(merged);
      seen.add(m.id);
    }
    return out;
  }

  const staticList = staticModels(provider);
  const staticById = new Map(staticList.map((m) => [m.id, m]));
  const effectiveLive = dedupeAliasModels(live.filter((m) => isToolCapableModelId(m.id, m.name || '', provider.id) && modelSupportsTools(provider, m)));
  const liveById = new Map(effectiveLive.map((m) => [m.id, m]));
  const out = [];
  const seen = new Set();

  if (provider.local) {
    const toolLive = live.filter((m) => isToolCapableModelId(m.id, m.name || '', provider.id) && modelSupportsTools(provider, m));
    const picked = pickBestLocalModel(toolLive);
    const ordered = [...(picked ? [picked] : []), ...toolLive.filter((m) => m !== picked)];
    for (const m of ordered) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(
        normalizeModel(
          {
            id: m.id,
            name: m.name || prettyModelName(m.id, provider),
            context: m.context || provider.defaultContext || 8192,
            free: true,
            tools: true,
            recommended: m === picked,
            tags: m === picked ? ['local', 'recommended'] : ['local'],
          },
          provider,
        ),
      );
    }
    return out;
  }

  // Configured cloud provider: static recommended models first (if still live),
  // then the remaining live models.
  for (const sm of staticList) {
    if (!liveById.has(sm.id)) continue;
    const lm = liveById.get(sm.id);
    seen.add(sm.id);
    out.push(
      normalizeModel(
        {
          ...sm,
          name: sm.name || lm.name || prettyModelName(sm.id, provider),
          context: lm.context || sm.context || provider.defaultContext || null,
        },
        provider,
      ),
    );
  }
  const rest = effectiveLive
    .filter((m) => !seen.has(m.id))
    .map((m) => ({ ...m, _score: modelPreferenceScore(m.id) }))
    .sort((a, b) => b._score - a._score || a.id.localeCompare(b.id));
  for (const lm of rest) {
    seen.add(lm.id);
    // Use the provider's display name when it looks like a real name (has
    // capitals/spaces); otherwise prettify the canonical id.
    const displayName = lm.name && lm.name !== lm.id && /[A-Z\s]/.test(lm.name) ? lm.name : prettyModelName(lm.id, provider);
    out.push(
      normalizeModel(
        {
          id: lm.id,
          name: displayName,
          context: lm.context || provider.defaultContext || null,
          free: null,
          tools: true,
          tags: inferTags(lm.id),
        },
        provider,
      ),
    );
  }
  return out;
}

function modelPreferenceScore(id) {
  const s = String(id).toLowerCase();
  if (/(coder|code|devstral)/.test(s)) return 100;
  if (/(gpt-oss|deepseek|glm|kimi|minimax|nemotron|qwen)/.test(s)) return 80;
  if (/(command|mistral|magistral|gemma|llama)/.test(s)) return 60;
  return 20;
}

/** Fetch model lists for every provider concurrently. */
export async function getCatalog(config, { refresh = false, signal, allowNetwork = true, providerIds = null } = {}) {
  const providers = getProviders(config).filter((p) => !p.invalid && (!providerIds || providerIds.includes(p.id)));
  const results = await Promise.all(
    providers.map(async (provider) => {
      try {
        return [provider.id, await modelsForProvider(provider, config, { refresh, signal, allowNetwork })];
      } catch (err) {
        if (isAbort(err)) throw err;
        return [
          provider.id,
          {
            providerId: provider.id,
            models: staticModels(provider),
            source: 'static',
            fetchedAt: null,
            error: err.message || String(err),
            configured: providerConfigured(provider),
            local: Boolean(provider.local),
            stale: false,
          },
        ];
      }
    }),
  );
  return {
    providers,
    byProvider: Object.fromEntries(results),
    fetchedAt: Date.now(),
  };
}

/** All models across configured providers (used by pickers and routers). */
export function flattenCatalog(catalog, { includeUnconfigured = false, toolsOnly = true } = {}) {
  const out = [];
  for (const provider of catalog.providers) {
    const res = catalog.byProvider[provider.id];
    if (!res) continue;
    if (!includeUnconfigured && !res.configured) continue;
    for (const model of res.models) {
      if (toolsOnly && !modelSupportsTools(provider, model)) continue;
      out.push({ provider, model, result: res, spec: `${provider.id}/${model.id}` });
    }
  }
  return out;
}

export async function validateProviderSetup(provider, credential) {
  // Re-exported here to keep imports convenient for command modules.
  const { validateCredential } = await import('./client.js');
  return validateCredential(provider, credential);
}

export { CACHE_TTL_MS, readCache as readModelsCache, resolveBaseUrl };
// sleep is imported for API symmetry in tests that mock timers; keep a reference.
void sleep;
