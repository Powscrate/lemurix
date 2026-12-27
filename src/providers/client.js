import crypto from 'node:crypto';
import { resolveBaseUrl } from './registry.js';
import { ProviderError, abortProviderError, errorFromResponse, networkError } from './errors.js';
import { readSSE } from '../util/sse.js';
import { isAbortError, redactSecrets, safeJsonParse, truncate } from '../util/misc.js';

const CONNECT_TIMEOUT_MS = 30_000;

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

  for (let attempt = 0; attempt < 3; attempt++) {
    const payload = { ...basePayload };
    if (useTemperature) payload.temperature = temperature;
    if (useStreamOptions) payload.stream_options = { include_usage: true };
    link = linkedSignal(signal, connectTimeoutMs);
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: buildHeaders(provider, credential, { stream: true }),
        body: JSON.stringify(payload),
        signal: link.signal,
      });
    } catch (err) {
      link.cleanup();
      throw asProviderError(err, { provider, model, timeoutMs: connectTimeoutMs, link });
    }
    link.clearTimer();
    if (res.ok) break;

    const bodyText = await res.text().catch(() => '');
    link.cleanup();
    link = null;
    if (res.status === 400 && attempt < 2) {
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
      const text = await res.text();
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
      for await (const evt of readSSE(res.body)) {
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
