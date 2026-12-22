import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isSensitivePath } from './path-guard.js';

export const DEFAULT_IGNORED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.output',
  '.turbo',
  '.cache',
  '.parcel-cache',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.venv',
  'venv',
  '.gradle',
  '.terraform',
  'target',
  '.dart_tool',
  '.direnv',
  '.lemurix',
  '.fusecode',
]);

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globRuleToRegex(pattern) {
  let p = pattern;
  let dirOnly = false;
  let anchored = false;
  if (p.startsWith('/')) {
    anchored = true;
    p = p.slice(1);
  }
  if (p.endsWith('/')) {
    dirOnly = true;
    p = p.slice(0, -1);
  }
  if (!p) return null;
  // A pattern containing a slash (other than trailing) is anchored to the .gitignore directory.
  if (p.includes('/')) anchored = true;

  let re = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        i++;
        if (p[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '[') {
      const end = p.indexOf(']', i + 1);
      if (end > i + 1) {
        let cls = p.slice(i + 1, end);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        re += `[${cls}]`;
        i = end;
      } else {
        re += '\\[';
      }
    } else if (ch === '{') {
      const end = p.indexOf('}', i + 1);
      if (end > i + 1) {
        const alts = p
          .slice(i + 1, end)
          .split(',')
          .map((a) => escapeRegex(a))
          .join('|');
        re += `(?:${alts})`;
        i = end;
      } else {
        re += '\\{';
      }
    } else {
      re += escapeRegex(ch);
    }
  }
  const prefix = anchored ? '^' : '(?:^|/)';
  const suffix = dirOnly ? '(?:/.*)?$' : '(?:$|/.*$)';
  try {
    return new RegExp(prefix + re + suffix);
  } catch {
    return null;
  }
}

export function parseGitignore(text) {
  const rules = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    let line = rawLine.replace(/\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith('\\#') || line.startsWith('\\!')) {
      line = line.slice(1);
    }
    const regex = globRuleToRegex(line);
    if (regex) rules.push({ negated, regex, raw: rawLine });
  }
  return rules;
}

export class IgnoreMatcher {
  constructor(rules = []) {
    this.rules = rules;
  }

  static fromRoot(root) {
    const rules = [];
    for (const file of ['.gitignore', '.ignore']) {
      try {
        const text = fs.readFileSync(path.join(root, file), 'utf8');
        rules.push(...parseGitignore(text));
      } catch {
        /* no ignore file */
      }
    }
    return new IgnoreMatcher(rules);
  }

  /** relPath uses forward slashes, relative to the matcher root. */
  ignores(relPath, isDir = false) {
    const rel = String(relPath).replace(/\\/g, '/').replace(/^\.\//, '');
    let ignored = false;
    for (const rule of this.rules) {
      // A directory-only rule only applies to directories or for the directory prefix check.
      if (rule.regex.test(rel)) ignored = !rule.negated;
    }
    void isDir;
    return ignored;
  }
}

// Convert a glob like "src/**\/*.{js,ts}" to a RegExp matching workspace-relative paths.
export function globToRegex(pattern) {
  let p = String(pattern || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const anchored = p.startsWith('/');
  if (anchored) p = p.slice(1);
  const matchBasename = !anchored && !p.includes('/');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        i++;
        if (p[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '[') {
      const end = p.indexOf(']', i + 1);
      if (end > i + 1) {
        let cls = p.slice(i + 1, end);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        re += `[${cls}]`;
        i = end;
      } else re += '\\[';
    } else if (ch === '{') {
      const end = p.indexOf('}', i + 1);
      if (end > i + 1) {
        re += '(?:' + p.slice(i + 1, end).split(',').map(escapeRegex).join('|') + ')';
        i = end;
      } else re += '\\{';
    } else {
      re += escapeRegex(ch);
    }
  }
  return { regex: new RegExp((matchBasename ? '(?:^|/)' : '^') + re + '$'), matchBasename };
}

/**
 * Walk files under root, skipping ignored directories, .gitignore entries (from
 * root), symlinks, and optionally credential-like files. Yields
 * { abs, rel, name, isDir }.
 */
export async function* walkFiles(root, { includeDirs = false, includeSensitive = false, ignoreMatcher = null, maxEntries = 100_000, maxDepth = 64 } = {}) {
  const matcher = ignoreMatcher || IgnoreMatcher.fromRoot(root);
  const stack = [{ dir: root, rel: '', depth: 0 }];
  let seen = 0;
  while (stack.length) {
    const { dir, rel, depth } = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(entry.name) || matcher.ignores(relPath, true)) continue;
        if (includeDirs) {
          yield { abs, rel: relPath, name: entry.name, isDir: true };
        }
        if (depth + 1 <= maxDepth) stack.push({ dir: abs, rel: relPath, depth: depth + 1 });
      } else if (entry.isFile()) {
        if (matcher.ignores(relPath, false)) continue;
        if (!includeSensitive && isSensitivePath(relPath)) continue;
        yield { abs, rel: relPath, name: entry.name, isDir: false };
        if (++seen >= maxEntries) return;
      }
    }
  }
}
