import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { displayPath, shortPath } from '../paths.js';
import { resolveToolPath } from './path-guard.js';
import { IgnoreMatcher, globToRegex, walkFiles } from './ignore.js';
import { diffLines, firstChangedLine } from '../util/diff.js';
import { clamp, formatBytes, plural, truncate } from '../util/misc.js';
import { ToolError } from './tool-error.js';

function resolve(ctx, p) {
  return resolveToolPath(ctx.cwd, p, { roots: ctx.extraRoots || [] });
}

async function readMaybeBinary(abs, maxBytes = 10 * 1024 * 1024) {
  const stat = await fsp.stat(abs);
  if (stat.isDirectory()) throw new ToolError(`"${abs}" is a directory; use list_dir instead.`);
  if (!stat.isFile()) throw new ToolError(`"${abs}" is not a regular file.`);
  if (stat.size > maxBytes) {
    throw new ToolError(`File is too large (${formatBytes(stat.size)}). Use grep to search it, or read a smaller file.`);
  }
  const buf = await fsp.readFile(abs);
  if (buf.subarray(0, 8192).includes(0)) throw new ToolError(`"${abs}" looks like a binary file and cannot be read as text.`);
  return { buf, stat };
}

function hasHiddenSegment(rel) {
  return rel.split('/').some((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..');
}

// ---------------------------------------------------------------------------
// read_file
// ---------------------------------------------------------------------------

export async function readFile(args, ctx) {
  const target = resolve(ctx, args.path ?? '.');
  let data;
  try {
    data = await readMaybeBinary(target.real);
  } catch (err) {
    if (err instanceof ToolError) throw err;
    if (err?.code === 'ENOENT') throw new ToolError(`File not found: ${args.path}`);
    if (err?.code === 'EACCES') throw new ToolError(`Permission denied reading ${args.path}`);
    throw new ToolError(`Could not read ${args.path}: ${err.message}`);
  }
  const text = data.buf.toString('utf8');
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '' && text.endsWith('\n')) lines.pop();
  const total = lines.length;
  const offset = Math.max(1, Math.floor(Number(args.offset) || 1));
  const limit = clamp(Math.floor(Number(args.limit) || 2000), 1, 5000);
  if (total === 0) {
    return { output: `${shortPath(target.real, ctx.cwd)} is empty (0 lines).`, meta: { kind: 'read', path: target.real, lines: 0, totalLines: 0 } };
  }
  if (offset > total) {
    throw new ToolError(`offset ${offset} is past the end of the file (${plural(total, 'line')}).`);
  }
  const end = Math.min(total, offset + limit - 1);
  const slice = lines.slice(offset - 1, end);
  const width = Math.max(4, String(end).length);
  const numbered = slice.map((line, i) => `${String(offset + i).padStart(width)}| ${line}`);
  const rel = shortPath(target.real, ctx.cwd);
  let header = `${rel} (lines ${offset}-${end} of ${total})`;
  if (end < total) header += ` — truncated; continue with offset=${end + 1}`;
  const out = `${header}\n${numbered.join('\n')}`;
  return {
    output: truncate(out, 120_000),
    meta: { kind: 'read', path: target.real, lines: slice.length, totalLines: total, offset, end, truncated: end < total },
  };
}

// ---------------------------------------------------------------------------
// write_file
// ---------------------------------------------------------------------------

export async function writeFile(args, ctx) {
  if (typeof args.content !== 'string') throw new ToolError('write_file requires "content" as a string.');
  const target = resolve(ctx, args.path);
  let existing = null;
  try {
    const st = await fsp.stat(target.real);
    if (st.isDirectory()) throw new ToolError(`"${args.path}" is a directory; cannot overwrite it with a file.`);
    const data = await readMaybeBinary(target.real, 20 * 1024 * 1024);
    existing = data.buf.toString('utf8');
  } catch (err) {
    if (err instanceof ToolError) {
      if (/is a directory/.test(err.message) || /too large|binary/.test(err.message)) throw err;
      throw err;
    }
    if (err?.code !== 'ENOENT') throw new ToolError(`Could not access ${args.path}: ${err.message}`);
  }

  const rel = shortPath(target.real, ctx.cwd);
  if (existing === args.content) {
    return { output: `No changes: ${rel} already has this content.`, meta: { kind: 'write', path: target.real, additions: 0, deletions: 0, unchanged: true } };
  }
  try {
    await fsp.mkdir(path.dirname(target.real), { recursive: true });
    await fsp.writeFile(target.real, args.content, 'utf8');
  } catch (err) {
    throw new ToolError(`Could not write ${args.path}: ${err.message}`);
  }
  const diff = existing === null ? { additions: args.content ? args.content.split('\n').length - (args.content.endsWith('\n') ? 1 : 0) : 0, deletions: 0 } : diffLines(existing, args.content);
  const lines = args.content === '' ? 0 : args.content.split('\n').length - (args.content.endsWith('\n') ? 1 : 0);
  const verb = existing === null ? 'Created' : 'Updated';
  return {
    output: `${verb} ${rel} (${plural(lines, 'line')}, ${formatBytes(Buffer.byteLength(args.content))})${existing === null ? '' : ` — +${diff.additions} -${diff.deletions}`}`,
    meta: { kind: 'write', path: target.real, rel, additions: diff.additions, deletions: diff.deletions, created: existing === null },
  };
}

// ---------------------------------------------------------------------------
// edit_file
// ---------------------------------------------------------------------------

function countOccurrences(haystack, needle) {
  let count = 0;
  let idx = 0;
  for (;;) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) break;
    count++;
    idx = found + needle.length;
  }
  return count;
}

export async function editFile(args, ctx) {
  if (typeof args.old_string !== 'string' || args.old_string === '') throw new ToolError('edit_file requires a non-empty "old_string".');
  if (typeof args.new_string !== 'string') throw new ToolError('edit_file requires "new_string" as a string.');
  if (args.old_string === args.new_string) throw new ToolError('old_string and new_string are identical; nothing to change.');
  const target = resolve(ctx, args.path);
  let text;
  try {
    const data = await readMaybeBinary(target.real, 20 * 1024 * 1024);
    text = data.buf.toString('utf8');
  } catch (err) {
    if (err instanceof ToolError) throw err;
    if (err?.code === 'ENOENT') throw new ToolError(`File not found: ${args.path}. Use write_file to create new files.`);
    throw new ToolError(`Could not read ${args.path}: ${err.message}`);
  }

  let oldStr = args.old_string;
  let newStr = args.new_string;
  let count = countOccurrences(text, oldStr);
  let crlfAdjusted = false;
  if (count === 0 && text.includes('\r\n') && !oldStr.includes('\r\n')) {
    const altOld = oldStr.replace(/\n/g, '\r\n');
    const altNew = newStr.replace(/\n/g, '\r\n');
    const altCount = countOccurrences(text, altOld);
    if (altCount > 0) {
      oldStr = altOld;
      newStr = altNew;
      count = altCount;
      crlfAdjusted = true;
    }
  }
  if (count === 0) {
    throw new ToolError('old_string was not found in the file. Read the file again and match the exact text, including whitespace.');
  }
  const replaceAll = Boolean(args.replace_all);
  if (count > 1 && !replaceAll) {
    throw new ToolError(`old_string appears ${count} times. Provide more surrounding context to make it unique, or set replace_all to true.`);
  }
  const updated = replaceAll ? text.split(oldStr).join(newStr) : text.replace(oldStr, () => newStr);
  try {
    await fsp.writeFile(target.real, updated, 'utf8');
  } catch (err) {
    throw new ToolError(`Could not write ${args.path}: ${err.message}`);
  }
  const diff = diffLines(text, updated);
  const rel = shortPath(target.real, ctx.cwd);
  const replacements = replaceAll ? count : 1;
  const sample = firstChangedLine(text, updated, 100);
  return {
    output: `Edited ${rel} (+${diff.additions} -${diff.deletions}${replacements > 1 ? `, ${replacements} replacements` : ''})${crlfAdjusted ? ' [CRLF preserved]' : ''}\n${sample}`,
    meta: { kind: 'edit', path: target.real, rel, additions: diff.additions, deletions: diff.deletions, replacements },
  };
}

// ---------------------------------------------------------------------------
// list_dir
// ---------------------------------------------------------------------------

export async function listDir(args, ctx) {
  const target = resolve(ctx, args.path ?? '.');
  let st;
  try {
    st = await fsp.stat(target.real);
  } catch (err) {
    if (err?.code === 'ENOENT') throw new ToolError(`Directory not found: ${args.path || '.'}`);
    throw new ToolError(`Could not access ${args.path || '.'}: ${err.message}`);
  }
  if (!st.isDirectory()) throw new ToolError(`"${args.path}" is a file, not a directory. Use read_file instead.`);
  const depth = clamp(Math.floor(Number(args.depth) || 1), 1, 3);
  const limit = clamp(Math.floor(Number(args.limit) || 250), 1, 1000);
  const matcher = IgnoreMatcher.fromRoot(target.real);
  const lines = [];
  let count = 0;
  let truncated = false;

  async function visit(dir, rel, level) {
    if (level > depth || truncated) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      lines.push(`${'  '.repeat(level)}[unreadable: ${err.code || err.message}]`);
      return;
    }
    entries = entries
      .filter((e) => e.isDirectory() || e.isFile())
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (matcher.ignores(childRel, true) || entry.name === '.git' || entry.name === 'node_modules') continue;
        if (++count > limit) {
          truncated = true;
          return;
        }
        lines.push(`${'  '.repeat(level)}${entry.name}/`);
        if (level < depth) await visit(path.join(dir, entry.name), childRel, level + 1);
      } else {
        if (matcher.ignores(childRel, false)) continue;
        if (++count > limit) {
          truncated = true;
          return;
        }
        let size = '';
        try {
          size = ` (${formatBytes((await fsp.stat(path.join(dir, entry.name))).size)})`;
        } catch {
          /* race */
        }
        lines.push(`${'  '.repeat(level)}${entry.name}${size}`);
      }
      if (truncated) return;
    }
  }

  await visit(target.real, '', 1);
  const rel = shortPath(target.real, ctx.cwd);
  const header = lines.length ? `Directory: ${rel} (depth ${depth}${truncated ? `, showing first ${limit} entries` : `, ${plural(count, 'entry', 'entries')}`})` : `Directory: ${rel} (empty)`;
  return {
    output: `${header}\n${lines.join('\n')}`,
    meta: { kind: 'list', path: target.real, entries: count, truncated },
  };
}

// ---------------------------------------------------------------------------
// glob
// ---------------------------------------------------------------------------

export async function globFiles(args, ctx) {
  if (typeof args.pattern !== 'string' || !args.pattern.trim()) throw new ToolError('glob requires a "pattern" string, e.g. "**/*.js".');
  const pattern = args.pattern.trim();
  if (path.isAbsolute(pattern) || pattern.split('/').includes('..')) throw new ToolError('pattern must be relative to the search directory (no leading "/" or "..").');
  const rootTarget = resolve(ctx, args.path ?? '.');
  let st;
  try {
    st = await fsp.stat(rootTarget.real);
  } catch {
    throw new ToolError(`Path not found: ${args.path || '.'}`);
  }
  if (!st.isDirectory()) throw new ToolError(`glob path must be a directory, got a file: ${args.path}`);
  const { regex } = globToRegex(pattern);
  const maxResults = clamp(Math.floor(Number(args.max_results) || 200), 1, 1000);
  const showHidden = Boolean(args.hidden) || pattern.includes('/.') || pattern.startsWith('.');
  const matcher = IgnoreMatcher.fromRoot(rootTarget.real);
  const results = [];
  let truncated = false;
  for await (const f of walkFiles(rootTarget.real, { includeSensitive: false, ignoreMatcher: matcher })) {
    if (!showHidden && hasHiddenSegment(f.rel)) continue;
    if (!regex.test(f.rel)) continue;
    results.push(f.rel);
    if (results.length >= maxResults + 1) {
      truncated = true;
      break;
    }
  }
  results.sort((a, b) => a.localeCompare(b));
  if (truncated) results.length = maxResults;
  const relRoot = shortPath(rootTarget.real, ctx.cwd);
  if (!results.length) {
    return { output: `No files match "${pattern}" under ${relRoot}${showHidden ? '' : ' (hidden files not searched; pass hidden=true)'}.`, meta: { kind: 'glob', count: 0, truncated: false } };
  }
  const header = `Found ${plural(results.length, 'file')}${truncated ? ` (limit ${maxResults} reached)` : ''} matching "${pattern}" under ${relRoot}:`;
  return {
    output: `${header}\n${results.map((r) => (relRoot === '.' ? r : `${relRoot === '.' ? '' : relRoot.replace(/\/$/, '') + '/'}${r}`)).join('\n')}`,
    meta: { kind: 'glob', count: results.length, truncated },
  };
}

// ---------------------------------------------------------------------------
// grep
// ---------------------------------------------------------------------------

export async function grepFiles(args, ctx) {
  if (typeof args.pattern !== 'string' || args.pattern === '') throw new ToolError('grep requires a "pattern" string.');
  let regex;
  try {
    regex = new RegExp(args.literal ? escapeRegExp(args.pattern) : args.pattern, args.ignore_case ? 'i' : '');
  } catch (err) {
    throw new ToolError(`Invalid regular expression: ${err.message}`);
  }
  const rootTarget = resolve(ctx, args.path ?? '.');
  let st;
  try {
    st = await fsp.stat(rootTarget.real);
  } catch {
    throw new ToolError(`Path not found: ${args.path || '.'}`);
  }
  const maxResults = clamp(Math.floor(Number(args.max_results) || 80), 1, 400);
  const contextLines = clamp(Math.floor(Number(args.context_lines) || 0), 0, 3);
  const maxFileBytes = 1024 * 1024;
  const globArg = args.glob ? globToRegex(args.glob) : null;
  const showHidden = Boolean(args.hidden);
  const results = [];
  let totalMatches = 0;
  let filesSearched = 0;
  let filesSkippedLarge = 0;
  let truncated = false;
  let outputChars = 0;
  const MAX_OUTPUT = 50_000;

  let files;
  if (st.isFile()) {
    files = [{ abs: rootTarget.real, rel: shortPath(rootTarget.real, ctx.cwd), name: path.basename(rootTarget.real) }];
  } else if (st.isDirectory()) {
    files = [];
    const matcher = IgnoreMatcher.fromRoot(rootTarget.real);
    for await (const f of walkFiles(rootTarget.real, { includeSensitive: false, ignoreMatcher: matcher })) {
      files.push(f);
    }
  } else {
    throw new ToolError(`Cannot search "${args.path}": not a file or directory.`);
  }

  for (const f of files) {
    if (truncated) break;
    const base = f.rel.split('/').pop();
    if (globArg) {
      if (globArg.matchBasename ? !globArg.regex.test(base) && !globArg.regex.test(f.rel) : !globArg.regex.test(f.rel)) continue;
    }
    if (st.isDirectory() && !showHidden && hasHiddenSegment(f.rel)) continue;
    let stat;
    try {
      stat = await fsp.stat(f.abs);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    if (stat.size > maxFileBytes) {
      filesSkippedLarge++;
      continue;
    }
    let buf;
    try {
      buf = await fsp.readFile(f.abs);
    } catch {
      continue;
    }
    if (buf.subarray(0, 8192).includes(0)) continue; // binary
    filesSearched++;
    const lines = buf.toString('utf8').split(/\r?\n/);
    const matchedLineIdx = [];
    for (let i = 0; i < lines.length; i++) {
      regex.lastIndex = 0;
      if (regex.test(lines[i])) matchedLineIdx.push(i);
    }
    if (!matchedLineIdx.length) continue;
    const displayRel = st.isDirectory() ? `${shortPath(rootTarget.real, ctx.cwd) === '.' ? '' : shortPath(rootTarget.real, ctx.cwd).replace(/\/$/, '') + '/'}${f.rel}` : f.rel;
    const includeLineIdx = new Set();
    for (const i of matchedLineIdx) {
      for (let k = Math.max(0, i - contextLines); k <= Math.min(lines.length - 1, i + contextLines); k++) includeLineIdx.add(k);
    }
    const outLines = [displayRel];
    let fileMatches = 0;
    for (const i of [...includeLineIdx].sort((a, b) => a - b)) {
      if (totalMatches >= maxResults) {
        truncated = true;
        break;
      }
      const isMatch = matchedLineIdx.includes(i);
      if (isMatch) {
        totalMatches++;
        fileMatches++;
      }
      const text = truncate(lines[i], 300);
      outLines.push(`  ${String(i + 1).padStart(5)}${isMatch ? ':' : '-'} ${text}`);
    }
    if (!fileMatches) continue;
    const block = outLines.join('\n');
    outputChars += block.length;
    if (outputChars > MAX_OUTPUT) {
      truncated = true;
      break;
    }
    results.push(block);
  }

  const countWord = plural(totalMatches, 'match', 'matches');
  const fileWord = plural(results.length, 'file');
  if (!results.length) {
    return {
      output: `No matches for /${args.pattern}/ in ${shortPath(rootTarget.real, ctx.cwd)} (${filesSearched} files searched${filesSkippedLarge ? `, ${filesSkippedLarge} large files skipped` : ''}).`,
      meta: { kind: 'grep', matches: 0, files: 0, truncated: false },
    };
  }
  let header = `${truncated ? 'Showing first ' : 'Found '}${countWord} in ${fileWord} (${filesSearched} searched)`;
  if (truncated) header += ` — limit ${maxResults} matches reached`;
  const output = `${header}\n${results.join('\n')}${truncated ? '\n… more matches not shown' : ''}`;
  return { output, meta: { kind: 'grep', matches: totalMatches, files: results.length, truncated } };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export { displayPath, resolveToolPath };
