import { isAbortError, redactSecrets, truncate } from '../util/misc.js';

export class ProviderError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = opts.provider || null;
    this.model = opts.model || null;
    this.status = opts.status ?? null;
    this.code = opts.code || 'provider_error';
    this.type = opts.type || null;
    this.retryAfter = opts.retryAfter ?? null;
    this.retryable = Boolean(opts.retryable);
    this.fallback = opts.fallback !== false;
    this.body = opts.body ? truncate(String(opts.body), 2000) : '';
  }
}

export function parseRetryAfter(value) {
  if (!value) return null;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, (date - Date.now()) / 1000);
  return null;
}

export function extractErrorMessage(bodyText) {
  if (!bodyText) return '';
  const text = String(bodyText);
  try {
    const j = JSON.parse(text);
    const e = j?.error ?? j;
    if (typeof e === 'string') return e;
    if (e && typeof e === 'object') {
      const msg = e.message || e.detail || e.msg || e.error_description || e.title;
      if (msg) {
        if (Array.isArray(msg)) return msg.map((m) => (typeof m === 'string' ? m : m?.message || JSON.stringify(m))).join('; ');
        if (typeof msg === 'object') return JSON.stringify(msg);
        return String(msg);
      }
    }
  } catch {
    /* not JSON */
  }
  // Strip HTML tags (Cloudflare/proxy error pages) and collapse whitespace.
  const plain = text.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return plain.slice(0, 400);
}

export function formatProviderName(provider) {
  if (!provider) return 'provider';
  return provider.name || provider.id || 'provider';
}

/**
 * Turn an HTTP error response into a classified, user-friendly ProviderError.
 */
export function errorFromResponse({ status, bodyText, headers, provider, model }) {
  const providerName = formatProviderName(provider);
  const detail = redactSecrets(extractErrorMessage(bodyText) || (bodyText ? String(bodyText) : ''));
  const lower = (detail + ' ' + String(bodyText || '')).toLowerCase();
  const retryAfter = parseRetryAfter(headers?.get?.('retry-after'));

  let code = 'http_error';
  let retryable = false;
  let fallback = true;
  let message;

  if (status === 401 || status === 403) {
    code = 'auth_error';
    message = `${providerName} rejected the API key (HTTP ${status}). Check it with \`fuse login ${provider?.id || '<provider>'}\`.`;
  } else if (status === 402) {
    code = 'payment_required';
    message = `${providerName} needs API credits for this model (HTTP 402).${provider?.id === 'mistral' ? ' Mistral Free mode does not include API usage.' : ''} Add credits or let Fuse use another provider.`;
  } else if (status === 429) {
    code = 'rate_limited';
    retryable = true;
    message = `${providerName} is rate-limited (HTTP 429).${retryAfter ? ` Retry in about ${Math.ceil(retryAfter)}s.` : ''}`;
  } else if (status === 404) {
    code = /model/.test(lower) ? 'model_not_found' : 'not_found';
    message = `${providerName} returned 404${/model/.test(lower) ? ' for this model' : ''}.${detail ? ` ${truncate(detail, 180)}` : ''}`;
  } else if (status === 413) {
    code = 'context_length';
    message = `${providerName} says the request is too large (HTTP 413).`;
  } else if (status >= 500) {
    code = 'server_error';
    retryable = true;
    message = `${providerName} had a server error (HTTP ${status}).${detail ? ` ${truncate(detail, 160)}` : ''}`;
  } else if (status === 400 || status === 422) {
    if (/context[_ ]?(length|window)|maximum context|too many tokens|token limit|reduce the length|prompt is too long|input is too long/.test(lower)) {
      code = 'context_length';
      message = `${providerName} says the conversation is too long for this model.`;
    } else if (/tool|function.?call/.test(lower) && /(support|not available|not enabled|does not|invalid)/.test(lower)) {
      code = 'tools_unsupported';
      message = `${providerName} model does not support tool calling.`;
    } else {
      code = 'bad_request';
      fallback = false;
      message = `${providerName} rejected the request (HTTP ${status}).${detail ? ` ${truncate(detail, 220)}` : ''}`;
    }
  } else {
    message = `${providerName} returned HTTP ${status}.${detail ? ` ${truncate(detail, 200)}` : ''}`;
  }

  const err = new ProviderError(message, {
    provider: provider?.id,
    model,
    status,
    code,
    retryAfter,
    retryable,
    fallback,
    body: redactSecrets(String(bodyText || '')),
  });
  err.detail = detail;
  return err;
}

export function networkError(err, { provider, model } = {}) {
  if (isAbortError(err)) return abortProviderError({ provider, model }, err);
  const cause = err?.cause || {};
  const causeCode = cause.code || err?.code || '';
  const providerName = formatProviderName(provider);
  let message;
  if (provider?.local || provider?.tier === 'local') {
    message = `Could not reach ${providerName} at ${provider?.baseUrl || 'the local endpoint'}${causeCode ? ` (${causeCode})` : ''}. Is the server running?`;
  } else if (causeCode === 'ENOTFOUND' || causeCode === 'EAI_AGAIN') {
    message = `Could not resolve ${providerName} (${causeCode}). Check your internet connection.`;
  } else if (causeCode === 'ECONNREFUSED' || causeCode === 'ECONNRESET' || causeCode === 'ETIMEDOUT') {
    message = `Connection to ${providerName} failed (${causeCode}). Check your network or proxy.`;
  } else {
    message = `Network error while contacting ${providerName}${causeCode ? ` (${causeCode})` : ''}: ${redactSecrets(cause.message || err?.message || 'request failed')}`;
  }
  const pe = new ProviderError(message, { provider: provider?.id, model, code: 'network_error', retryable: false, fallback: true });
  pe.cause = err?.cause || err;
  return pe;
}

export function abortProviderError({ provider, model } = {}, err) {
  const e = new ProviderError('Request cancelled.', { provider: provider?.id, model, code: 'aborted', fallback: false, retryable: false });
  e.name = 'AbortError';
  if (err) e.cause = err;
  return e;
}

export function isProviderError(err) {
  return err instanceof ProviderError;
}

export function isAbort(err) {
  return err?.name === 'AbortError' || err?.code === 'aborted' || isAbortError(err);
}
