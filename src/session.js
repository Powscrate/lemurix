import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, sessionsDir } from './paths.js';
import { generateId, truncate } from './util/misc.js';
import { redactDeep, redactSecrets } from './util/redact.js';

export class SessionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SessionError';
  }
}

export function makeTitle(text) {
  const line = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!line) return 'New session';
  return truncate(line, 64);
}

export function emptyUsage() {
  return { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
}

export function newSession({ cwd, model = 'auto', mode = 'ask' } = {}) {
  const now = Date.now();
  return {
    version: 1,
    id: generateId('ses'),
    title: 'New session',
    createdAt: now,
    updatedAt: now,
    cwd: cwd || process.cwd(),
    model,
    mode,
    messages: [],
    usage: emptyUsage(),
  };
}

function safeId(id) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(id || ''))) throw new SessionError(`Invalid session id: ${id}`);
  return String(id);
}

/** JSON-file session store under the data directory (or a custom directory). */
export class SessionStore {
  constructor(dir = sessionsDir()) {
    this.dir = dir;
  }

  _file(id) {
    return path.join(this.dir, `${safeId(id)}.json`);
  }

  _ensure() {
    ensureDir(this.dir, 0o700);
  }

  save(session) {
    this._ensure();
    session.updatedAt = Date.now();
    const file = this._file(session.id);
    const tmp = path.join(this.dir, `.${session.id}.${process.pid}.tmp`);
    // Persist a redacted copy: tool output and pasted text often contain
    // live credentials. The in-memory session keeps the originals for the
    // ongoing conversation; disk (and any backup of it) gets masks.
    fs.writeFileSync(tmp, JSON.stringify(redactDeep(session), null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* best effort */
    }
    return file;
  }

  exists(id) {
    try {
      return fs.existsSync(this._file(id));
    } catch {
      return false;
    }
  }

  /** Load by full id or unique prefix. */
  load(idOrPrefix) {
    const prefix = safeId(idOrPrefix);
    const exact = this._file(prefix);
    if (fs.existsSync(exact)) return this._read(exact);
    const matches = this._ids().filter((id) => id.startsWith(prefix));
    if (!matches.length) throw new SessionError(`Session not found: ${prefix}`);
    if (matches.length > 1) throw new SessionError(`Session id "${prefix}" is ambiguous (${matches.length} matches). Use more characters.`);
    return this._read(this._file(matches[0]));
  }

  _read(file) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw new SessionError(`Session file is corrupted (${path.basename(file)}): ${err.message}`);
    }
    if (!data || typeof data !== 'object' || !data.id) throw new SessionError(`Session file is invalid: ${path.basename(file)}`);
    if (!Array.isArray(data.messages)) data.messages = [];
    if (!data.usage) data.usage = emptyUsage();
    return data;
  }

  _files() {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
        .map((f) => path.join(this.dir, f));
    } catch {
      return [];
    }
  }

  _ids() {
    return this._files().map((f) => path.basename(f, '.json'));
  }

  /** List session summaries, newest first. */
  list({ cwd = null, limit = 50 } = {}) {
    const out = [];
    for (const file of this._files()) {
      try {
        const s = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!s || !s.id) continue;
        if (cwd && s.cwd && s.cwd !== cwd) continue;
        const firstUser = (s.messages || []).find((m) => m.role === 'user');
        out.push({
          id: s.id,
          title: s.title || makeTitle(firstUser?.content || ''),
          createdAt: s.createdAt || 0,
          updatedAt: s.updatedAt || s.createdAt || 0,
          cwd: s.cwd || '',
          model: s.model || 'auto',
          usage: s.usage || emptyUsage(),
          messageCount: (s.messages || []).length,
          preview: firstUser ? truncate(String(firstUser.content).replace(/\s+/g, ' '), 90) : '',
        });
      } catch {
        /* skip corrupt session files in listings */
      }
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out.slice(0, limit);
  }

  latest({ cwd = null } = {}) {
    return this.list({ cwd, limit: 1 })[0] || null;
  }

  /** Rename a session (by full id or unique prefix). Returns the saved session. */
  rename(idOrPrefix, title) {
    const clean = String(title || '').replace(/\s+/g, ' ').trim();
    if (!clean) throw new SessionError('Session title cannot be empty.');
    const session = this.load(idOrPrefix);
    session.title = truncate(clean, 120);
    this.save(session);
    return session;
  }

  delete(idOrPrefix) {
    const prefix = safeId(idOrPrefix);
    if (fs.existsSync(this._file(prefix))) {
      fs.unlinkSync(this._file(prefix));
      return prefix;
    }
    const matches = this._ids().filter((id) => id.startsWith(prefix));
    if (!matches.length) throw new SessionError(`Session not found: ${prefix}`);
    if (matches.length > 1) throw new SessionError(`Session id "${prefix}" is ambiguous.`);
    fs.unlinkSync(this._file(matches[0]));
    return matches[0];
  }
}

/** Render a session transcript as Markdown for /export. */
export function sessionToMarkdown(session, { cwd = null } = {}) {
  const lines = [`# ${session.title || 'Lemurix session'}`, '', `- Session: \`${session.id}\``, `- Updated: ${new Date(session.updatedAt || Date.now()).toISOString()}`, `- Model: \`${session.model || 'auto'}\``];
  if (cwd || session.cwd) lines.push(`- Workspace: \`${cwd || session.cwd}\``);
  lines.push('');
  if (session.summary) {
    lines.push('## Earlier conversation summary', '', session.summary, '');
  }
  for (const m of session.messages || []) {
    if (m.role === 'user') {
      lines.push('## User', '', String(m.content || ''), '');
      if (Array.isArray(m.images) && m.images.length) {
        for (const img of m.images) lines.push(`- Image: ${img.path || 'attached image'} (${img.mediaType || 'image/png'})`);
        lines.push('');
      }
    } else if (m.role === 'assistant') {
      lines.push('## Lemurix', '', String(m.content || '').trim() || '_(no text)_', '');
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        for (const tc of m.tool_calls) {
          let args = '';
          try {
            const parsed = JSON.parse(tc.function?.arguments || '{}');
            if (parsed.command) args = `\`${parsed.command}\``;
            else if (parsed.path) args = `\`${parsed.path}\``;
            else args = `\`${truncate(tc.function?.arguments || '', 100)}\``;
          } catch {
            args = `\`${truncate(tc.function?.arguments || '', 100)}\``;
          }
          lines.push(`- Tool call: **${tc.function?.name}** ${args}`);
        }
        lines.push('');
      }
    } else if (m.role === 'tool') {
      const text = String(m.content || '');
      lines.push(`### Tool result: ${m.name || 'tool'}`, '', '```text', truncate(text, 4000), '```', '');
    }
  }
  return redactSecrets(lines.join('\n'));
}
