// Secret redaction for persisted transcripts. Tool output, pasted text and
// model replies routinely contain live credentials (`env` dumps, debug
// logs, .env mistakes). The terminal keeps showing the real text — the
// user's own output on their own screen — but copies written to disk
// (session files, /export markdown, backups, bug reports) get masked.
// Patterns are value-shaped on purpose: the word "token" in prose must not
// be mangled, only things that look like actual credentials.

const REPLACEMENT = '[REDACTED]';

const PATTERNS = [
  // PEM private-key blocks (whole block, including headers/footers).
  { re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----.*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/gs, sub: REPLACEMENT },
  // Bearer tokens.
  { re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g, sub: `Bearer ${REPLACEMENT}` },
  // sk- style API keys (OpenAI, Anthropic, OpenRouter, Groq gsk_ covered below).
  { re: /\bsk-(?:ant-|proj-|live-)?[A-Za-z0-9_-]{16,}/g, sub: REPLACEMENT },
  { re: /\bgsk_[A-Za-z0-9]{20,}/g, sub: REPLACEMENT },
  // GitHub tokens.
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, sub: REPLACEMENT },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, sub: REPLACEMENT },
  // AWS access key IDs.
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, sub: REPLACEMENT },
  // Google API keys.
  { re: /\bAIza[0-9A-Za-z_-]{20,}/g, sub: REPLACEMENT },
  // Slack tokens.
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, sub: REPLACEMENT },
  // JWTs.
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, sub: REPLACEMENT },
  // key=value / key: value assignments with secret-shaped values.
  {
    re: /\b(api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|token|password|passwd|authorization)\b(\s*[:=]\s*)("[^"\s]{8,}"|'[^'\s]{8,}'|[^\s,;]{12,})/gi,
    sub: `$1$2${REPLACEMENT}`,
  },
];

/** Mask credential-shaped substrings in a piece of text. */
export function redactSecrets(text) {
  const s = String(text ?? '');
  if (s.length > 1_000_000) return s; // image payloads etc. — perf guard
  let out = s;
  for (const { re, sub } of PATTERNS) out = out.replace(re, sub);
  return out;
}

/**
 * Deep copy with every string value redacted. Large `data` fields (inline
 * image base64) are passed through untouched — they are binary payloads,
 * not text, and scanning megabytes per save would stall the TUI.
 */
export function redactDeep(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = k === 'data' && typeof v === 'string' && v.length > 100_000 ? v : redactDeep(v);
    }
    return out;
  }
  return value;
}
