import { getCredential } from '../auth.js';
import { getCatalog } from './catalog.js';
import { modelSupportsTools, pickBestLocalModel } from './registry.js';
import { parseModelSpec } from '../util/misc.js';

// How many concrete OpenRouter free models to try before falling back to the
// generic `openrouter/free` router (which adds a little latency/indirection).
const OPENROUTER_AUTO_CONCRETE = 4;

function missingReason(provider, credential) {
  if (!provider.requiresKey) return null;
  if (!credential.key) return `no API key (run \`lemurix login ${provider.id}\`)`;
  if (provider.needsAccountId && !credential.accountId) return `missing Account ID (run \`lemurix login ${provider.id}\`)`;
  return null;
}

/**
 * Resolve the ordered list of provider/model candidates for a request.
 *
 * - Explicit models come first (never skipped by cooldowns).
 * - The auto chain prefers concrete free models; for OpenRouter it tries
 *   several concrete free models before `openrouter/free`, so one upstream
 *   rate-limit does not force the generic router or another provider.
 * - `avoid` is an optional { spec: untilTimestamp } map (session cooldowns).
 *   Recently failed candidates are skipped in the auto chain; if cooldowns
 *   would leave no candidates at all, they are ignored rather than dead-ending.
 *
 * Returns { candidates, notes, explicit } where candidates are
 * { provider, model, modelMeta, credential, spec, providerName }.
 */
export async function resolveCandidates(config, { spec, allowFallback = config.fallback !== false, catalog = null, refresh = false, signal, avoid = null } = {}) {
  const cat = catalog || (await getCatalog(config, { refresh, signal }));
  const requested = spec || config.model || 'auto';
  const parsed = parseModelSpec(requested);
  const now = Date.now();

  const isAvoided = (specKey, useAvoid) => {
    if (!useAvoid || !avoid) return false;
    const value = typeof avoid.get === 'function' ? avoid.get(specKey) : avoid[specKey];
    return typeof value === 'number' && value > now;
  };

  function build(useAvoid) {
    const candidates = [];
    const notes = [];
    const seen = new Set();

    function add(provider, modelId, meta = null) {
      const key = `${provider.id}/${modelId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      const res = cat.byProvider[provider.id];
      const modelMeta = meta || res?.models.find((m) => m.id === modelId) || null;
      candidates.push({
        provider,
        model: modelId,
        modelMeta,
        credential: getCredential(provider),
        spec: key,
        providerName: provider.name || provider.id,
      });
      return true;
    }

    // 1) Explicit model request (always tried, even if it recently failed).
    if (parsed.model !== 'auto') {
      if (parsed.provider) {
        const provider = cat.providers.find((p) => p.id === parsed.provider);
        if (!provider) {
          notes.push({ type: 'unknown_provider', providerId: parsed.provider });
        } else {
          const cred = getCredential(provider);
          const miss = missingReason(provider, cred);
          if (miss) {
            notes.push({ type: 'unconfigured', providerId: provider.id, reason: miss });
          } else {
            const res = cat.byProvider[provider.id];
            const meta = res?.models.find((m) => m.id === parsed.model) || null;
            if (meta && !modelSupportsTools(provider, meta)) {
              notes.push({ type: 'tools_unsupported', spec: `${provider.id}/${parsed.model}` });
            } else {
              add(provider, parsed.model, meta);
            }
          }
        }
      } else {
        // Bare model id: find a provider that offers it.
        for (const provider of cat.providers) {
          const res = cat.byProvider[provider.id];
          const meta = res?.models.find((m) => m.id === parsed.model);
          if (!meta) continue;
          if (!modelSupportsTools(provider, meta)) {
            notes.push({ type: 'tools_unsupported', spec: `${provider.id}/${parsed.model}` });
            continue;
          }
          const miss = missingReason(provider, getCredential(provider));
          if (miss) {
            notes.push({ type: 'unconfigured', providerId: provider.id, reason: miss });
          } else {
            add(provider, parsed.model, meta);
          }
        }
        if (!candidates.length && !notes.some((n) => n.type === 'unconfigured')) notes.push({ type: 'unknown_model', model: parsed.model });
      }
    }

    // 2) Automatic chain (also used as failover for explicit models).
    const shouldAuto = parsed.model === 'auto' || allowFallback;
    if (shouldAuto) {
      const order = [];
      for (const id of Array.isArray(config.autoOrder) ? config.autoOrder : []) if (!order.includes(id)) order.push(id);
      for (const p of cat.providers) if (p.custom && !order.includes(p.id)) order.push(p.id);

      for (const id of order) {
        const provider = cat.providers.find((p) => p.id === id);
        if (!provider || provider.invalid) continue;
        const res = cat.byProvider[id];
        if (!res) continue;
        const cred = getCredential(provider);
        if (missingReason(provider, cred)) continue;
        const models = (res.models || []).filter((m) => modelSupportsTools(provider, m));
        if (!models.length) continue;

        if (provider.dynamic === 'openrouter-free' || provider.dynamic === 'kilo-free') {
          // Free gateways: concrete free models first (recommended/top-ranked
          // first), then the generic free router as the provider's safety net.
          const concrete = models.filter((m) => m.free === true && !/router$|\/free$/.test(m.id));
          const ranked = [...concrete.filter((m) => m.recommended), ...concrete.filter((m) => !m.recommended)];
          const fresh = ranked.filter((m) => !isAvoided(`${provider.id}/${m.id}`, useAvoid));
          const picks = fresh.slice(0, OPENROUTER_AUTO_CONCRETE);
          for (const m of picks) add(provider, m.id, m);
          const router = models.find((m) => m.id === 'openrouter/free');
          // The router is the last OpenRouter candidate, skipped while it is
          // cooling down so auto can move on to other providers. If every
          // candidate ends up cooling down, resolveCandidates falls back to
          // build(false) at the end, so auto never dead-ends.
          if (router && !isAvoided(`${provider.id}/${router.id}`, useAvoid)) add(provider, router.id, router);
          continue;
        }

        // Other providers: one model per provider (recommended first).
        if (candidates.some((c) => c.provider.id === provider.id)) continue;
        let pick = provider.local ? models.find((m) => m.recommended) || pickBestLocalModel(models) || models[0] : models.find((m) => m.recommended) || models[0];
        if (pick && isAvoided(`${provider.id}/${pick.id}`, useAvoid)) {
          const alt = models.find((m) => !isAvoided(`${provider.id}/${m.id}`, useAvoid));
          if (alt) pick = alt;
          else continue;
        }
        if (pick) add(provider, pick.id, pick);
      }
    }

    return { candidates, notes, explicit: parsed };
  }

  const first = build(Boolean(avoid));
  if (!first.candidates.length && avoid) return build(false);
  return first;
}

/** Compact one-line description for status bars and logs. */
export function candidateLabel(c) {
  return c?.spec || 'no model';
}
