// @file mentions: attach workspace files to a prompt by mentioning them
// (e.g. "explain @src/auth.js"). Expansion is deliberately strict — only
// files inside the workspace roots, never credential-like or binary files,
// with per-file and total size caps. Paths that do not exist are left
// untouched (the model can still read them with its tools); paths that
// exist but are refused get an inline "[not attached: …]" note so neither
// the user nor the model is misled.
import fs from 'node:fs';
import path from 'node:path';
import { isSensitivePath, resolveToolPath } from '../tools/path-guard.js';

export const MAX_ATTACHMENT_CHARS = 16_000;
export const MAX_TOTAL_ATTACHMENT_CHARS = 48_000;
const MAX_FILE_BYTES = 256_000;

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', 'target', '.next', '.nuxt',
  '.venv', 'venv', '__pycache__', '.cache', 'coverage', '.turbo', '.parcel-cache',
  '.svelte-kit', '.output', '.pytest_cache', '.mypy_cache', '.tox', '.nox',
]);

/** Find @path tokens in a prompt. Returns [{start, end, token, path}]. */
export function findMentions(text) {
  const src = String(text ?? '');
  const out = [];
  const re = /(^|\s)@([^\s@]+)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const tokenStart = m.index + m[1].length;
    let raw = m[2];
    // Trailing sentence punctuation is not part of the path.
    raw = raw.replace(/[.,;:!?)\]}]+$/, '');
    if (!raw) continue;
    out.push({ start: tokenStart, end: tokenStart + 1 + raw.length, token: `@${raw}`, path: raw });
  }
  return out;
}

/** The @token being typed at the cursor (for composer completion), or null. */
export function activeMention(value, cursor) {
  const src = String(value ?? '');
  const end = Math.max(0, Math.min(src.length, cursor ?? src.length));
  const before = src.slice(0, end);
  const m = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!m) return null;
  return { start: m.index + m[1].length, query: m[2], end };
}

/**
 * List workspace files (relative POSIX paths) for @ completion. Bounded
 * walk: skips dependency/build/hidden directories, caps depth and count,
 * and excludes whitespace-bearing names (mentions are space-delimited).
 */
export function listWorkspaceFiles(root, { limit = 400, maxDepth = 5 } = {}) {
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= limit || depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= limit) return;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        walk(abs, depth + 1);
      } else if (entry.isFile()) {
        if (/\s/.test(entry.name)) continue;
        const rel = path.relative(root, abs).split(path.sep).join('/');
        if (rel && !rel.startsWith('..')) out.push(rel);
      }
    }
  };
  walk(path.resolve(root), 0);
  return out.sort();
}

/** Rank files for a typed @query: prefix > basename > segment > subsequence. */
export function filterMentionFiles(files, query, limit = 50) {
  const q = String(query || '').toLowerCase();
  if (!q) return [...files].slice(0, limit);
  const scored = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const base = lower.split('/').pop();
    let score = -1;
    if (lower.startsWith(q)) score = 100 - file.length / 1000;
    else if (base.startsWith(q)) score = 80 - file.length / 1000;
    else if (lower.includes(q)) score = 60 - file.length / 1000;
    else if (isSubsequence(lower, q)) score = 10;
    if (score >= 0) scored.push({ file, score, depth: file.split('/').length });
  }
  scored.sort((a, b) => b.score - a.score || a.depth - b.depth || a.file.localeCompare(b.file));
  return scored.slice(0, limit).map((s) => s.file);
}

function isSubsequence(hay, needle) {
  let i = 0;
  for (const ch of hay) {
    if (ch === needle[i]) i++;
    if (i >= needle.length) return true;
  }
  return needle.length === 0;
}

/**
 * Expand @mentions in a prompt. Returns { text, attached, skipped } where
 * attached is [{path, chars}] (workspace-relative) and skipped is
 * [{path, reason}] for existing files that were refused. Missing paths and
 * directories are left as-is and not reported.
 */
export function expandFileMentions(text, { cwd, roots = [cwd] } = {}) {
  const src = String(text ?? '');
  const mentions = findMentions(src);
  if (!mentions.length || !cwd) return { text: src, attached: [], skipped: [] };

  const attached = [];
  const skipped = [];
  const byReal = new Map(); // realpath -> attachment entry (dedupe repeats)
  let totalChars = 0;
  let out = '';
  let last = 0;

  for (const mention of mentions) {
    out += src.slice(last, mention.start);
    last = mention.end;
    const resolved = resolveToolPath(cwd, mention.path, { roots });
    const rel = resolved.root ? path.relative(resolved.root, resolved.real).split(path.sep).join('/') : mention.path;
    const refuse = (reason) => {
      skipped.push({ path: rel || mention.path, reason });
      out += `${mention.token} [not attached: ${reason}]`;
    };

    let stat;
    try {
      stat = fs.statSync(resolved.real);
    } catch {
      out += mention.token; // not found: leave for the model's own tools
      continue;
    }
    if (!stat.isFile()) {
      out += mention.token;
      continue;
    }
    if (!resolved.inside) {
      refuse('outside the workspace');
      continue;
    }
    if (isSensitivePath(resolved.real)) {
      refuse('credential-like file');
      continue;
    }
    if (byReal.has(resolved.real)) {
      out += mention.token; // already attached above
      continue;
    }
    if (stat.size > MAX_FILE_BYTES) {
      refuse('file too large');
      continue;
    }
    let content;
    try {
      const buf = fs.readFileSync(resolved.real);
      if (buf.subarray(0, 8192).includes(0)) {
        refuse('binary file');
        continue;
      }
      content = buf.toString('utf8');
    } catch {
      refuse('could not be read');
      continue;
    }
    const truncated = content.length > MAX_ATTACHMENT_CHARS;
    if (truncated) content = content.slice(0, MAX_ATTACHMENT_CHARS);
    if (totalChars + content.length > MAX_TOTAL_ATTACHMENT_CHARS) {
      refuse('over the total attachment limit');
      continue;
    }
    totalChars += content.length;
    const entry = { path: rel, chars: content.length, content, truncated };
    byReal.set(resolved.real, entry);
    attached.push(entry);
    out += mention.token;
  }
  out += src.slice(last);

  if (attached.length) {
    const blocks = attached.map((a) =>
      `\n\n--- Attached file: ${a.path} ---\n${a.content}${a.truncated ? '\n[... truncated]' : ''}\n--- End of ${a.path} ---`);
    out += blocks.join('');
  }

  return {
    text: out,
    attached: attached.map(({ path: p, chars }) => ({ path: p, chars })),
    skipped,
  };
}
