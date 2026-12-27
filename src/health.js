// Cross-session model health cache: remembers which models recently worked or
// failed so `auto`, the model picker and `lemurix doctor --deep` can make smarter
// choices. Stored under the cache directory; failure to read/write is ignored.
import fs from 'node:fs';
import path from 'node:path';
import { cacheDir, ensureDir } from './paths.js';
import { truncate } from './util/misc.js';

const HEALTH_VERSION = 3;
const MAX_TRACKED = 400;
// Local providers: a 404 means "model not pulled / server still starting",
// never "this model is broken for a day", so they get no model_not_found
// cooldown (see recordModelFailure).
const LOCAL_PROVIDER_IDS = new Set([
  'ollama', 'lmstudio', 'llamacpp', 'localai', 'vllm', 'sglang', 'aphrodite',
  'koboldcpp', 'textgen', 'gpt4all', 'jan', 'xinference', 'lmdeploy', 'litellm',
]);

// Only model-specific failures get a cooldown. Provider-wide problems (auth,
// billing, outages) are not recorded as model health because switching models
// on that provider would not help.
export const HEALTH_COOLDOWNS = {
  rate_limited: 5 * 60_000,
  tier_not_allowed: 24 * 60 * 60_000,
  model_not_found: 24 * 60 * 60_000,
  tools_unsupported: 24 * 60 * 60_000,
};

export function healthFile() {
  return path.join(cacheDir(), 'health.json');
}

function emptyHealth() {
  return { version: HEALTH_VERSION, models: {} };
}

function loadHealth() {
  try {
    const parsed = JSON.parse(fs.readFileSync(healthFile(), 'utf8'));
    if (parsed && parsed.version === HEALTH_VERSION && parsed.models && typeof parsed.models === 'object' && !Array.isArray(parsed.models)) {
      return parsed;
    }
    // v1 classified generic 400 tool errors as `tools_unsupported`, poisoning
    // valid tool-capable models (including Gemini 2.5 Flash) for 24h. Drop only
    // those stale entries when upgrading; keep all other health history.
    if (parsed && parsed.version === 1 && parsed.models && typeof parsed.models === 'object') {
      const migrated = emptyHealth();
      for (const [spec, entry] of Object.entries(parsed.models)) {
        if (entry?.lastErrorCode === 'tools_unsupported') continue;
        migrated.models[spec] = entry;
      }
      saveHealth(migrated);
      return migrated;
    }
    // v2 gave local models (Ollama etc.) a 24h cooldown on model_not_found.
    // A local 404 usually means "not pulled yet" or a startup race, so it
    // poisoned working setups for a day. Clear those cooldowns on upgrade;
    // the failure history itself stays for display.
    if (parsed && parsed.version === 2 && parsed.models && typeof parsed.models === 'object') {
      const migrated = { version: HEALTH_VERSION, models: {} };
      for (const [spec, entry] of Object.entries(parsed.models)) {
        const providerId = String(spec).split('/')[0];
        if (entry?.lastErrorCode === 'model_not_found' && LOCAL_PROVIDER_IDS.has(providerId)) {
          migrated.models[spec] = { ...entry, cooldownUntil: 0 };
        } else {
          migrated.models[spec] = entry;
        }
      }
      saveHealth(migrated);
      return migrated;
    }
  } catch {
    /* no cache or corrupt cache */
  }
  return emptyHealth();
}

function saveHealth(health) {
  try {
    ensureDir(cacheDir(), 0o700);
    const models = Object.entries(health.models);
    if (models.length > MAX_TRACKED) {
      // Drop the oldest entries by most recent activity.
      models.sort((a, b) => Math.max(b[1].lastOkAt || 0, b[1].lastFailAt || 0) - Math.max(a[1].lastOkAt || 0, a[1].lastFailAt || 0));
      health.models = Object.fromEntries(models.slice(0, MAX_TRACKED));
    }
    const file = healthFile();
    const tmp = path.join(cacheDir(), `.health.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(health), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* best effort */
  }
}

/** Record a successful response for a model spec ("provider/model"). */
export function recordModelSuccess(spec, { latencyMs = null, now = Date.now(), credentialId = null } = {}) {
  if (!spec) return;
  const health = loadHealth();
  const prev = health.models[spec] || {};
  const next = {
    ...prev,
    ok: true,
    lastOkAt: now,
    lastLatencyMs: Number.isFinite(latencyMs) ? Math.round(latencyMs) : prev.lastLatencyMs || null,
    okCount: (prev.okCount || 0) + 1,
  };
  if (credentialId && prev.credentialCooldowns && typeof prev.credentialCooldowns === 'object') {
    next.credentialCooldowns = { ...prev.credentialCooldowns };
    delete next.credentialCooldowns[credentialId];
    if (!Object.keys(next.credentialCooldowns).length) delete next.credentialCooldowns;
  }
  // A key-specific rate limit must not be cleared for every other key. Other
  // model-level errors are cleared by any successful response.
  if (credentialId && prev.lastErrorCode === 'rate_limited' && prev.cooldownUntil > now) {
    next.cooldownUntil = prev.cooldownUntil;
    next.lastErrorCode = prev.lastErrorCode;
    next.lastError = prev.lastError;
  } else {
    next.cooldownUntil = 0;
    next.lastErrorCode = null;
    next.lastError = null;
  }
  health.models[spec] = next;
  saveHealth(health);
}

/**
 * Record a model-specific failure. Returns the cooldown in ms (or 0 when the
 * error does not warrant cooling down the model).
 */
export function recordModelFailure(spec, err, { now = Date.now(), credentialId = null, local = false } = {}) {
  if (!spec || !err) return 0;
  const code = err.code || 'error';
  const base = HEALTH_COOLDOWNS[code];
  if (!base) return 0;
  // Local 404s are transient (pull the model / server was starting): record
  // the failure for display but never sideline the model for 24h.
  const providerId = String(spec).split('/')[0];
  if (code === 'model_not_found' && (local || LOCAL_PROVIDER_IDS.has(providerId))) return 0;
  const text = `${err.detail || ''} ${err.message || ''}`;
  const upstream = /rate[- ]?limited upstream|temporarily rate-limit/i.test(text);
  // OpenRouter upstream model 429s are per-model and often clear quickly.
  const cooldownMs = code === 'rate_limited' && upstream ? Math.min(base, 3 * 60_000) : base;
  const health = loadHealth();
  const prev = health.models[spec] || {};
  const next = {
    ...prev,
    ok: false,
    lastFailAt: now,
    lastErrorCode: code,
    lastError: truncate(err.message || String(code), 220),
    failCount: (prev.failCount || 0) + 1,
  };
  if (credentialId && code === 'rate_limited') {
    // Rate limits are often key/account specific. Keep a separate cooldown so
    // another key for the same model can immediately take over.
    next.credentialCooldowns = { ...(prev.credentialCooldowns || {}) };
    next.credentialCooldowns[credentialId] = Math.max(next.credentialCooldowns[credentialId] || 0, now + cooldownMs);
    next.cooldownUntil = prev.cooldownUntil || 0;
  } else {
    next.cooldownUntil = Math.max(prev.cooldownUntil || 0, now + cooldownMs);
  }
  health.models[spec] = next;
  saveHealth(health);
  return cooldownMs;
}

/** Status for one spec: { status: 'unknown'|'ok'|'limited'|'failed'|'degraded', ... }. */
export function statusFromEntry(entry, now = Date.now(), credentialId = null) {
  if (!entry) return { status: 'unknown' };
  const specificUntil = credentialId ? entry.credentialCooldowns?.[credentialId] : null;
  if (typeof specificUntil === 'number' && specificUntil > now) {
    return {
      status: entry.lastErrorCode === 'rate_limited' ? 'limited' : 'failed',
      cooldownUntil: specificUntil,
      lastErrorCode: entry.lastErrorCode || null,
      lastError: entry.lastError || null,
      lastOkAt: entry.lastOkAt || null,
    };
  }
  if (typeof entry.cooldownUntil === 'number' && entry.cooldownUntil > now) {
    return {
      status: entry.lastErrorCode === 'rate_limited' ? 'limited' : 'failed',
      cooldownUntil: entry.cooldownUntil,
      lastErrorCode: entry.lastErrorCode || null,
      lastError: entry.lastError || null,
      lastOkAt: entry.lastOkAt || null,
    };
  }
  if (entry.ok === true) {
    return {
      status: 'ok',
      lastOkAt: entry.lastOkAt || null,
      lastLatencyMs: entry.lastLatencyMs || null,
      lastErrorCode: entry.lastErrorCode || null,
      lastError: entry.lastError || null,
    };
  }
  if (entry.ok === false) {
    return {
      status: 'degraded',
      lastFailAt: entry.lastFailAt || null,
      lastOkAt: entry.lastOkAt || null,
      lastErrorCode: entry.lastErrorCode || null,
      lastError: entry.lastError || null,
    };
  }
  return { status: 'unknown' };
}

export function modelHealth(spec, { now = Date.now(), credentialId = null } = {}) {
  if (!spec) return { status: 'unknown' };
  return statusFromEntry(loadHealth().models[spec], now, credentialId);
}

/** Load once and compute statuses + active cooldowns for many models. */
export function healthSnapshot({ now = Date.now() } = {}) {
  const health = loadHealth();
  const statuses = {};
  const cooldowns = {};
  for (const [spec, entry] of Object.entries(health.models)) {
    statuses[spec] = statusFromEntry(entry, now);
    if (typeof entry.cooldownUntil === 'number' && entry.cooldownUntil > now) cooldowns[spec] = entry.cooldownUntil;
    if (entry.credentialCooldowns && typeof entry.credentialCooldowns === 'object') {
      for (const [credentialId, until] of Object.entries(entry.credentialCooldowns)) {
        if (typeof until !== 'number' || until <= now) continue;
        const key = `${spec}::${credentialId}`;
        cooldowns[key] = until;
        statuses[key] = statusFromEntry(entry, now, credentialId);
      }
    }
  }
  return { models: health.models, statuses, cooldowns };
}

/** Active cooldowns across all sessions (for the router's avoid map). */
export function healthCooldowns({ now = Date.now() } = {}) {
  return healthSnapshot({ now }).cooldowns;
}

/** Clear active cooldowns for every model of one provider (keeps stats). */
export function clearProviderCooldowns(providerId, { now = Date.now() } = {}) {
  if (!providerId) return 0;
  const health = loadHealth();
  let cleared = 0;
  for (const [spec, entry] of Object.entries(health.models)) {
    if (String(spec).split('/')[0] !== providerId) continue;
    const hadCooldown = (typeof entry.cooldownUntil === 'number' && entry.cooldownUntil > now)
      || Object.values(entry.credentialCooldowns || {}).some((u) => typeof u === 'number' && u > now);
    if (!hadCooldown) continue;
    const next = { ...entry, cooldownUntil: 0 };
    delete next.credentialCooldowns;
    // The failure stays visible as degraded history; only the sideline ends.
    health.models[spec] = next;
    cleared++;
  }
  if (cleared) saveHealth(health);
  return cleared;
}

/** Clear health info (all models, or one spec). */
export function clearModelHealth(spec = null) {
  if (!spec) {
    saveHealth(emptyHealth());
    return;
  }
  const health = loadHealth();
  delete health.models[spec];
  saveHealth(health);
}
