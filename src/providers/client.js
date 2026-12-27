import crypto from 'node:crypto';
import { isLocalUrl, resolveBaseUrl } from './registry.js';
import { ProviderError, abortProviderError, errorFromResponse, networkError } from './errors.js';
import { readSSE } from '../util/sse.js';
import { estimateTokens, isAbortError, redactSecrets, safeJsonParse, sleep, truncate } from '../util/misc.js';

const CONNECT_TIMEOUT_MS = 30_000;
// Local servers load models on demand: the first token can legitimately take
// minutes on a cold CPU/HDD load, while a 30s cap made Ollama feel randomly
// broken (warm = instant, cold = timeout). Locals get a generous header
// window plus a per-chunk idle timeout instead of one hard deadline.
const LOCAL_HEADER_TIMEOUT_MS = 240_000;
const LOCAL_IDLE_TIMEOUT_MS = 240_000;
const CLOUD_IDLE_TIMEOUT_MS = 120_000;

function isLocalProvider(provider, base) {
  return Boolean(provider?.local || provider?.tier === 'local' || (base && isLocalUrl(base)));
}

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN',
  'ENOTFOUND', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
]);

/** True for transport failures where nothing was sent/answered yet (safe to retry). */
function isConnectionError(err) {
  const cause = err?.cause || {};
  const codes = [cause.code, err?.code, cause.name, err?.name];
  if (codes.some((c) => CONNECTION_ERROR_CODES.has(String(c || '')))) return true;
  return err?.name === 'TypeError' && /fetch failed/i.test(err?.message || '');
}

/** Race a promise against an idle deadline (timer always cleaned up/unref'd). */
async function withIdleTimeout(promise, idleMs, makeTimeoutError) {
  if (!idleMs) return promise;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(makeTimeoutError()), idleMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Race an iterator step against an idle deadline; reset per chunk. */
async function nextWithIdle(iterator, idleMs, makeTimeoutError) {
  if (!idleMs) return iterator.next();
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(makeTimeoutError()), idleMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([iterator.next(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function buildHeaders(provider, credential, { stream = true } = {}) {
  const headers = {
    Accept: stream ? 'text/event-stream' : 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'Lemurix/0.1',
    ...(provider.headers || {}),
  };
  if (credential?.key) headers.Authorization = `Bearer ${credential.key}`;
  return headers;
}

/** Combine a caller AbortSignal with a timeout. */
function linkedSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;
  const onAbort = () => controller.abort(parentSignal.reason);
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort(parentSignal.reason);
    else parentSignal.addEventListener('abort', onAbort, { once: true });
  }
  if (timeoutMs) {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error('Request timed out');
      err.name = 'TimeoutError';
      controller.abort(err);
    }, timeoutMs);
    timer.unref?.();
  }
  return {
    signal: controller.signal,
    clearTimer() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
    wasTimedOut: () => timedOut,
    cleanup() {
      if (timer) clearTimeout(timer);
      timer = null;
      parentSignal?.removeEventListener('abort', onAbort);
    },
  };
}

function asProviderError(err, { provider, model, timeoutMs, link }) {
  if (err instanceof ProviderError) return err;
  if (isAbortError(err)) return abortProviderError({ provider, model }, err);
  if (link?.wasTimedOut() || err?.name === 'TimeoutError') {
    return new ProviderError(`${provider?.name || 'Provider'} did not respond within ${Math.round(timeoutMs / 1000)}s.`, {
      provider: provider?.id,
      model,
      code: 'timeout',
      fallback: true,
    });
  }
  return networkError(err, { provider, model });
}

function usageFrom(u) {
  if (!u || typeof u !== 'object') return null;
  const promptTokens = Number(u.prompt_tokens ?? u.input_tokens ?? 0);
  const completionTokens = Number(u.completion_tokens ?? u.output_tokens ?? 0);
  const totalTokens = Number(u.total_tokens ?? promptTokens + completionTokens);
  const cachedTokens = Number(
    u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cache_read_input_tokens ?? 0,
  );
  if (!promptTokens && !completionTokens && !totalTokens) return null;
  return { promptTokens, completionTokens, totalTokens, cachedTokens };
}

function contentToText(content) {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  if (typeof content === 'number' || typeof content === 'boolean') return String(content);
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'text' || part?.type === 'output_text') return part.text || '';
        if (part?.type === 'reasoning' || part?.type === 'thinking') return part.text || part.thinking || '';
        return '';
      })
      .join('');
  }
  return '';
}

function normalizeToolCalls(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((tc) => {
      if (!tc) return null;
      const fn = tc.function || tc;
      const name = fn.name || tc.name || '';
      let args = fn.arguments ?? tc.arguments ?? '';
      if (typeof args !== 'string') args = JSON.stringify(args);
      if (!name) return null;
      return {
        id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`,
        type: 'function',
        function: { name, arguments: args || '{}' },
      };
    })
    .filter(Boolean);
}

// Some local models (e.g. via Ollama OpenAI-compat) emit tool calls as plain
// text/JSON instead of structured tool_calls. Parse that fallback so the agent
// can still execute tools.
function parseTextToolCalls(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  const blocks = [];
  // <tool_call>...</tool_call> or <function_call>...</function_call>
  for (const re of [/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, /<function_call>\s*([\s\S]*?)\s*<\/function_call>/gi]) {
    let m;
    while ((m = re.exec(s))) blocks.push(m[1]);
  }
  // fenced json block
  if (!blocks.length) {
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fence) blocks.push(fence[1]);
  }
  // raw JSON
  if (!blocks.length && (s.startsWith('{') || s.startsWith('['))) blocks.push(s);

  const out = [];
  for (const block of blocks) {
    let v;
    try { v = JSON.parse(block.trim()); } catch { continue; }
    const items = Array.isArray(v) ? v : [v];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const fn = item.function && typeof item.function === 'object' ? item.function : item;
      const name = fn.name || item.name;
      if (typeof name !== 'string' || !name) continue;
      let args = fn.arguments ?? item.arguments ?? item.parameters ?? {};
      if (typeof args !== 'string') args = JSON.stringify(args);
      out.push({ id: item.id || `call_${crypto.randomBytes(4).toString('hex')}`, type: 'function', function: { name, arguments: args || '{}' } });
    }
  }
  return out;
}

function reasoningTextFromDelta(delta) {
  const direct = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
  if (typeof direct === 'string' && direct) return direct;
  if (direct && typeof direct === 'object' && typeof direct.text === 'string') return direct.text;
  if (Array.isArray(delta.reasoning_details)) {
    return delta.reasoning_details
      .map((d) => (typeof d === 'string' ? d : d?.text || d?.summary || ''))
      .join('');
  }
  return '';
}

/** List models from an OpenAI-compatible /models endpoint. */
export async function listModels(provider, credential, { signal, timeoutMs = 15_000 } = {}) {
  const base = resolveBaseUrl(provider, credential);
  if (!base) throw new ProviderError(`${provider.name} has no base URL configured.`, { provider: provider.id, code: 'config_error', fallback: false });
  if (base.includes('{account_id}')) {
    throw new ProviderError(`${provider.name} needs your Account ID. Run \`lemurix login ${provider.id}\` or set ${provider.accountIdEnv || 'the account id env var'}.`, {
      provider: provider.id,
      code: 'config_error',
      fallback: false,
    });
  }
  if (provider.native === 'ollama') return listModelsOllamaNative(provider, credential, { signal, timeoutMs });

  const link = linkedSignal(signal, timeoutMs);
  try {
    const res = await fetch(`${base}/models`, { headers: buildHeaders(provider, credential, { stream: false }), signal: link.signal });
    const text = await res.text();
    if (!res.ok) throw errorFromResponse({ status: res.status, bodyText: text, headers: res.headers, provider });
    const json = safeJsonParse(text, null);
    const raw = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
    return raw
      .filter((m) => m && (m.id || m.name))
      .map((m) => ({
        id: String(m.id || m.name),
        name: m.name || m.display_name || null,
        context: Number(m.context_length ?? m.context_window ?? m.max_context_length ?? m.max_model_len ?? m.max_input_tokens ?? m.context_size) || null,
        raw: m,
      }));
  } catch (err) {
    throw asProviderError(err, { provider, model: null, timeoutMs, link });
  } finally {
    link.cleanup();
  }
}

/** Validate a credential (and reachability) without starting a chat. */
export async function validateCredential(provider, credential, { signal, timeoutMs = 15_000 } = {}) {
  const started = Date.now();
  try {
    const base = resolveBaseUrl(provider, credential);
    if (provider.id === 'openrouter') {
      // /models is public, so check the key itself against /key.
      const link = linkedSignal(signal, timeoutMs);
      try {
        const res = await fetch(`${base}/key`, { headers: buildHeaders(provider, credential, { stream: false }), signal: link.signal });
        if (res.status !== 404) {
          const text = await res.text();
          if (!res.ok) throw errorFromResponse({ status: res.status, bodyText: text, headers: res.headers, provider });
          const models = await listModels(provider, credential, { signal, timeoutMs });
          return { ok: true, modelCount: models.length, latencyMs: Date.now() - started };
        }
      } finally {
        link.cleanup();
      }
    }
    const models = await listModels(provider, credential, { signal, timeoutMs });
    return { ok: true, modelCount: models.length, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || String(err),
      code: err?.code || 'error',
      status: err?.status ?? null,
      latencyMs: Date.now() - started,
    };
  }
}

/**
 * Fetch live OpenRouter key/usage/quota info (GET /key). Used by `lemurix limits`
 * and the TUI /limits command to show free daily request caps.
 */
export async function fetchOpenRouterKeyInfo(credential, { baseUrl = 'https://openrouter.ai/api/v1', signal, timeoutMs = 12_000 } = {}) {
  const provider = { id: 'openrouter', name: 'OpenRouter', headers: { 'X-Title': 'Lemurix' } };
  if (!credential?.key) {
    throw new ProviderError('OpenRouter is not connected. Run `lemurix login openrouter` first.', { provider: 'openrouter', code: 'auth_error', fallback: false });
  }
  const link = linkedSignal(signal, timeoutMs);
  try {
    let res = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/key`, { headers: buildHeaders(provider, credential, { stream: false }), signal: link.signal });
    if (res.status === 404) res = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/auth/key`, { headers: buildHeaders(provider, credential, { stream: false }), signal: link.signal });
    const text = await res.text();
    if (!res.ok) throw errorFromResponse({ status: res.status, bodyText: text, headers: res.headers, provider });
    const json = safeJsonParse(text, null);
    const d = json?.data || json || {};
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const free = d.free_model_daily_requests && typeof d.free_model_daily_requests === 'object' ? d.free_model_daily_requests : null;
    return {
      isFreeTier: Boolean(d.is_free_tier),
      usage: num(d.usage),
      usageDaily: num(d.usage_daily),
      usageWeekly: num(d.usage_weekly),
      usageMonthly: num(d.usage_monthly),
      limit: d.limit === null || d.limit === undefined ? null : num(d.limit),
      limitRemaining: d.limit_remaining === null || d.limit_remaining === undefined ? null : num(d.limit_remaining),
      limitReset: d.limit_reset || null,
      freeDaily: free
        ? {
            used: num(free.used),
            limit: Number.isFinite(Number(free.limit)) ? Number(free.limit) : null,
            remaining: free.remaining === null || free.remaining === undefined ? null : num(free.remaining),
          }
        : null,
      rateLimit:
        d.rate_limit && typeof d.rate_limit === 'object'
          ? { requests: Number.isFinite(Number(d.rate_limit.requests)) ? Number(d.rate_limit.requests) : null, interval: d.rate_limit.interval || null, note: d.rate_limit.note || null }
          : null,
    };
  } catch (err) {
    throw asProviderError(err, { provider, model: null, timeoutMs, link });
  } finally {
    link.cleanup();
  }
}

function ollamaApiRoot(base) {
  return String(base || '').replace(/\/+$/, '').replace(/\/v1$/, '');
}

/**
 * Native Ollama model list (/api/tags) enriched with true context lengths
 * from /api/show. The OpenAI-compat /v1/models endpoint reports no context,
 * which forced the agent to assume a tiny 8k window and trim aggressively.
 */
async function listModelsOllamaNative(provider, credential, { signal, timeoutMs = 15_000 } = {}) {
  const root = ollamaApiRoot(resolveBaseUrl(provider, credential));
  const link = linkedSignal(signal, timeoutMs);
  let rawModels;
  try {
    const res = await fetch(`${root}/api/tags`, { headers: buildHeaders(provider, credential, { stream: false }), signal: link.signal });
    const text = await res.text();
    if (!res.ok) throw errorFromResponse({ status: res.status, bodyText: text, headers: res.headers, provider });
    const json = safeJsonParse(text, null);
    rawModels = Array.isArray(json?.models) ? json.models : [];
  } catch (err) {
    throw asProviderError(err, { provider, model: null, timeoutMs, link });
  } finally {
    link.cleanup();
  }
  const models = rawModels
    .filter((m) => m && m.name)
    .map((m) => ({ id: String(m.name), name: null, context: null, raw: m }));

  // Best-effort context lengths (bounded, parallel, short per-model timeout).
  await Promise.all(
    models.slice(0, 25).map(async (m) => {
      const showLink = linkedSignal(signal, 2_500);
      try {
        const res = await fetch(`${root}/api/show`, {
          method: 'POST',
          headers: buildHeaders(provider, credential, { stream: false }),
          body: JSON.stringify({ name: m.id }),
          signal: showLink.signal,
        });
        if (!res.ok) return;
        const json = safeJsonParse(await res.text(), null);
        const info = json?.model_info && typeof json.model_info === 'object' ? json.model_info : {};
        const key = Object.keys(info).find((k) => k.endsWith('.context_length') || k === 'context_length');
        const ctx = key ? Number(info[key]) : NaN;
        if (Number.isFinite(ctx) && ctx > 0) m.context = ctx;
      } catch {
        /* context stays unknown; the caller's local default applies */
      } finally {
        showLink.cleanup();
      }
    }),
  );
  return models;
}

/** Convert internal messages to Ollama native chat format. */
export function toOllamaNativeMessages(messages) {
  const out = [];
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    let text = typeof m.content === 'string' ? m.content : '';
    const images = [];
    if (Array.isArray(m.content)) {
      // OpenAI multimodal parts (from toApiMessages) -> Ollama text + base64.
      const texts = [];
      for (const part of m.content) {
        if (part?.type === 'text' && typeof part.text === 'string') texts.push(part.text);
        else if (part?.type === 'image_url') {
          const url = part.image_url?.url || '';
          const comma = url.indexOf(',');
          if (url.startsWith('data:') && comma >= 0) images.push(url.slice(comma + 1));
        }
      }
      text = texts.join('\n');
    }
    if (Array.isArray(m.images)) {
      for (const img of m.images) if (img?.data && !images.includes(img.data)) images.push(img.data);
    }
    const msg = { role: m.role, content: text };
    if (images.length && m.role === 'user') msg.images = images;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      msg.tool_calls = m.tool_calls.map((tc) => {
        let args = tc.function?.arguments ?? {};
        if (typeof args === 'string') {
          try { args = JSON.parse(args); } catch { args = {}; }
        }
        return { function: { name: tc.function?.name || '', arguments: args && typeof args === 'object' ? args : {} } };
      });
    }
    if (m.role === 'tool' && m.tool_call_id) msg.tool_call_id = m.tool_call_id;
    out.push(msg);
  }
  return out;
}

/**
 * Native Ollama chat (/api/chat, NDJSON streaming). Fixes the classic
 * local-agent failures of the OpenAI-compat shim: num_ctx is sized to the
 * actual prompt (no more overflow errors mid-conversation), keep_alive
 * avoids repeated cold model loads between steps, and reasoning models
 * stream their `thinking` field properly.
 */
async function streamChatOllamaNative({ provider, credential, model, messages, tools, temperature, maxTokens, signal, onEvent = () => {}, connectTimeoutMs, modelContext }) {
  const base = resolveBaseUrl(provider, credential);
  const root = ollamaApiRoot(base);
  const isLocal = isLocalProvider(provider, base);
  const headerTimeoutMs = isLocal ? Math.max(connectTimeoutMs || 0, LOCAL_HEADER_TIMEOUT_MS) : connectTimeoutMs || CONNECT_TIMEOUT_MS;
  const idleMs = isLocal ? LOCAL_IDLE_TIMEOUT_MS : CLOUD_IDLE_TIMEOUT_MS;

  const estTokens = estimateTokens(messages || []);
  const cap = Number.isFinite(Number(modelContext)) && Number(modelContext) > 0 ? Number(modelContext) : 131072;
  const wanted = Math.ceil((estTokens + 4096) / 1024) * 1024;
  const numCtx = Math.max(1024, Math.min(cap, Math.max(8192, wanted)));
  const options = { num_ctx: numCtx };
  if (temperature !== undefined && temperature !== null) options.temperature = temperature;
  if (maxTokens) options.num_predict = maxTokens;

  const payload = {
    model,
    messages: toOllamaNativeMessages(messages),
    stream: true,
    options,
    keep_alive: '30m',
  };
  if (Array.isArray(tools) && tools.length) payload.tools = tools;

  let res = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const link = linkedSignal(signal, headerTimeoutMs);
    try {
      res = await fetch(`${root}/api/chat`, {
        method: 'POST',
        headers: buildHeaders(provider, credential, { stream: true }),
        body: JSON.stringify(payload),
        signal: link.signal,
      });
      link.clearTimer();
      res._lemurixLink = link;
      break;
    } catch (err) {
      link.cleanup();
      lastErr = err;
      if (signal?.aborted || isAbortError(err)) throw asProviderError(err, { provider, model, timeoutMs: headerTimeoutMs, link });
      if (isLocal && isConnectionError(err) && attempt < 2) {
        await sleep(300 * (attempt + 1), signal).catch(() => {});
        continue;
      }
      throw asProviderError(err, { provider, model, timeoutMs: headerTimeoutMs, link });
    }
  }
  if (!res) throw asProviderError(lastErr || new Error('request failed'), { provider, model, timeoutMs: headerTimeoutMs, link: null });
  const link = res._lemurixLink;

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    link?.cleanup();
    throw errorFromResponse({ status: res.status, bodyText, headers: res.headers, provider, model });
  }

  const state = { content: '', reasoning: '', toolCalls: new Map(), finishReason: null, usage: null, resolvedModel: null };
  const applyChunk = (json) => {
    if (!json || typeof json !== 'object') return;
    if (typeof json.model === 'string' && json.model) state.resolvedModel = json.model;
    const msg = json.message && typeof json.message === 'object' ? json.message : {};
    const text = typeof msg.content === 'string' ? msg.content : '';
    if (text) {
      state.content += text;
      onEvent({ type: 'text', text });
    }
    const think = typeof msg.thinking === 'string' ? msg.thinking : '';
    if (think) {
      state.reasoning += think;
      onEvent({ type: 'reasoning', text: think });
    }
    if (Array.isArray(msg.tool_calls)) {
      msg.tool_calls.forEach((tc, i) => {
        const fn = tc?.function || {};
        if (!fn.name) return;
        let args = fn.arguments ?? {};
        if (typeof args !== 'string') args = JSON.stringify(args);
        state.toolCalls.set(i, { id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`, type: 'function', function: { name: fn.name, arguments: args || '{}' } });
      });
    }
    if (json.done) {
      if (typeof json.done_reason === 'string' && json.done_reason) state.finishReason = json.done_reason;
      const usage = usageFrom({ prompt_tokens: json.prompt_eval_count, completion_tokens: json.eval_count });
      if (usage) state.usage = usage;
    }
  };

  const idleError = () =>
    new ProviderError(`${provider.name} stopped responding for ${Math.round(idleMs / 1000)}s while generating.`, {
      provider: provider.id, model, code: 'timeout', retryable: false,
    });

  try {
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.body || contentType.includes('application/json')) {
      const text = await res.text();
      const json = safeJsonParse(text, null);
      if (!json) throw new ProviderError(`${provider.name} returned an unreadable response.`, { provider: provider.id, model, code: 'bad_response' });
      applyChunk(json);
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      const iterator = {
        next: async () => {
          const { done, value } = await reader.read();
          if (done) return { done: true, value: undefined };
          buf += decoder.decode(value, { stream: true });
          return { done: false, value: undefined };
        },
      };
      for (;;) {
        const step = await nextWithIdle(iterator, idleMs, idleError);
        if (step.done) break;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const json = safeJsonParse(line, undefined);
          if (json === undefined) continue;
          if (json.error) {
            const perr = errorFromResponse({ status: 502, bodyText: JSON.stringify(json), headers: res.headers, provider, model });
            throw perr;
          }
          applyChunk(json);
          if (json.done) break;
        }
        if (state.finishReason) break;
      }
      try { await reader.cancel(); } catch { /* already finished */ }
    }
  } catch (err) {
    throw asProviderError(err, { provider, model, timeoutMs: 0, link: null });
  } finally {
    link?.cleanup();
  }

  const toolCalls = [...state.toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc)
    .filter((tc) => tc.function?.name);
  let content = state.content;
  if (!toolCalls.length && content) {
    const parsed = parseTextToolCalls(content);
    if (parsed.length) {
      toolCalls.push(...parsed);
      content = '';
    }
  }
  return {
    content,
    reasoning: state.reasoning,
    reasoningDetails: [],
    toolCalls,
    finishReason: state.finishReason === 'stop' && toolCalls.length ? 'tool_calls' : state.finishReason || (toolCalls.length ? 'tool_calls' : 'stop'),
    usage: state.usage,
    resolvedModel: state.resolvedModel || null,
    empty: !content && !toolCalls.length,
  };
}

/**
 * Stream a chat completion. Accumulates text, reasoning and tool calls, and
 * invokes onEvent for incremental display events:
 *   {type:'text', text} | {type:'reasoning', text} | {type:'reset'}
 * Resolves to {content, reasoning, reasoningDetails, toolCalls, finishReason, usage}.
 */
export async function streamChat({
  provider,
  credential,
  model,
  messages,
  tools,
  temperature,
  maxTokens,
  signal,
  onEvent = () => {},
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
  modelContext = null,
}) {
  const base = resolveBaseUrl(provider, credential);
  if (!base) throw new ProviderError(`${provider.name} has no base URL configured.`, { provider: provider.id, model, code: 'config_error', fallback: false });
  if (base.includes('{account_id}')) {
    throw new ProviderError(`${provider.name} needs your Account ID. Run \`lemurix login ${provider.id}\` or set ${provider.accountIdEnv || 'the account id env var'}.`, {
      provider: provider.id,
      model,
      code: 'config_error',
      fallback: false,
    });
  }

  if (provider.native === 'ollama') {
    return streamChatOllamaNative({ provider, credential, model, messages, tools, temperature, maxTokens, signal, onEvent, connectTimeoutMs, modelContext });
  }

  const isLocal = isLocalProvider(provider, base);
  const headerTimeoutMs = isLocal ? Math.max(connectTimeoutMs, LOCAL_HEADER_TIMEOUT_MS) : connectTimeoutMs;
  const idleMs = isLocal ? LOCAL_IDLE_TIMEOUT_MS : CLOUD_IDLE_TIMEOUT_MS;

  const url = `${base}/chat/completions`;
  const basePayload = { model, messages, stream: true };
  if (Array.isArray(tools) && tools.length) {
    basePayload.tools = tools;
    basePayload.tool_choice = 'auto';
  }
  if (maxTokens) basePayload.max_tokens = maxTokens;
  const wantsTemperature = temperature !== undefined && temperature !== null;

  let useStreamOptions = true;
  let useTemperature = wantsTemperature;
  let res = null;
  let link = null;

  for (let attempt = 0; attempt < 4; attempt++) {
    const payload = { ...basePayload };
    if (useTemperature) payload.temperature = temperature;
    if (useStreamOptions) payload.stream_options = { include_usage: true };
    link = linkedSignal(signal, headerTimeoutMs);
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: buildHeaders(provider, credential, { stream: true }),
        body: JSON.stringify(payload),
        signal: link.signal,
      });
    } catch (err) {
      const wasTimeout = link.wasTimedOut();
      link.cleanup();
      // Stale keep-alive sockets and just-starting local servers fail the
      // first attempt with ECONNRESET/ECONNREFUSED before anything was sent.
      // Retry those (locals get the full treatment; cloud only refused,
      // which means the request never reached a server).
      const refused = (err?.cause?.code || err?.code) === 'ECONNREFUSED';
      if (!wasTimeout && !signal?.aborted && !isAbortError(err) && isConnectionError(err) && attempt < 3 && (isLocal || refused)) {
        await sleep(300 * (attempt + 1), signal).catch(() => {});
        continue;
      }
      throw asProviderError(err, { provider, model, timeoutMs: headerTimeoutMs, link });
    }
    link.clearTimer();
    if (res.ok) break;

    const bodyText = await res.text().catch(() => '');
    link.cleanup();
    link = null;
    if (res.status === 400 && attempt < 3) {
      const lower = bodyText.toLowerCase();
      if (useStreamOptions && /stream_options|include_usage/.test(lower)) {
        useStreamOptions = false;
        continue;
      }
      if (useTemperature && /temperature/.test(lower) && /(unsupported|not supported|does not support|only.*default|must be|not allowed|invalid)/.test(lower)) {
        useTemperature = false;
        continue;
      }
    }
    throw errorFromResponse({ status: res.status, bodyText, headers: res.headers, provider, model });
  }

  if (!res || !res.ok) {
    link?.cleanup();
    throw new ProviderError(`${provider.name} request failed.`, { provider: provider.id, model, code: 'http_error' });
  }

  const state = {
    content: '',
    reasoning: '',
    reasoningDetails: [],
    toolCalls: new Map(),
    finishReason: null,
    usage: null,
    sawData: false,
    // Some routers (OpenRouter) report which upstream model actually answered.
    resolvedModel: null,
  };

  const applyToolCallDelta = (tc, fallbackIndex = 0) => {
    if (!tc) return;
    const index = Number.isInteger(tc.index) ? tc.index : fallbackIndex;
    let acc = state.toolCalls.get(index);
    if (!acc) {
      acc = { id: '', type: 'function', function: { name: '', arguments: '' } };
      state.toolCalls.set(index, acc);
    }
    if (tc.id && !acc.id) acc.id = tc.id;
    const fn = tc.function || {};
    if (fn.name) {
      if (!acc.function.name) acc.function.name = fn.name;
      else if (!acc.function.name.endsWith(fn.name)) acc.function.name += fn.name;
    }
    if (fn.arguments !== undefined && fn.arguments !== null) {
      acc.function.arguments += typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments);
    }
  };

  const applyDelta = (delta) => {
    if (!delta || typeof delta !== 'object') return;
    const text = contentToText(delta.content);
    if (text) {
      state.content += text;
      onEvent({ type: 'text', text });
    }
    const rText = reasoningTextFromDelta(delta);
    if (Array.isArray(delta.reasoning_details)) {
      state.reasoningDetails.push(...delta.reasoning_details);
    }
    if (rText) {
      state.reasoning += rText;
      onEvent({ type: 'reasoning', text: rText });
    }
    if (Array.isArray(delta.tool_calls)) {
      delta.tool_calls.forEach((tc, i) => applyToolCallDelta(tc, i));
    }
    if (delta.function_call) {
      applyToolCallDelta({ index: 0, id: delta.function_call.id, function: delta.function_call }, 0);
    }
  };

  const applyFinish = (choice) => {
    if (!choice) return;
    if (choice.finish_reason) state.finishReason = choice.finish_reason;
    const msg = choice.message;
    if (msg && typeof msg === 'object') {
      const text = contentToText(msg.content);
      if (text && !state.content) {
        state.content = text;
        onEvent({ type: 'text', text });
      }
      const rText = reasoningTextFromDelta(msg);
      if (rText && !state.reasoning) {
        state.reasoning = rText;
        onEvent({ type: 'reasoning', text: rText });
      }
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const fn = tc.function || {};
          const idx = Number.isInteger(tc.index) ? tc.index : Math.max(-1, ...state.toolCalls.keys()) + 1;
          state.toolCalls.set(idx, {
            id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`,
            type: 'function',
            function: { name: fn.name || '', arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}) },
          });
        }
      }
    }
  };

  try {
    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    if (!res.body || (!contentType.includes('text/event-stream') && contentType.includes('application/json'))) {
      // Non-streaming JSON response (some gateways ignore stream:true).
      const text = await withIdleTimeout(res.text(), idleMs, () =>
        new ProviderError(`${provider.name} stopped responding for ${Math.round(idleMs / 1000)}s while generating.`, { provider: provider.id, model, code: 'timeout' }),
      );
      const json = safeJsonParse(text, null);
      if (!json) throw new ProviderError(`${provider.name} returned an unreadable response.`, { provider: provider.id, model, code: 'bad_response' });
      state.sawData = true;
      if (typeof json.model === 'string' && json.model) state.resolvedModel = json.model;
      const choice = json.choices?.[0];
      if (choice) {
        applyFinish(choice);
        if (choice.delta) applyDelta(choice.delta);
      }
      state.usage = usageFrom(json.usage) || state.usage;
    } else {
      const sse = readSSE(res.body)[Symbol.asyncIterator]();
      for (;;) {
        const step = await nextWithIdle(sse, idleMs, () =>
          new ProviderError(`${provider.name} stopped responding for ${Math.round(idleMs / 1000)}s while generating.`, { provider: provider.id, model, code: 'timeout' }),
        );
        if (step.done) break;
        const evt = step.value;
        const data = evt.data;
        if (data === '[DONE]') break;
        if (!data || !data.trim()) continue;
        const json = safeJsonParse(data, undefined);
        if (json === undefined) continue; // tolerate keep-alives/non-JSON noise
        state.sawData = true;
        if (typeof json.model === 'string' && json.model) state.resolvedModel = json.model;
        if (json.error) {
          const rawStatus = Number(json.error.status ?? json.error.code);
          const errorText = `${json.error.type || ''} ${json.error.code || ''}`.toLowerCase();
          const httpStatus =
            Number.isFinite(rawStatus) && rawStatus >= 400 && rawStatus < 600
              ? rawStatus
              : /rate.?limit|too many requests/.test(errorText)
                ? 429
                : /auth|unauthorized|forbidden/.test(errorText)
                  ? 401
                  : /invalid|bad request/.test(errorText)
                    ? 400
                    : 502;
          const perr = errorFromResponse({ status: httpStatus, bodyText: JSON.stringify(json), headers: res.headers, provider, model });
          perr.retryable = httpStatus === 429 || httpStatus >= 500;
          throw perr;
        }
        const usage = usageFrom(json.usage) || usageFrom(json.x_groq?.usage) || usageFrom(json.choices?.[0]?.usage);
        if (usage) state.usage = usage;
        const choice = json.choices?.[0];
        if (choice) {
          if (choice.delta) applyDelta(choice.delta);
          else if (choice.message) applyFinish(choice);
          if (choice.finish_reason) state.finishReason = choice.finish_reason;
        }
      }
    }
  } catch (err) {
    throw asProviderError(err, { provider, model, timeoutMs: 0, link: null });
  } finally {
    link?.cleanup();
  }

  let toolCalls = [...state.toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc)
    .filter((tc) => tc.function?.name)
    .map((tc) => ({
      id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`,
      type: 'function',
      function: { name: tc.function.name, arguments: tc.function.arguments || '{}' },
    }));

  // Fallback: some local models emit tool calls as text/JSON instead of
  // structured tool_calls (common with Ollama OpenAI-compat).
  let content = state.content;
  if (!toolCalls.length && content) {
    const parsed = parseTextToolCalls(content);
    if (parsed.length) {
      toolCalls = parsed;
      content = '';
    }
  }

  return {
    content,
    reasoning: state.reasoning,
    reasoningDetails: state.reasoningDetails,
    toolCalls,
    finishReason: state.finishReason || (toolCalls.length ? 'tool_calls' : 'stop'),
    usage: state.usage,
    resolvedModel: state.resolvedModel || null,
    empty: !content && !toolCalls.length,
  };
}

export { normalizeToolCalls, usageFrom, contentToText };
