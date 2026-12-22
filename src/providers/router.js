import { getCredential, providerConfigured } from '../auth.js';
import { getCatalog } from './catalog.js';
import { pickBestLocalModel } from './registry.js';
import { parseModelSpec } from '../util/misc.js';

function missingReason(provider, credential) {
  if (!provider.requiresKey) return null;
  if (!credential.key) return `no API key (run \`fuse login ${provider.id}\`)`;
  if (provider.needsAccountId && !credential.accountId) return `missing Account ID (run \`fuse login ${provider.id}\`)`;
  return null;
}

/**
 * Resolve the ordered list of provider/model candidates for a request.
 * Returns { candidates, notes, explicit } where candidates are
 * { provider, model, modelMeta, credential, spec, providerName }.
 */
export async function resolveCandidates(config, { spec, allowFallback = config.fallback !== false, catalog = null, refresh = false, signal } = {}) {
  const cat = catalog || (await getCatalog(config, { refresh, signal }));
  const requested = spec || config.model || 'auto';
  const parsed = parseModelSpec(requested);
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

  // 1) Explicit model request.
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
          add(provider, parsed.model);
        }
      }
    } else {
      // Bare model id: find a provider that offers it.
      for (const provider of cat.providers) {
        const res = cat.byProvider[provider.id];
        const meta = res?.models.find((m) => m.id === parsed.model);
        if (!meta) continue;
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
      const miss = missingReason(provider, cred);
      if (miss) continue;
      const models = res.models || [];
      if (!models.length) continue;
      // Failover should move to a different provider, not another model on the
      // provider that was just tried (e.g. an explicit model on provider A).
      if (candidates.some((c) => c.provider.id === provider.id)) continue;

      let pick = null;
      if (provider.dynamic === 'openrouter-free') {
        pick = models.find((m) => m.id === 'openrouter/free') || models.find((m) => m.recommended) || models[0];
      } else if (provider.local) {
        pick = models.find((m) => m.recommended) || pickBestLocalModel(models) || models[0];
      } else {
        pick = models.find((m) => m.recommended) || models[0];
      }
      if (pick) add(provider, pick.id, pick);
    }
  }

  return { candidates, notes, explicit: parsed };
}

/** Compact one-line description for status bars and logs. */
export function candidateLabel(c) {
  return c?.spec || 'no model';
}
