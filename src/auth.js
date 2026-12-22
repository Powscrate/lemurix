import fs from 'node:fs';
import path from 'node:path';
import { authFile, configDir, ensureDir } from './paths.js';
import { isoNow } from './util/misc.js';

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

function emptyAuth() {
  return { version: 1, providers: {} };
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
  if (!raw || typeof raw !== 'object') return emptyAuth();
  if (!raw.providers || typeof raw.providers !== 'object') raw.providers = {};
  return raw;
}

export function saveAuth(auth) {
  ensureDir(configDir(), 0o700);
  const file = authFile();
  const tmp = path.join(configDir(), `.auth.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(auth, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
  return file;
}

export function setStoredCredential(providerId, credential) {
  const auth = loadAuth();
  auth.providers[providerId] = {
    type: 'api_key',
    ...auth.providers[providerId],
    ...credential,
    updatedAt: isoNow(),
  };
  // Drop undefined/empty optional fields so the file stays tidy.
  for (const [k, v] of Object.entries(auth.providers[providerId])) {
    if (v === undefined || v === null || v === '') delete auth.providers[providerId][k];
  }
  saveAuth(auth);
  return auth.providers[providerId];
}

export function removeStoredCredential(providerId) {
  const auth = loadAuth();
  const had = Boolean(auth.providers[providerId]);
  delete auth.providers[providerId];
  saveAuth(auth);
  return had;
}

/**
 * Resolve credentials for a provider. Stored credentials take precedence over
 * environment variables so `lemurix login` is predictable.
 * Returns { key, accountId, source, envVar }.
 */
export function getCredential(provider) {
  let auth;
  try {
    auth = loadAuth();
  } catch {
    auth = emptyAuth();
  }
  const stored = auth.providers[provider.id];
  if (stored && (stored.key || stored.accountId)) {
    return {
      key: stored.key || '',
      accountId: stored.accountId || '',
      source: 'stored',
      envVar: null,
    };
  }
  for (const envVar of provider.envKeys || []) {
    const val = process.env[envVar];
    if (val && val.trim()) {
      return {
        key: val.trim(),
        accountId: process.env[provider.accountIdEnv || '']?.trim() || '',
        source: `env:${envVar}`,
        envVar,
      };
    }
  }
  return { key: '', accountId: '', source: 'none', envVar: null };
}

export function providerConfigured(provider) {
  const cred = getCredential(provider);
  if (!provider.requiresKey) return true;
  if (!cred.key) return false;
  if (provider.needsAccountId && !cred.accountId) return false;
  return true;
}

/** Human-readable auth file permission check for `lemurix doctor`. */
export function authFilePermissions() {
  const file = authFile();
  if (!fs.existsSync(file)) return { exists: false, mode: null, secure: true };
  const mode = fs.statSync(file).mode & 0o777;
  return { exists: true, mode: `0${mode.toString(8)}`, secure: (mode & 0o077) === 0 };
}
