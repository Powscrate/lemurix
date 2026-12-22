import fs from 'node:fs';
import path from 'node:path';
import { cacheDir, ensureDir, modelsCacheFile } from '../paths.js';
import { getCredential, providerConfigured } from '../auth.js';
import { getProviders, normalizeModel, pickBestLocalModel, prettyModelName, resolveBaseUrl, staticModels } from './registry.js';
import { listModels } from './client.js';
import { sleep, truncate } from '../util/misc.js';
import { isAbort } from './errors.js';

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
// Bump when cached model ordering/flags change so stale catalog caches refresh.
const CACHE_VERSION = 3;
const NON_CHAT_RE =
  /(whisper|tts|text-to-speech|speech|transcribe|audio|realtime|embed|embedding|rerank|moderation|guard|safeguard|orpheus|lyria|imagen|dall-?e|sora|veo|aqa|ocr|vision-encoder|reranker|classifier|reward|codex-mini|computer-use)/i;

export function isChatModelId(id, name = '') {
  const s = `${id} ${name}`.toLowerCase();
  if (NON_CHAT_RE.test(s)) return false;
  return true;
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
    if (NON_CHAT_RE.test(id) && id !== 'openrouter/free') continue;
    const isRouter = id === 'openrouter/free';
    const entry = {
      id,
      name: m.name || prettyModelName(id, { id: 'openrouter' }),
      context: Number(m.context_length) || null,
      free: true,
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
  const cacheFresh = cached && Array.isArray(cached.models) && now - cached.fetchedAt < CACHE_TTL_MS;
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

  // Public catalogs can be listed without a key.
  const canList = provider.dynamic === 'openrouter-free' || !provider.requiresKey || (credential.key && (!provider.needsAccountId || credential.accountId));
  if (!canList) return result;

  try {
    let live;
    if (provider.dynamic === 'openrouter-free') {
      live = await fetchOpenRouterFreeModels({ signal });
    } else {
      const raw = await listModels(provider, credential, { signal, timeoutMs: provider.local ? 2500 : 15_000 });
      live = raw.filter((m) => isChatModelId(m.id, m.name || '')).map((m) => ({
        id: m.id,
        name: m.name || null,
        context: m.context || null,
        aliases: Array.isArray(m.raw?.aliases) ? m.raw.aliases.filter((a) => typeof a === 'string') : [],
      }));
    }
    const merged = mergeLiveWithStatic(provider, live);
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
  if (provider.dynamic === 'openrouter-free') {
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
          // Trust the live ranking; the generic router is never "recommended".
          recommended: m.id !== 'openrouter/free' && (m.recommended !== undefined ? Boolean(m.recommended) : Boolean(meta?.recommended)),
          tags: m.tags?.length ? m.tags : meta?.tags?.length ? meta.tags : [],
          note: m.id === 'openrouter/free' ? m.note || meta?.note || '' : m.note || meta?.note || '',
        },
        provider,
      );
      out.push(merged);
      seen.add(m.id);
    }
    if (!seen.has('openrouter/free')) {
      out.push(normalizeModel({ id: 'openrouter/free', name: 'Free Models Router', context: 200000, free: true, recommended: false, tags: ['fallback'], note: 'Fallback router — used when concrete free models are unavailable' }, provider));
    }
    return out;
  }

  const staticList = staticModels(provider);
  const staticById = new Map(staticList.map((m) => [m.id, m]));
  const effectiveLive = dedupeAliasModels(live);
  const liveById = new Map(effectiveLive.map((m) => [m.id, m]));
  const out = [];
  const seen = new Set();

  if (provider.local) {
    const picked = pickBestLocalModel(live);
    const ordered = [...(picked ? [picked] : []), ...live.filter((m) => m !== picked)];
    for (const m of ordered) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(
        normalizeModel(
          {
            id: m.id,
            name: m.name || prettyModelName(m.id, provider),
            context: m.context || provider.defaultContext || null,
            free: true,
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
export function flattenCatalog(catalog, { includeUnconfigured = false } = {}) {
  const out = [];
  for (const provider of catalog.providers) {
    const res = catalog.byProvider[provider.id];
    if (!res) continue;
    if (!includeUnconfigured && !res.configured) continue;
    for (const model of res.models) out.push({ provider, model, result: res, spec: `${provider.id}/${model.id}` });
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
