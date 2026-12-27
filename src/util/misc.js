import crypto from 'node:crypto';

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const t = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(abortError(signal));
    };
    const cleanup = () => {
      clearTimeout(t);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' ? reason : 'Aborted');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function formatTokens(n) {
  if (!Number.isFinite(n)) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** Cheap token estimate good enough for context budgeting. */
export function estimateTokens(value) {
  if (value === null || value === undefined) return 0;
  let text;
  if (typeof value === 'string') text = value;
  else if (Array.isArray(value)) return value.reduce((a, m) => a + estimateMessageTokens(m), 0);
  else text = JSON.stringify(value);
  return Math.ceil(text.length / 3.6);
}

export function estimateMessageTokens(m) {
  if (!m) return 0;
  let n = 4;
  n += estimateTokens(typeof m.content === 'string' ? m.content : m.content ? JSON.stringify(m.content) : '');
  if (m.tool_calls) {
    for (const tc of m.tool_calls) {
      n += 8 + estimateTokens(tc.function?.name || '') + estimateTokens(tc.function?.arguments || '');
    }
  }
  if (m.reasoning) n += Math.min(2000, estimateTokens(m.reasoning));
  // Vision input is billed per image (provider-dependent, roughly 250-1500
  // tokens); a flat estimate keeps context trimming honest without pretending
  // precision. Stored base64 is deliberately NOT counted char-by-char.
  if (Array.isArray(m.images)) n += 1000 * m.images.length;
  return n;
}

export function truncate(str, max, ellipsis = '…') {
  const s = String(str ?? '');
  if (s.length <= max) return s;
  if (max <= ellipsis.length) return ellipsis.slice(0, Math.max(0, max));
  return s.slice(0, max - ellipsis.length).trimEnd() + ellipsis;
}

export function truncateMiddle(str, max, ellipsis = '…') {
  const s = String(str ?? '');
  if (s.length <= max) return s;
  if (max <= ellipsis.length + 2) return truncate(s, max, ellipsis);
  const keep = max - ellipsis.length;
  const head = Math.ceil(keep / 2);
  const tail = Math.floor(keep / 2);
  return s.slice(0, head) + ellipsis + s.slice(s.length - tail);
}

export function tail(str, max) {
  const s = String(str ?? '');
  if (s.length <= max) return s;
  return '…' + s.slice(s.length - max);
}

const SECRET_PATTERNS = [
  /\b(sk-[A-Za-z0-9_-]{12,})\b/g,
  /\b(gsk_[A-Za-z0-9]{12,})\b/g,
  /\b(csk-[A-Za-z0-9_-]{12,})\b/g,
  /\b(AIza[0-9A-Za-z_-]{20,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\b(hf_[A-Za-z0-9]{20,})\b/g,
  /\b(nvapi-[A-Za-z0-9_-]{20,})\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g,
];

/** Redact API keys and bearer tokens from logs/errors. */
export function redactSecrets(input, extraSecrets = []) {
  let s = String(input ?? '');
  for (const secret of extraSecrets) {
    if (secret && typeof secret === 'string' && secret.length >= 6) s = s.split(secret).join('[redacted]');
  }
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, '[redacted]');
  s = s.replace(/\b(gsk_[A-Za-z0-9]{12,})\b/g, '[redacted]');
  s = s.replace(/\b(csk-[A-Za-z0-9_-]{12,})\b/g, '[redacted]');
  s = s.replace(/\b(AIza[0-9A-Za-z_-]{20,})\b/g, '[redacted]');
  s = s.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, '[redacted]');
  s = s.replace(/\b(hf_[A-Za-z0-9]{20,})\b/g, '[redacted]');
  s = s.replace(/\b(nvapi-[A-Za-z0-9_-]{20,})\b/g, '[redacted]');
  s = s.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g, '$1[redacted]');
  return s;
}

export function generateId(prefix = 'ses') {
  const time = Date.now().toString(36);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}_${time}${rand}`;
}

export function firstLine(str, max = 80) {
  const line = String(str ?? '').split('\n').find((l) => l.trim()) || '';
  return truncate(line.trim(), max);
}

/** Parse "provider/model" at the first slash. Model ids may contain slashes. */
export function parseModelSpec(spec) {
  const s = String(spec || '').trim();
  if (!s || s === 'auto') return { provider: null, model: 'auto', spec: 'auto' };
  const idx = s.indexOf('/');
  if (idx <= 0 || idx === s.length - 1) return { provider: null, model: s, spec: s };
  return { provider: s.slice(0, idx), model: s.slice(idx + 1), spec: s };
}

export function relativeTime(ts, now = Date.now()) {
  const diff = Math.max(0, now - ts);
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(ts).toISOString().slice(0, 10);
}

export function plural(n, one, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`;
}

export function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return override === undefined ? base : override;
  const out = Array.isArray(base) ? [...base] : { ...(base || {}) };
  for (const [k, v] of Object.entries(override)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function getByPath(obj, dotted) {
  let cur = obj;
  for (const key of String(dotted).split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[key];
  }
  return cur;
}

export function setByPath(obj, dotted, value) {
  const keys = String(dotted).split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (!cur[keys[i]] || typeof cur[keys[i]] !== 'object' || Array.isArray(cur[keys[i]])) cur[keys[i]] = {};
    cur = cur[keys[i]];
  }
  cur[keys[keys.length - 1]] = value;
  return obj;
}

export function safeJsonParse(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function contentToText(content) {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'text') return part.text || '';
        return '';
      })
      .join('');
  }
  return String(content);
}

/** Show env var names that are set without exposing their values. */
export function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function isoNow() {
  return new Date().toISOString();
}

// Export patterns for callers that want to extend redaction or tests.
export { SECRET_PATTERNS };
