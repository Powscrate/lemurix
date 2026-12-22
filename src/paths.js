import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_DIR = 'fusecode';

export function homeDir() {
  return process.env.HOME || os.homedir();
}

function xdg(envKey, fallback) {
  const v = process.env[envKey];
  return v && path.isAbsolute(v) ? v : fallback;
}

/** Root for config.json + auth.json. */
export function configDir() {
  return process.env.FUSE_CONFIG_DIR || path.join(xdg('XDG_CONFIG_HOME', path.join(homeDir(), '.config')), APP_DIR);
}

/** Root for sessions and other durable state. */
export function dataDir() {
  return process.env.FUSE_DATA_DIR || path.join(xdg('XDG_DATA_HOME', path.join(homeDir(), '.local', 'share')), APP_DIR);
}

/** Root for model-list caches. */
export function cacheDir() {
  return process.env.FUSE_CACHE_DIR || path.join(xdg('XDG_CACHE_HOME', path.join(homeDir(), '.cache')), APP_DIR);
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
