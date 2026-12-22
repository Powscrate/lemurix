import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_DIR = 'lemurix';
export const LEGACY_APP_DIR = 'fusecode';

export function homeDir() {
  return process.env.HOME || os.homedir();
}

function xdg(envKey, fallback) {
  const v = process.env[envKey];
  return v && path.isAbsolute(v) ? v : fallback;
}

function baseDir(kind) {
  if (kind === 'config') return xdg('XDG_CONFIG_HOME', path.join(homeDir(), '.config'));
  if (kind === 'data') return xdg('XDG_DATA_HOME', path.join(homeDir(), '.local', 'share'));
  return xdg('XDG_CACHE_HOME', path.join(homeDir(), '.cache'));
}

// LEMURIX_*_DIR is the new name; FUSE_*_DIR is still honoured for scripts and
// older installs so automation does not break on the rename.
const ENV_KEYS = { config: 'LEMURIX_CONFIG_DIR', data: 'LEMURIX_DATA_DIR', cache: 'LEMURIX_CACHE_DIR' };
const LEGACY_ENV_KEYS = { config: 'FUSE_CONFIG_DIR', data: 'FUSE_DATA_DIR', cache: 'FUSE_CACHE_DIR' };

function dirFor(kind) {
  const override = process.env[ENV_KEYS[kind]] || process.env[LEGACY_ENV_KEYS[kind]];
  if (override) return override;
  return path.join(baseDir(kind), APP_DIR);
}

/** Root for config.json + auth.json. */
export function configDir() {
  return dirFor('config');
}

/** Root for sessions and other durable state. */
export function dataDir() {
  return dirFor('data');
}

/** Root for model-list caches. */
export function cacheDir() {
  return dirFor('cache');
}

export function configFile() {
  return path.join(configDir(), 'config.json');
}

export function authFile() {
  return path.join(configDir(), 'auth.json');
}

export function modelsCacheFile() {
  return path.join(cacheDir(), 'models.json');
}

export function sessionsDir() {
  return path.join(dataDir(), 'sessions');
}

/** Copy missing files from a legacy directory tree without overwriting anything. */
function copyMissingTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyMissingTree(from, to);
    } else if (entry.isSymbolicLink()) {
      if (!fs.existsSync(to)) {
        try {
          fs.symlinkSync(fs.readlinkSync(from), to);
        } catch {
          /* best effort */
        }
      }
    } else if (entry.isFile() && !fs.existsSync(to)) {
      fs.copyFileSync(from, to);
      try {
        fs.chmodSync(to, fs.statSync(from).mode & 0o777);
      } catch {
        /* best effort */
      }
    }
  }
}

/**
 * One-time migration from the old FuseCode folders (~/.config/fusecode,
 * ~/.local/share/fusecode, ~/.cache/fusecode) to the Lemurix folders. Only
 * runs when the new folder is absent or empty, so it never overwrites newer
 * data or resurrects deleted files; the legacy folders are left untouched as
 * a backup. Explicit LEMURIX_*_DIR / FUSE_*_DIR env overrides disable it.
 */
export function migrateLegacyDirs({ baseDirs = null } = {}) {
  const migrated = [];
  for (const kind of ['config', 'data', 'cache']) {
    if (process.env[ENV_KEYS[kind]] || process.env[LEGACY_ENV_KEYS[kind]]) continue;
    const base = baseDirs?.[kind] || baseDir(kind);
    const legacy = path.join(base, LEGACY_APP_DIR);
    const current = path.join(base, APP_DIR);
    try {
      if (legacy === current) continue;
      if (!fs.existsSync(legacy) || !fs.statSync(legacy).isDirectory()) continue;
      if (fs.existsSync(current)) {
        const entries = fs.readdirSync(current);
        if (entries.length > 0) continue;
      }
      copyMissingTree(legacy, current);
      fs.chmodSync(current, 0o700);
      migrated.push(kind);
    } catch {
      /* best effort: never block startup on migration */
    }
  }
  return migrated;
}

export function expandHome(p) {
  if (typeof p !== 'string') return p;
  if (p === '~') return homeDir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(homeDir(), p.slice(2));
  return p;
}

export function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode });
  return dir;
}

/** Shorten an absolute path for display, using ~ for the home directory. */
export function displayPath(abs, { home = homeDir() } = {}) {
  if (!abs) return '';
  const p = path.resolve(abs);
  if (p === home) return '~';
  if (p.startsWith(home + path.sep)) return '~' + p.slice(home.length);
  return p;
}

/** Relative path from cwd when inside cwd, otherwise displayPath(). */
export function shortPath(abs, cwd) {
  const rel = path.relative(cwd, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  if (!rel) return '.';
  return displayPath(abs, { cwd });
}
