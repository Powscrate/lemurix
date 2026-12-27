import fs from 'node:fs';
import { shortPath } from '../paths.js';
import { resolveToolPath } from './path-guard.js';
import { splitLines, unifiedDiff } from '../util/diff.js';
import { truncate } from '../util/misc.js';

function safeRead(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > 1.5 * 1024 * 1024) return null;
    const buf = fs.readFileSync(abs);
    if (buf.subarray(0, 8192).includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

function hunksToLines(hunks, { maxLines = 20, mapType = (t) => t } = {}) {
  const out = [];
  let truncated = false;
  outer: for (const h of hunks) {
    if (out.length >= maxLines) {
      truncated = true;
      break;
    }
    out.push({ type: 'info', text: h.header });
    for (const op of h.lines) {
      if (out.length >= maxLines) {
        truncated = true;
        break outer;
      }
      if (op.type === 'same') out.push({ type: 'ctx', text: `  ${op.text}` });
      else if (op.type === 'add') out.push({ type: 'add', text: `+ ${op.text}` });
      else out.push({ type: 'del', text: `- ${op.text}` });
    }
  }
  return { lines: out, truncated };
}

/**
 * Build a human-friendly approval preview for a tool call. Never throws:
 * preview generation is best-effort and must not block a permission prompt.
 */
export function buildApprovalPreview(name, args = {}, ctx = {}) {
  const cwd = ctx.cwd || process.cwd();
  const roots = ctx.extraRoots || [];
  try {
    if (name === 'write_file') {
      const target = resolveToolPath(cwd, args.path ?? '.', { roots });
      const rel = shortPath(target.real, cwd);
      const content = typeof args.content === 'string' ? args.content : '';
      const existing = safeRead(target.real);
      const newLines = splitLines(content);
      if (existing === null) {
        const lines = newLines.slice(0, 16).map((text) => ({ type: 'add', text: `+ ${text}` }));
        return {
          title: 'Create file',
          target: rel,
          lines,
          additions: newLines.length,
          deletions: 0,
          truncated: newLines.length > 16,
          meta: `new file · ${newLines.length} lines`,
        };
      }
      const diff = unifiedDiff(existing, content, { context: 2, maxHunks: 3 });
      if (!diff.hunks.length) {
        return { title: 'Write file', target: rel, lines: [{ type: 'info', text: 'No changes — file already has this content.' }], additions: 0, deletions: 0, truncated: false, meta: 'no changes' };
      }
      const { lines, truncated } = hunksToLines(diff.hunks, { maxLines: 18 });
      return {
        title: 'Edit file',
        target: rel,
        lines,
        additions: diff.additions,
        deletions: diff.deletions,
        truncated: truncated || diff.truncated || false,
        meta: `+${diff.additions} −${diff.deletions}`,
      };
    }

    if (name === 'edit_file') {
      const target = resolveToolPath(cwd, args.path ?? '.', { roots });
      const rel = shortPath(target.real, cwd);
      const text = safeRead(target.real);
      if (text === null) return { title: 'Edit file', target: rel, lines: [{ type: 'info', text: 'File will be edited.' }], additions: 0, deletions: 0, truncated: false, meta: '' };
      let oldStr = String(args.old_string ?? '');
      let newStr = String(args.new_string ?? '');
      if (!text.includes(oldStr) && text.includes('\r\n') && !oldStr.includes('\r\n')) {
        oldStr = oldStr.replace(/\n/g, '\r\n');
        newStr = newStr.replace(/\n/g, '\r\n');
      }
      let updated = text;
      if (oldStr && text.includes(oldStr)) {
        updated = args.replace_all ? text.split(oldStr).join(newStr) : text.replace(oldStr, () => newStr);
      }
      const diff = unifiedDiff(text, updated, { context: 2, maxHunks: 3 });
      const { lines, truncated } = hunksToLines(diff.hunks, { maxLines: 18 });
      if (!lines.length) lines.push({ type: 'info', text: 'No changes detected.' });
      return {
        title: 'Edit file',
        target: rel,
        lines,
        additions: diff.additions,
        deletions: diff.deletions,
        truncated: truncated || Boolean(diff.truncated),
        meta: `+${diff.additions} −${diff.deletions}`,
      };
    }

    if (name === 'run_command' || name === 'run_background') {
      const target = resolveToolPath(cwd, args.cwd || '.', { roots });
      const rel = shortPath(target.real, cwd);
      const command = String(args.command ?? '');
      return {
        title: name === 'run_background' ? 'Run command (background)' : 'Run command',
        target: rel === '.' ? 'workspace' : rel,
        lines: [{ type: 'cmd', text: `$ ${command}` }],
        additions: 0,
        deletions: 0,
        truncated: false,
        meta: '',
      };
    }

    if (name === 'grep') {
      return {
        title: 'Search files',
        target: shortPath(resolveToolPath(cwd, args.path ?? '.', { roots }).real, cwd),
        lines: [{ type: 'info', text: `pattern: /${truncate(String(args.pattern ?? ''), 80)}/${args.ignore_case ? 'i' : ''}` }],
        additions: 0,
        deletions: 0,
        truncated: false,
        meta: '',
      };
    }

    if (name === 'glob') {
      return {
        title: 'Find files',
        target: shortPath(resolveToolPath(cwd, args.path ?? '.', { roots }).real, cwd),
        lines: [{ type: 'info', text: `pattern: ${truncate(String(args.pattern ?? ''), 100)}` }],
        additions: 0,
        deletions: 0,
        truncated: false,
        meta: '',
      };
    }

    if (name === 'list_dir') {
      return {
        title: 'List directory',
        target: shortPath(resolveToolPath(cwd, args.path ?? '.', { roots }).real, cwd),
        lines: [],
        additions: 0,
        deletions: 0,
        truncated: false,
        meta: '',
      };
    }

    if (name === 'read_file') {
      const target = resolveToolPath(cwd, args.path ?? '.', { roots });
      return {
        title: 'Read file',
        target: shortPath(target.real, cwd),
        lines: [],
        additions: 0,
        deletions: 0,
        truncated: false,
        meta: args.offset ? `from line ${args.offset}` : '',
      };
    }
  } catch {
    /* fall through to generic preview */
  }
  return { title: name, target: '', lines: [], additions: 0, deletions: 0, truncated: false, meta: '' };
}
