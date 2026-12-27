import { getCredential, getCredentials, credentialUsable } from '../auth.js';
import { getCatalog } from './catalog.js';
import { modelSupportsTools, pickBestLocalModel } from './registry.js';
import { parseModelSpec } from '../util/misc.js';

// How many concrete OpenRouter free models to try before falling back to the
// generic `openrouter/free` router (which adds a little latency/indirection).
const OPENROUTER_AUTO_CONCRETE = 4;

function missingReason(provider, credential) {
  if (provider.requiresKey && !credential?.key) return `no API key (run \`lemurix login ${provider.id}\`)`;
  if (provider.needsAccountId && !credential?.accountId) return `missing Account ID (run \`lemurix login ${provider.id}\`)`;
  return null;
}

function credentialId(credential) {
  return credential?.credentialId || credential?.keyId || (credential?.envVar ? `env:${credential.envVar}` : 'default');
}

/** A model spec stays stable; only multi-key providers get a key-specific cooldown key. */
export function credentialCooldownKey(spec, credential) {
  const id = credentialId(credential);
  return (credential?.keyCount || 1) > 1 && id !== 'default' ? `${spec}::${id}` : spec;
}

/**
 * Resolve the ordered list of provider/model candidates for a request.
 *
 * - Explicit models come first (never skipped by cooldowns).
 * - Every usable key for a provider/model is a candidate. This lets a rate
 *   limit or rejected key rotate to another key before changing providers.
 * - The auto chain prefers concrete free models; for OpenRouter it tries
 *   several concrete free models before `openrouter/free`.
 * - `avoid` is an optional { spec: untilTimestamp } map (session cooldowns).
 *   Key-specific entries use `provider/model::credential-id`.
 *
 * Returns { candidates, notes, explicit } where candidates are
 * { provider, model, modelMeta, credential, spec, providerName, rotationKey }.
 * `spec` intentionally remains provider/model for saved sessions and health UI.
 */
export async function resolveCandidates(config, { spec, allowFallback = config.fallback !== false, catalog = null, refresh = false, signal, avoid = null } = {}) {
  const cat = catalog || (await getCatalog(config, { refresh, signal }));
  const requested = spec || config.model || 'auto';
  const parsed = parseModelSpec(requested);
  const now = Date.now();
  const pools = new Map();

  const poolFor = (provider) => {
    if (!pools.has(provider.id)) pools.set(provider.id, getCredentials(provider));
    return pools.get(provider.id);
  };
  const usableFor = (provider) => poolFor(provider).filter((credential) => credentialUsable(provider, credential));

  const isAvoided = (specKey, useAvoid, credential = null) => {
    // Auth/rate-limit cooldowns belong to the credential and remain effective
    // even when this is an explicit model request.
    if (credential && typeof credential.cooldownUntil === 'number' && credential.cooldownUntil > now) return true;
    if (!useAvoid || !avoid) return false;
    const keys = [];
    if (credential) {
      const rotationKey = credentialCooldownKey(specKey, credential);
      if (rotationKey !== specKey) keys.push(rotationKey);
    }
    keys.push(specKey);
    for (const key of keys) {
      const value = typeof avoid.get === 'function' ? avoid.get(key) : avoid[key];
      if (typeof value === 'number' && value > now) return true;
    }
    return false;
  };

  function build(useAvoid, checkCredentialAvoid = true) {
    const candidates = [];
    const notes = [];
    const seen = new Set();

    function add(provider, modelId, meta = null, { credentials = null, respectAvoid = useAvoid, respectCredentialAvoid = checkCredentialAvoid } = {}) {
      const pool = credentials || usableFor(provider);
      const spec = `${provider.id}/${modelId}`;
      const res = cat.byProvider[provider.id];
      const modelMeta = meta || res?.models.find((m) => m.id === modelId) || null;
      let added = false;
      for (const credential of pool) {
        if (!credentialUsable(provider, credential)) continue;
        if ((respectAvoid || respectCredentialAvoid) && isAvoided(spec, respectAvoid, credential)) continue;
        const id = credentialId(credential);
        const dedupeKey = `${spec}::${id}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        candidates.push({
          provider,
          model: modelId,
          modelMeta,
          credential,
          spec,
          rotationKey: credentialCooldownKey(spec, credential),
          providerName: provider.name || provider.id,
        });
        added = true;
      }
      return added;
    }

    function noteUnconfigured(provider) {
      const reason = missingReason(provider, getCredential(provider)) || `no usable API key (run \`lemurix login ${provider.id}\`)`;
      notes.push({ type: 'unconfigured', providerId: provider.id, reason });
    }

    // 1) Explicit model request (always tried, even if it recently failed).
    if (parsed.model !== 'auto') {
      if (parsed.provider) {
        const provider = cat.providers.find((p) => p.id === parsed.provider);
        if (!provider) {
          notes.push({ type: 'unknown_provider', providerId: parsed.provider });
        } else {
          const pool = usableFor(provider);
          if (!pool.length) {
            noteUnconfigured(provider);
          } else {
            const res = cat.byProvider[provider.id];
            const meta = res?.models.find((m) => m.id === parsed.model) || null;
            if (meta && !modelSupportsTools(provider, meta)) {
              notes.push({ type: 'tools_unsupported', spec: `${provider.id}/${parsed.model}` });
            } else {
              // Explicit requests always get every key, even when cooling down.
              add(provider, parsed.model, meta, { credentials: pool, respectAvoid: false });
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
          const pool = usableFor(provider);
          if (!pool.length) {
            noteUnconfigured(provider);
            continue;
          }
          add(provider, parsed.model, meta, { credentials: pool, respectAvoid: false });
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
        const pool = usableFor(provider);
        if (!pool.length) continue;
        const models = (res.models || []).filter((m) => modelSupportsTools(provider, m));
        if (!models.length) continue;
        const hasFreshCredential = (model) => pool.some((credential) => !isAvoided(`${provider.id}/${model.id}`, useAvoid, credential));

        if (provider.dynamic === 'openrouter-free' || provider.dynamic === 'kilo-free') {
          // Free gateways: concrete free models first, then the generic free
          // router as the provider's safety net. Select models with at least
          // one fresh key rather than letting one busy key hide other models.
          const concrete = models.filter((m) => m.free === true && !/router$|\/free$/.test(m.id));
          const ranked = [...concrete.filter((m) => m.recommended), ...concrete.filter((m) => !m.recommended)];
          const fresh = ranked.filter(hasFreshCredential);
          const picks = fresh.slice(0, OPENROUTER_AUTO_CONCRETE);
          for (const m of picks) add(provider, m.id, m, { credentials: pool });
          const router = models.find((m) => m.id === `${provider.id}/free`);
          if (router && hasFreshCredential(router)) add(provider, router.id, router, { credentials: pool });
          continue;
        }

        // Other providers: one model per provider (recommended first), with
        // all fresh keys for that model as rotation candidates.
        if (candidates.some((c) => c.provider.id === provider.id)) continue;
        let pick = provider.local ? models.find((m) => m.recommended) || pickBestLocalModel(models) || models[0] : models.find((m) => m.recommended) || models[0];
        if (pick && !hasFreshCredential(pick)) {
          const alt = models.find(hasFreshCredential);
          if (alt) pick = alt;
          else continue;
        }
        if (pick) {
          add(provider, pick.id, pick, { credentials: pool });
          // Auto mode gets one same-provider alternative before the next
          // provider. Explicit-model fallback keeps its established ordering.
          if (parsed.model === 'auto') {
            const alternative = models.find((model) => model.id !== pick.id && hasFreshCredential(model));
            if (alternative) add(provider, alternative.id, alternative, { credentials: pool });
          }
        }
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

/** Display a key label without ever including the secret itself. */
export function candidateCredentialLabel(c) {
  const count = c?.credential?.keyCount || 1;
  if (count <= 1) return '';
  return c?.credential?.label || `key ${c?.credential?.keyIndex || 1}`;
}
