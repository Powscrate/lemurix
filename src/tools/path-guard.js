import fs from 'node:fs';
import path from 'node:path';
import { expandHome } from '../paths.js';

/** Resolve symlinks for the existing part of a path (works for not-yet-created files). */
export function canonicalize(inputPath) {
  const abs = path.resolve(inputPath);
  const tail = [];
  let cur = abs;
  for (let i = 0; i < 128; i++) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        const parent = path.dirname(cur);
        if (parent === cur) break;
        tail.push(path.basename(cur));
        cur = parent;
        continue;
      }
      return abs;
    }
  }
  return abs;
}

export function isInside(child, root) {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

export function normalizeRoots(cwd, extraRoots = []) {
  const raw = [cwd, ...(extraRoots || [])].filter(Boolean).map((r) => path.resolve(cwd, expandHome(String(r))));
  const unique = [...new Set(raw.map((r) => canonicalize(r)))];
  return unique.sort((a, b) => b.length - a.length);
}

/**
 * Resolve a tool path against the workspace and allowed roots.
 * Returns { abs, real, inside, root } where `real` is the canonical path used
 * for all containment checks (so symlinks cannot escape the workspace).
 */
export function resolveToolPath(cwd, input, { roots = [] } = {}) {
  const raw = typeof input === 'string' && input.trim() ? input.trim() : '.';
  const abs = path.resolve(cwd, expandHome(raw));
  const real = canonicalize(abs);
  const allRoots = normalizeRoots(cwd, roots);
  let matchedRoot = null;
  for (const root of allRoots) {
    if (isInside(real, root)) {
      matchedRoot = root;
      break;
    }
  }
  return { abs, real, inside: Boolean(matchedRoot), root: matchedRoot, roots: allRoots };
}

const SAFE_ENV_NAMES = /(\.env\.(example|sample|template|defaults?)|\.env\.dist)$/i;
const SENSITIVE_BASENAMES = /^(\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials(\.json)?|secrets?\.(json|ya?ml|txt|env)|auth\.json)$/i;
const SENSITIVE_EXTS = /\.(pem|key|p12|pfx|keystore|jks)$/i;

/** True for files that commonly hold credentials — reads always need approval. */
export function isSensitivePath(p) {
  const norm = String(p || '').replace(/\\/g, '/');
  const base = norm.split('/').pop() || '';
  if (SAFE_ENV_NAMES.test(base)) return false;
  if (/^\.env(\.|$)/i.test(base)) return true;
  if (SENSITIVE_BASENAMES.test(base)) return true;
  if (SENSITIVE_EXTS.test(base)) return true;
  if (/(^|\/)(\.ssh|\.gnupg|\.aws)(\/|$)/.test(norm)) return true;
  if (/(^|\/)\.kube\/config$/.test(norm) || /(^|\/)\.docker\/config\.json$/.test(norm)) return true;
  if (/(^|\/)(service[-_]?account)[^/]*\.json$/i.test(norm)) return true;
  if (/(lemurix|fusecode)\/auth\.json$/.test(norm)) return true;
  return false;
}

/** Path for a tool argument, resolved relative to cwd (no containment check). */
export function toolArgPath(cwd, input) {
  return path.resolve(cwd, expandHome(typeof input === 'string' && input.trim() ? input.trim() : '.'));
}
