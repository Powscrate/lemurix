import fs from 'node:fs';
import path from 'node:path';
import { authFile, configDir, ensureDir } from './paths.js';
import { generateId, isoNow, maskKey } from './util/misc.js';

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

export const AUTH_VERSION = 2;

const KEY_COOLDOWNS = {
  auth_error: 15 * 60_000,
  rate_limited: 5 * 60_000,
};

function emptyAuth() {
  return { version: AUTH_VERSION, providers: {} };
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function cleanInput(credential = {}) {
  return {
    key: typeof credential.key === 'string' ? credential.key.trim() : '',
    accountId: typeof credential.accountId === 'string' ? credential.accountId.trim() : '',
  };
}

function makeEntry(credential, { id = null, label = '', addedAt = null } = {}) {
  const input = cleanInput(credential);
  const now = isoNow();
  return {
    id: id || generateId('key'),
    key: input.key,
    ...(input.accountId ? { accountId: input.accountId } : {}),
    label: label || 'Key',
    addedAt: addedAt || now,
    updatedAt: now,
  };
}

function normalizeEntry(entry, index) {
  if (typeof entry === 'string') entry = { key: entry };
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const input = cleanInput(entry);
  if (!input.key && !input.accountId) return null;
  const addedAt = typeof entry.addedAt === 'string' ? entry.addedAt : typeof entry.updatedAt === 'string' ? entry.updatedAt : isoNow();
  const out = {
    id: typeof entry.id === 'string' && entry.id ? entry.id : `key_legacy_${index + 1}`,
    key: input.key,
    ...(input.accountId ? { accountId: input.accountId } : {}),
    label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : `Key ${index + 1}`,
    addedAt,
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : addedAt,
  };
  if (Number.isFinite(entry.lastUsedAt)) out.lastUsedAt = entry.lastUsedAt;
  if (typeof entry.lastUsedAt === 'string') out.lastUsedAt = entry.lastUsedAt;
  if (Number.isFinite(entry.cooldownUntil)) out.cooldownUntil = entry.cooldownUntil;
  if (Number.isFinite(entry.lastErrorAt)) out.lastErrorAt = entry.lastErrorAt;
  if (typeof entry.lastErrorCode === 'string') out.lastErrorCode = entry.lastErrorCode;
  return out;
}

/** Migrate the old single-key record without losing any additional keys. */
function normalizeProviderRecord(record) {
  const source = object(record);
  const keys = (Array.isArray(source.keys) ? source.keys : []).map(normalizeEntry).filter(Boolean);
  const legacy = cleanInput(source);
  if (legacy.key || legacy.accountId) {
    const match = keys.find((entry) => entry.key === legacy.key && (entry.accountId || '') === (legacy.accountId || ''));
    if (!match) {
      keys.unshift(
        makeEntry(legacy, {
          id: 'key_legacy',
          label: 'Default key',
          addedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null,
        }),
      );
    } else if (legacy.accountId && !match.accountId) {
      match.accountId = legacy.accountId;
    }
  }
  const activeKeyId = keys.some((entry) => entry.id === source.activeKeyId) ? source.activeKeyId : keys[0]?.id || null;
  const active = keys.find((entry) => entry.id === activeKeyId) || null;
  return {
    ...source,
    type: source.type || 'api_key',
    keys,
    activeKeyId,
    key: active?.key || '',
    ...(active?.accountId ? { accountId: active.accountId } : { accountId: '' }),
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : isoNow(),
  };
}

function normalizeAuth(raw) {
  const source = object(raw);
  const providers = {};
  for (const [id, record] of Object.entries(object(source.providers))) providers[id] = normalizeProviderRecord(record);
  return { ...source, version: AUTH_VERSION, providers };
}

export function loadAuth() {
  const file = authFile();
  if (!fs.existsSync(file)) return emptyAuth();
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8') || '{}');
  } catch (err) {
    throw new AuthError(`Could not read credentials from ${file}: ${err.message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyAuth();
  return normalizeAuth(raw);
}

export function saveAuth(auth) {
  const normalized = normalizeAuth(auth);
  ensureDir(configDir(), 0o700);
  const file = authFile();
  const tmp = path.join(configDir(), `.auth.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
  return file;
}

function mirrorActive(record) {
  const active = record.keys.find((entry) => entry.id === record.activeKeyId) || record.keys[0] || null;
  record.activeKeyId = active?.id || null;
  record.key = active?.key || '';
  record.accountId = active?.accountId || '';
  record.updatedAt = isoNow();
  return active;
}

function envAccountId(provider) {
  return provider?.accountIdEnv ? process.env[provider.accountIdEnv]?.trim() || '' : '';
}

function credentialFromEntry(provider, entry, { source = 'stored', envVar = null, index = 0, total = 1 } = {}) {
  const credentialId = entry.id || (envVar ? `env:${envVar}` : 'default');
  return {
    key: entry.key || '',
    accountId: entry.accountId || envAccountId(provider) || '',
    source,
    envVar,
    credentialId,
    keyId: credentialId,
    keyIndex: index + 1,
    keyCount: total,
    label: entry.label || (envVar ? envVar : `Key ${index + 1}`),
    addedAt: entry.addedAt || null,
    lastUsedAt: entry.lastUsedAt || null,
    cooldownUntil: Number.isFinite(entry.cooldownUntil) ? entry.cooldownUntil : 0,
  };
}

function emptyCredential(provider) {
  return {
    key: '',
    accountId: envAccountId(provider),
    source: 'none',
    envVar: null,
    credentialId: 'default',
    keyId: 'default',
    keyIndex: 1,
    keyCount: 1,
    label: 'No key',
    addedAt: null,
    lastUsedAt: null,
    cooldownUntil: 0,
  };
}

export function credentialUsable(provider, credential) {
  if (!credential) return false;
  if (provider.requiresKey && !credential.key) return false;
  if (provider.needsAccountId && !credential.accountId) return false;
  return true;
}

function environmentCredentials(provider) {
  const out = [];
  for (const envVar of provider.envKeys || []) {
    const value = process.env[envVar];
    if (!value || !value.trim()) continue;
    out.push(
      credentialFromEntry(
        provider,
        { id: `env:${envVar}`, key: value.trim(), label: envVar },
        { source: `env:${envVar}`, envVar },
      ),
    );
  }
  return out;
}

/**
 * Return every usable stored/environment credential for a provider. Stored
 * keys come first, followed by environment keys; duplicate keys are collapsed.
 * The active stored key and non-cooling keys are ordered first. The returned
 * objects contain credentials for internal routing, so never serialize them.
 */
export function getCredentials(provider) {
  let auth;
  try {
    auth = loadAuth();
  } catch {
    auth = emptyAuth();
  }
  const record = auth.providers[provider.id];
  const stored = record
    ? record.keys.map((entry, index) =>
        credentialFromEntry(provider, entry, { source: 'stored', index, total: record.keys.length }),
      )
    : [];
  const env = environmentCredentials(provider);
  const pool = [];
  const seen = new Set();
  for (const credential of [...stored, ...env]) {
    if (!credentialUsable(provider, credential)) continue;
    const identity = `${credential.key}\u0000${credential.accountId || ''}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    pool.push(credential);
  }
  if (!pool.length && !provider.requiresKey && !provider.needsAccountId) pool.push(emptyCredential(provider));

  const now = Date.now();
  const activeId = record?.activeKeyId;
  pool.sort((a, b) => {
    const aCooling = a.cooldownUntil > now;
    const bCooling = b.cooldownUntil > now;
    if (aCooling !== bCooling) return aCooling ? 1 : -1;
    const aActive = a.source === 'stored' && a.credentialId === activeId;
    const bActive = b.source === 'stored' && b.credentialId === activeId;
    if (aActive !== bActive) return aActive ? -1 : 1;
    return a.keyIndex - b.keyIndex || a.credentialId.localeCompare(b.credentialId);
  });
  return pool.map((credential, index) => ({ ...credential, keyIndex: index + 1, keyCount: pool.length }));
}

/**
 * Resolve the preferred credential. This remains the single-credential API for
 * existing callers; new routing code should use getCredentials() for rotation.
 */
export function getCredential(provider) {
  return getCredentials(provider)[0] || emptyCredential(provider);
}

export function providerConfigured(provider) {
  if (!provider.requiresKey && !provider.needsAccountId) return true;
  return getCredentials(provider).some((credential) => credentialUsable(provider, credential));
}

/** Replace a provider's credentials (legacy API). Use addStoredCredential to grow a pool. */
export function setStoredCredential(providerId, credential) {
  const input = cleanInput(credential);
  if (!input.key && !input.accountId) throw new AuthError('A key or account ID is required.');
  const auth = loadAuth();
  const entry = makeEntry(input, { id: credential.id || credential.keyId || 'key_legacy', label: credential.label || 'Default key' });
  auth.providers[providerId] = {
    type: 'api_key',
    keys: [entry],
    activeKeyId: entry.id,
    key: entry.key,
    accountId: entry.accountId || '',
    updatedAt: isoNow(),
  };
  saveAuth(auth);
  return auth.providers[providerId];
}

/** Add a key, update an existing identical key, and make it active. */
export function addStoredCredential(providerId, credential) {
  const input = cleanInput(credential);
  if (!input.key && !input.accountId) throw new AuthError('A key or account ID is required.');
  const auth = loadAuth();
  const record = normalizeProviderRecord(auth.providers[providerId] || {});
  const label = typeof credential.label === 'string' && credential.label.trim() ? credential.label.trim() : `Key ${record.keys.length + 1}`;
  let entry = record.keys.find((item) => item.id === (credential.id || credential.keyId));
  if (!entry) entry = record.keys.find((item) => item.key === input.key && (item.accountId || '') === (input.accountId || ''));
  const added = !entry;
  if (entry) {
    entry.key = input.key;
    if (input.accountId) entry.accountId = input.accountId;
    else delete entry.accountId;
    entry.label = label;
    entry.updatedAt = isoNow();
    delete entry.cooldownUntil;
    delete entry.lastErrorAt;
    delete entry.lastErrorCode;
  } else {
    entry = makeEntry(input, { label });
    record.keys.push(entry);
  }
  record.activeKeyId = entry.id;
  mirrorActive(record);
  auth.providers[providerId] = record;
  saveAuth(auth);
  return { ...entry, added, duplicate: !added, active: true };
}

/**
 * Remove all keys for a provider, or one key when selector is an id, label or
 * the literal key. Returns whether anything was removed.
 */
export function removeStoredCredential(providerId, selector = null) {
  const auth = loadAuth();
  const record = auth.providers[providerId];
  if (!record) return false;
  if (selector === null || selector === undefined || selector === false) {
    delete auth.providers[providerId];
    saveAuth(auth);
    return true;
  }
  const wanted = typeof selector === 'object' ? selector.id || selector.keyId || selector.key || selector.label : selector;
  const index = record.keys.findIndex(
    (entry) => entry.id === wanted || entry.label === wanted || entry.key === wanted || String(entry.id) === String(wanted),
  );
  if (index < 0) return false;
  const [removed] = record.keys.splice(index, 1);
  if (!record.keys.length) delete auth.providers[providerId];
  else {
    if (record.activeKeyId === removed.id) record.activeKeyId = record.keys[0].id;
    mirrorActive(record);
    auth.providers[providerId] = record;
  }
  saveAuth(auth);
  return true;
}

/** Make an existing stored key active without changing its secret. */
export function setActiveCredential(providerId, selector) {
  const auth = loadAuth();
  const record = auth.providers[providerId];
  if (!record) throw new AuthError(`No stored keys for ${providerId}.`);
  const entry = record.keys.find((item) => item.id === selector || item.label === selector || item.key === selector);
  if (!entry) throw new AuthError(`No stored key matching that ID or label for ${providerId}. Use \`lemurix keys ${providerId}\` to list key IDs.`);
  record.activeKeyId = entry.id;
  mirrorActive(record);
  auth.providers[providerId] = record;
  saveAuth(auth);
  return entry;
}

/** Safe, display-oriented key metadata. Raw keys are never returned. */
export function listStoredCredentials(providerOrId) {
  const providerId = typeof providerOrId === 'string' ? providerOrId : providerOrId?.id;
  if (!providerId) return [];
  const auth = loadAuth();
  const record = auth.providers[providerId];
  if (!record) return [];
  return record.keys.map((entry) => ({
    id: entry.id,
    label: entry.label,
    maskedKey: maskKey(entry.key),
    accountId: entry.accountId || '',
    active: record.activeKeyId === entry.id,
    addedAt: entry.addedAt || null,
    lastUsedAt: entry.lastUsedAt || null,
    cooldownUntil: Number.isFinite(entry.cooldownUntil) ? entry.cooldownUntil : 0,
    lastErrorCode: entry.lastErrorCode || null,
  }));
}

/** Record a successful request and rotate the active key to this one. */
export function recordCredentialSuccess(provider, credential) {
  if (!credential || credential.source !== 'stored' || !credential.credentialId) return null;
  const auth = loadAuth();
  const record = auth.providers[provider.id];
  const entry = record?.keys.find((item) => item.id === credential.credentialId);
  if (!entry) return null;
  entry.lastUsedAt = isoNow();
  entry.updatedAt = isoNow();
  delete entry.cooldownUntil;
  delete entry.lastErrorAt;
  delete entry.lastErrorCode;
  record.activeKeyId = entry.id;
  mirrorActive(record);
  auth.providers[provider.id] = record;
  saveAuth(auth);
  return entry;
}

/** Quarantine a failing key briefly and select another key for the next turn. */
export function recordCredentialFailure(provider, credential, error) {
  if (!credential || credential.source !== 'stored' || !credential.credentialId) return null;
  const code = error?.code;
  const base = KEY_COOLDOWNS[code];
  if (!base) return null;
  const auth = loadAuth();
  const record = auth.providers[provider.id];
  const entry = record?.keys.find((item) => item.id === credential.credentialId);
  if (!entry) return null;
  const retryMs = Number(error?.retryAfter);
  const cooldownMs = code === 'rate_limited' && Number.isFinite(retryMs) && retryMs > 0 ? Math.min(base, Math.max(30_000, retryMs * 1000)) : base;
  const now = Date.now();
  entry.cooldownUntil = now + cooldownMs;
  entry.lastErrorAt = now;
  entry.lastErrorCode = code;
  entry.updatedAt = isoNow();
  if (record.activeKeyId === entry.id) {
    const next = record.keys.find((item) => item.id !== entry.id && !(item.cooldownUntil > now));
    if (next) record.activeKeyId = next.id;
  }
  mirrorActive(record);
  auth.providers[provider.id] = record;
  saveAuth(auth);
  return { entry, cooldownUntil: entry.cooldownUntil, nextCredentialId: record.activeKeyId };
}

/** Human-readable auth file permission check for `lemurix doctor`. */
export function authFilePermissions() {
  const file = authFile();
  if (!fs.existsSync(file)) return { exists: false, mode: null, secure: true };
  const mode = fs.statSync(file).mode & 0o777;
  return { exists: true, mode: `0${mode.toString(8)}`, secure: (mode & 0o077) === 0 };
}
