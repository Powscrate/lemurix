import { resolveCandidates, candidateCredentialLabel } from '../providers/router.js';
import { modelSupportsVision } from '../providers/registry.js';
import { recordCredentialFailure, recordCredentialSuccess } from '../auth.js';
import { getCatalog } from '../providers/catalog.js';
import { streamChat } from '../providers/client.js';
import { ProviderError, isAbort } from '../providers/errors.js';
import { buildSystemPrompt } from './prompt.js';
import { toApiMessages, trimMessages } from './context.js';
import { getToolSchemas, executeTool, summarizeToolCall, TOOLS } from '../tools/index.js';
import { runHooks } from './hooks.js';
import { drainCompletedNotifications } from '../tools/background.js';
import { PermissionManager } from '../permissions.js';
import { makeTitle, emptyUsage } from '../session.js';
import { recordModelSuccess, recordModelFailure, healthCooldowns } from '../health.js';
import { estimateTokens, sleep, truncate } from '../util/misc.js';

function addUsage(target, u) {
  target.requests = (target.requests || 0) + 1;
  target.promptTokens = (target.promptTokens || 0) + (u.promptTokens || 0);
  target.completionTokens = (target.completionTokens || 0) + (u.completionTokens || 0);
  target.totalTokens = (target.totalTokens || 0) + (u.totalTokens || u.promptTokens + u.completionTokens || 0);
  target.cachedTokens = (target.cachedTokens || 0) + (u.cachedTokens || 0);
}

function parseToolArgs(raw) {
  try {
    let s = String(raw ?? '').trim();
    if (!s) return {};
    const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fence) s = fence[1];
    let v = JSON.parse(s);
    if (typeof v === 'string') {
      try {
        v = JSON.parse(v);
      } catch {
        /* keep original string so the error below is accurate */
      }
    }
    if (v === null) return {};
    if (typeof v !== 'object' || Array.isArray(v)) throw new Error('expected a JSON object');
    return v;
  } catch (err) {
    throw new Error(`arguments are not valid JSON (${err.message})`);
  }
}

const COMPACT_META_KEYS = [
  'kind',
  'additions',
  'deletions',
  'created',
  'replacements',
  'lines',
  'totalLines',
  'offset',
  'end',
  'truncated',
  'matches',
  'files',
  'count',
  'entries',
  'exitCode',
  'signal',
  'timedOut',
  'aborted',
  'durationMs',
  'path',
  'rel',
  'command',
  'cwd',
  'status',
  'unchanged',
  'trimmedForContext',
];

function compactToolMeta(meta) {
  const out = {};
  if (!meta) return out;
  for (const k of COMPACT_META_KEYS) if (meta[k] !== undefined) out[k] = meta[k];
  return out;
}

function describeUnavailable(notes) {
  const n = notes?.[0];
  if (n?.type === 'unconfigured') return `${n.providerId} isn't connected (${n.reason}). Run \`lemurix login ${n.providerId}\` to add a key, or \`lemurix providers\` to see your options.`;
  if (n?.type === 'unknown_provider') return `Unknown provider "${n.providerId}". Run \`lemurix providers\` to see available providers, or set a model like "groq/openai/gpt-oss-120b".`;
  if (n?.type === 'unknown_model') return `No configured provider offers the model "${n.model}". Run \`lemurix models --all\` to see available models.`;
  if (n?.type === 'tools_unsupported') return `Model "${n.spec}" does not support tool calling. Lemurix only uses tool-capable models — pick another with Ctrl+G / /model.`;
  return 'No AI provider is configured yet. Connect a free provider with `lemurix login openrouter`, `lemurix login groq` or `lemurix login gemini` (or start Ollama locally) and try again.';
}

const SUBAGENT_TOOLS = ['read_file', 'list_dir', 'glob', 'grep'];

/**
 * Run a read-only exploration subagent in a throwaway session and return its
 * final written answer. Defined as a hoisted function declaration that closes
 * over nothing; runAgent passes everything it needs via `env`.
 */
async function runSubAgent({ prompt, maxSteps, onProgress, env }) {
  const childSession = {
    version: 1,
    id: `${env.sessionId}:sub`,
    title: 'Subagent exploration',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    cwd: env.cwd,
    model: env.requestedSpec,
    mode: 'plan',
    messages: [],
    usage: emptyUsage(),
    modelCooldowns: {},
  };
  const childPermissions = new PermissionManager({
    cwd: env.cwd,
    mode: 'plan',
    extraRoots: env.extraRoots || [],
  });
  let toolCalls = 0;
  const childPrompt = [
    'You are a focused exploration subagent. Investigate the workspace and answer the brief below with concrete evidence (file paths, symbols, line references). You are strictly read-only: use read_file, list_dir, glob and grep only.',
    '',
    `Brief: ${prompt}`,
    '',
    'Return a concise summary that another agent can act on without re-reading everything. Do not ask questions.',
  ].join('\n');
  const res = await runAgent({
    prompt: childPrompt,
    session: childSession,
    store: null,
    config: env.config,
    includeInstructions: env.includeInstructions !== false,
    permissions: childPermissions,
    workspace: env.cwd,
    emit: (ev) => {
      if (ev.type === 'tool_start') {
        toolCalls += 1;
        onProgress?.(`  · ${ev.summary || ev.name}\n`);
      } else if (ev.type === 'error') {
        onProgress?.(`  · subagent error: ${ev.message}\n`);
      }
    },
    signal: env.signal,
    modelSpec: env.requestedSpec,
    maxSteps,
    catalog: env.catalog,
    refreshCatalog: false,
    allowedTools: SUBAGENT_TOOLS,
    _subagentDepth: 1,
  });
  const lastAssistant = [...childSession.messages].reverse().find((m) => m?.role === 'assistant');
  const answer = typeof lastAssistant?.content === 'string' ? lastAssistant.content.trim() : '';
  const stepsNote = `(${toolCalls} subagent tool call${toolCalls === 1 ? '' : 's'}${res.finishReason !== 'complete' ? `, ended: ${res.finishReason}` : ''})`;
  return [`Subagent summary ${stepsNote}:`, answer || '(subagent produced no text answer — see progress above)'].join('\n');
}

function moveFirst(list, spec, credentialId = null) {
  let idx = list.findIndex((c) => c.spec === spec && (!credentialId || c.credential?.credentialId === credentialId));
  if (idx < 0 && credentialId) idx = list.findIndex((c) => c.spec === spec);
  if (idx <= 0) return list;
  return [list[idx], ...list.slice(0, idx), ...list.slice(idx + 1)];
}

// Short cooldowns so `auto` / fallback learns from failures within a session.
// Only model-specific failures are recorded; provider-wide problems (auth,
// billing, outages) are not, since switching models on that provider won't help.
const COOLDOWN_MS = {
  rate_limited: 5 * 60_000,
  tier_not_allowed: 24 * 60 * 60_000,
  model_not_found: 24 * 60 * 60_000,
  tools_unsupported: 24 * 60 * 60_000,
};

function recordCooldown(session, candidate, err) {
  const ms = COOLDOWN_MS[err?.code];
  if (!ms || !candidate?.spec) return;
  // Local 404 = "not pulled yet" / server starting. Cooling the model down
  // for 24h made Ollama appear broken until the next day; never do that.
  if (err.code === 'model_not_found' && (candidate.provider?.local || candidate.provider?.tier === 'local')) return;
  const now = Date.now();
  if (!session.modelCooldowns || typeof session.modelCooldowns !== 'object') session.modelCooldowns = {};
  for (const [spec, until] of Object.entries(session.modelCooldowns)) {
    if (typeof until !== 'number' || until <= now) delete session.modelCooldowns[spec];
  }
  // OpenRouter upstream 429s are per-model; give them a shorter cooldown.
  const upstream = /rate[- ]?limited upstream|temporarily rate-limit/i.test(err?.detail || err?.message || '');
  // With a key pool, a rate limit belongs to the key first: the next key for
  // the same model should be tried before cooling the model for everybody.
  const key = err.code === 'rate_limited' && candidate.rotationKey && candidate.rotationKey !== candidate.spec ? candidate.rotationKey : candidate.spec;
  session.modelCooldowns[key] = now + (err.code === 'rate_limited' && upstream ? Math.min(ms, 3 * 60_000) : ms);
}

function clearCooldown(session, spec, rotationKey = null) {
  if (!session.modelCooldowns) return;
  if (spec) delete session.modelCooldowns[spec];
  if (rotationKey) delete session.modelCooldowns[rotationKey];
}

function isCooling(session, spec, rotationKey = null) {
  const now = Date.now();
  if (rotationKey && typeof session.modelCooldowns?.[rotationKey] === 'number' && session.modelCooldowns[rotationKey] > now) return true;
  const until = session.modelCooldowns?.[spec];
  return typeof until === 'number' && until > now;
}

function pickOrderedCandidates(baseCandidates, activeSpec, session, activeCredentialId = null) {
  let pool = baseCandidates.filter((c) => {
    const active = c.spec === activeSpec && (!activeCredentialId || c.credential?.credentialId === activeCredentialId);
    return active || !isCooling(session, c.spec, c.rotationKey);
  });
  if (!pool.length) pool = baseCandidates.slice();
  return activeSpec ? moveFirst(pool, activeSpec, activeCredentialId) : pool;
}

/**
 * Run one user turn of the coding agent.
 *
 * Events emitted via `emit`:
 *   notice, request_start, request_reset, text_delta, reasoning_delta,
 *   request_end, assistant_done, tool_start, tool_output, tool_end, error, done
 */
export async function runAgent({
  prompt = null,
  displayText = null,
  images = null,
  session,
  store = null,
  config,
  permissions,
  workspace,
  emit = () => {},
  signal,
  catalog = null,
  refreshCatalog = false,
  modelSpec = null,
  temperature,
  maxSteps,
  includeInstructions = true,
  mcp = null,
  stream: _stream = true,
  allowedTools = null,
  _subagentDepth = 0,
}) {
  const cwd = workspace || session.cwd || process.cwd();
  const requestedSpec = modelSpec || config.model || 'auto';
  const temp = temperature !== undefined ? temperature : config.temperature;
  const max = Math.max(1, Number(maxSteps || config.maxSteps || 40));

  if (typeof prompt === 'string' && prompt.length) {
    if (!session.title || session.title === 'New session') session.title = makeTitle(prompt);
    const userMsg = { role: 'user', content: prompt, at: Date.now() };
    if (Array.isArray(images) && images.length) {
      userMsg.images = images.filter((i) => i?.data).map((i) => ({ path: i.path || '', mediaType: i.mediaType || 'image/png', data: i.data }));
    }
    // Hidden prompts (e.g. /init) keep a short display label for transcript replay/retry.
    if (displayText && displayText !== prompt) userMsg.displayText = displayText;
    session.messages.push(userMsg);
    session.model = requestedSpec;
    store?.save(session);
  }

  const finish = (reason, extra = {}) => {
    const payload = { type: 'done', reason, spec: activeSpec || requestedSpec, usage: turnUsage, ...extra };
    emit(payload);
    return { ok: reason !== 'error' && reason !== 'cancelled', finishReason: reason, usage: turnUsage, spec: activeSpec || requestedSpec, ...extra };
  };

  const turnUsage = emptyUsage();
  let activeSpec = null;
  let activeCredentialId = null;
  let finishReason = 'complete';
  let completed = false;
  let lastError = null;

  if (signal?.aborted) return finish('cancelled');

  let cat = catalog;
  try {
    if (!cat) cat = await getCatalog(config, { refresh: refreshCatalog, signal });
  } catch (err) {
    if (signal?.aborted || isAbort(err)) return finish('cancelled');
    const message = `Could not load provider catalogs: ${err?.message || err}`;
    emit({ type: 'error', message, code: 'catalog_error' });
    return finish('error', { error: message });
  }

  let resolved;
  try {
    // Session cooldowns override the cross-session health cache.
    const avoid = { ...healthCooldowns(), ...(session.modelCooldowns && typeof session.modelCooldowns === 'object' ? session.modelCooldowns : {}) };
    resolved = await resolveCandidates(config, {
      spec: requestedSpec,
      catalog: cat,
      signal,
      avoid: Object.keys(avoid).length ? avoid : null,
    });
  } catch (err) {
    const message = `Could not resolve a model: ${err?.message || err}`;
    emit({ type: 'error', message, code: 'router_error' });
    return finish('error', { error: message });
  }

  let baseCandidates = resolved.candidates;
  if (!baseCandidates.length) {
    const message = describeUnavailable(resolved.notes);
    emit({ type: 'error', message, code: 'no_provider' });
    return finish('error', { error: message });
  }
  // Attached images need a vision-capable model: prefer capable candidates,
  // and say so plainly instead of failing every request with a 400.
  const lastUser = [...session.messages].reverse().find((m) => m?.role === 'user');
  if (Array.isArray(lastUser?.images) && lastUser.images.length) {
    const visionCandidates = baseCandidates.filter((c) => modelSupportsVision(c.provider, c.modelMeta || { id: c.model }));
    if (!visionCandidates.length) {
      const message = `This prompt includes ${lastUser.images.length} image${lastUser.images.length === 1 ? '' : 's'}, but none of your connected models can see images. Connect a vision model (e.g. the free Gemini tier, or a GPT-4o/5-class model via OpenRouter), pick one with /model, or remove the @image mention.`;
      emit({ type: 'error', message, code: 'vision_unsupported' });
      return finish('error', { error: message });
    }
    if (visionCandidates.length < baseCandidates.length && requestedSpec === 'auto') {
      emit({ type: 'notice', level: 'info', message: `Image${lastUser.images.length === 1 ? '' : 's'} attached — using a vision-capable model (${visionCandidates[0].spec}).` });
    }
    baseCandidates = visionCandidates;
  }
  // If the user explicitly asked for something unavailable but failover found
  // another provider, tell them once.
  if (resolved.notes.length) {
    const note = resolved.notes[0];
    if (note.type === 'unconfigured') emit({ type: 'notice', level: 'warn', message: `${note.providerId} isn't connected — using ${baseCandidates[0].spec} instead.` });
    else if (note.type === 'unknown_provider') emit({ type: 'notice', level: 'warn', message: `Unknown provider "${note.providerId}" — using ${baseCandidates[0].spec} instead.` });
    else if (note.type === 'unknown_model') emit({ type: 'notice', level: 'warn', message: `Model "${note.model}" not found — using ${baseCandidates[0].spec} instead.` });
  }

  let systemPrompt = buildSystemPrompt({ cwd, mode: permissions.mode, modelSpec: requestedSpec, includeInstructions });
  if (Array.isArray(config?.hooks?.onSend) && config.hooks.onSend.length && prompt) {
    const hookRes = await runHooks(config.hooks.onSend, { event: 'onSend', cwd, mode: permissions.mode, prompt: String(prompt).slice(0, 1000) }, { signal });
    if (hookRes.code !== 0) {
      emit({ type: 'notice', level: 'warn', message: `onSend hook failed (exit ${hookRes.code}): ${truncate(hookRes.output || hookRes.reason || 'no output', 240)}` });
    }
  }
  if (session.summary) {
    systemPrompt += `\n\n# Earlier conversation summary\nThe conversation so far was compacted into this summary. Use it as context and continue seamlessly:\n\n${session.summary}`;
  }
  const toolSchemas = [...getToolSchemas(allowedTools), ...(mcp && !allowedTools ? mcp.schemas() : [])];

  const emitBackgroundNotices = () => {
    for (const t of drainCompletedNotifications()) {
      emit({
        type: 'notice',
        level: t.status === 'done' ? 'info' : 'warn',
        message: `Background task #${t.id} ${t.status}${t.exitCode !== null && t.exitCode !== undefined ? ` (exit ${t.exitCode})` : ''}: ${truncate(t.command, 80)} — check with background_status.`,
      });
    }
  };

  for (let step = 0; step < max; step++) {
    emitBackgroundNotices();
    if (signal?.aborted) {
      finishReason = 'cancelled';
      break;
    }

    const ordered = pickOrderedCandidates(baseCandidates, activeSpec, session, activeCredentialId);
    let success = null;
    let stepFailed = null;
    let cancelled = false;
    let retryCount = 0;

    for (let ci = 0; ci < ordered.length; ci++) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const cand = ordered[ci];
      // Local models (Ollama/LM Studio) often run with a small default
      // num_ctx (e.g. 4096/8192). Assume a conservative window when unknown so
      // we don't overflow the model with system+tools+history.
      const ctxLimit = Number(cand.modelMeta?.context) || Number(cand.provider.defaultContext) || (cand.provider.local ? 8192 : 96_000);
      const reserve = Math.min(8192, Math.max(2048, Math.floor(ctxLimit * 0.12)));
      const systemTokens = estimateTokens(systemPrompt);
      const toolTokens = estimateTokens(toolSchemas);
      const budget = Math.max(2000, ctxLimit - reserve - systemTokens - toolTokens - 600);
      const trimmed = trimMessages(session.messages, { budgetTokens: budget });
      let sys = systemPrompt;
      if (trimmed.trimmed) {
        sys += `\n\n# Conversation note\nSome earlier messages or tool outputs were trimmed to fit this model's context window. If you need details from earlier work, re-read files or ask the user.`;
      }
      const apiMessages = [{ role: 'system', content: sys }, ...toApiMessages(trimmed.messages, cand.provider)];

      const isFallback = ci > 0 || (activeSpec && cand.spec !== activeSpec && cand.spec !== requestedSpec);
      emit({
        type: 'request_start',
        providerId: cand.provider.id,
        providerName: cand.providerName,
        model: cand.model,
        spec: cand.spec,
        credentialId: cand.credential?.credentialId || null,
        keyLabel: candidateCredentialLabel(cand) || null,
        keyIndex: cand.credential?.keyIndex || null,
        keyCount: cand.credential?.keyCount || 1,
        step,
        attempt: ci,
        isFallback: Boolean(isFallback),
      });

      const started = Date.now();
      let streamedAny = false;
      try {
        const res = await streamChat({
          provider: cand.provider,
          credential: cand.credential,
          model: cand.model,
          messages: apiMessages,
          tools: toolSchemas,
          temperature: temp,
          modelContext: cand.modelMeta?.context || null,
          signal,
          onEvent: (ev) => {
            if (ev.type === 'text' && ev.text) {
              streamedAny = true;
              emit({ type: 'text_delta', delta: ev.text, spec: cand.spec });
            } else if (ev.type === 'reasoning' && ev.text) {
              streamedAny = true;
              emit({ type: 'reasoning_delta', delta: ev.text, spec: cand.spec });
            }
          },
        });
        success = { cand, res, apiMessages, started };
        break;
      } catch (err) {
        const durationMs = Date.now() - started;
        if (signal?.aborted || isAbort(err)) {
          cancelled = true;
          emit({ type: 'request_reset', reason: 'Cancelled' });
          emit({ type: 'notice', level: 'info', message: 'Cancelled.' });
          break;
        }
        const pe =
          err instanceof ProviderError
            ? err
            : new ProviderError(err?.message || String(err), { provider: cand.provider.id, model: cand.model, code: 'internal_error', fallback: true });
        pe.durationMs = durationMs;
        recordCooldown(session, cand, pe);
        const multipleKeys = (cand.credential?.keyCount || 1) > 1;
        recordModelFailure(cand.spec, pe, { credentialId: multipleKeys ? cand.credential?.credentialId : null, local: Boolean(cand.provider?.local) });
        recordCredentialFailure(cand.provider, cand.credential, pe);
        const hasMore = ci < ordered.length - 1;
        if (hasMore && pe.fallback !== false && !streamedAny) {
          const next = ordered[ci + 1];
          emit({ type: 'request_reset', reason: pe.message });
          const cleanMsg = pe.message.endsWith('.') ? pe.message.slice(0, -1) : pe.message;
          const nextKey = candidateCredentialLabel(next);
          emit({ type: 'notice', level: 'warn', message: `${truncate(cleanMsg, 110)} — switching to ${next.spec}${nextKey ? ` (${nextKey})` : ''}` });
          continue;
        }
        // Last candidate: retry transient errors once or twice if nothing streamed yet.
        if (!hasMore && pe.retryable && !streamedAny && retryCount < 2 && (pe.retryAfter == null || pe.retryAfter <= 5)) {
          retryCount++;
          const waitMs = pe.retryAfter != null ? Math.min(3000, Math.max(150, pe.retryAfter * 1000)) : 650 * retryCount;
          emit({ type: 'request_reset', reason: pe.message });
          const cleanMsg = pe.message.endsWith('.') ? pe.message.slice(0, -1) : pe.message;
          emit({ type: 'notice', level: 'warn', message: `${truncate(cleanMsg, 110)} — retrying in ${(waitMs / 1000).toFixed(1)}s` });
          try {
            await sleep(waitMs, signal);
          } catch {
            cancelled = true;
            emit({ type: 'notice', level: 'info', message: 'Cancelled.' });
            break;
          }
          ci--; // retry the same candidate
          continue;
        }
        emit({ type: 'request_reset', reason: pe.message });
        stepFailed = pe;
        break;
      }
    }

    if (cancelled) {
      finishReason = 'cancelled';
      break;
    }
    if (!success) {
      const pe = stepFailed || new ProviderError('The request failed.', { code: 'unknown_error' });
      lastError = pe;
      let hint = '';
      if (pe.code === 'auth_error') hint = ` Hint: run \`lemurix login ${pe.provider || '<provider>'}\` to update the key, or \`lemurix models\` to pick another provider.`;
      else if (pe.code === 'payment_required') hint = ' Hint: this account has no usable API budget — add billing with the provider, or connect a free provider (`lemurix login openrouter`, `groq` or `gemini`) and switch with /model or /model auto.';
      else if (pe.code === 'tier_not_allowed') hint = ' Hint: your plan does not include this model. Pick another with /model (or /model auto), or use a free provider such as OpenRouter, Groq, Gemini or Ollama.';
      else if (pe.code === 'forbidden') hint = ' Hint: the provider refused the request; check your key/account permissions or choose another provider/model with /model.';
      else if (pe.code === 'model_not_found') hint = pe.provider === 'ollama' && pe.model ? ` Hint: pull it first with \`ollama pull ${pe.model}\`, or pick another local model with /model.` : ' Hint: pick another model with /model; the provider may have retired this one.';
      else if (pe.code === 'rate_limited') hint = ' Hint: wait a moment, add another free provider with `lemurix login`, or pick a different model with /model.';
      const message = `${pe.message}${hint}`;
      emit({ type: 'error', message, code: pe.code || 'provider_error', provider: pe.provider, model: pe.model });
      return finish('error', { error: message });
    }

    const { cand, res, apiMessages, started } = success;
    activeSpec = cand.spec;
    activeCredentialId = cand.credential?.credentialId || null;
    clearCooldown(session, cand.spec, cand.rotationKey);
    // Routers such as openrouter/free report which upstream model answered.
    const routedModel = res.resolvedModel && res.resolvedModel !== cand.model ? res.resolvedModel : null;
    const durationMs = Date.now() - started;
    const multipleKeys = (cand.credential?.keyCount || 1) > 1;
    recordCredentialSuccess(cand.provider, cand.credential);
    recordModelSuccess(cand.spec, { latencyMs: durationMs, credentialId: multipleKeys ? cand.credential?.credentialId : null });
    const estimated = !res.usage;
    const promptTokens = res.usage?.promptTokens ?? estimateTokens(apiMessages) + estimateTokens(toolSchemas);
    const completionTokens =
      res.usage?.completionTokens ??
      estimateTokens(res.content || '') + estimateTokens(res.reasoning || '') + estimateTokens(res.toolCalls.map((t) => t.function.arguments).join(''));
    const usage = {
      promptTokens,
      completionTokens,
      totalTokens: res.usage?.totalTokens || promptTokens + completionTokens,
      cachedTokens: res.usage?.cachedTokens || 0,
      estimated,
    };
    addUsage(turnUsage, usage);
    addUsage(session.usage, usage);
    turnUsage.estimated = turnUsage.estimated || estimated;

    const assistantMsg = {
      role: 'assistant',
      content: res.content || '',
      at: Date.now(),
      model: cand.spec,
      provider: cand.provider.id,
      usage,
      durationMs,
    };
    if ((cand.credential?.keyCount || 1) > 1) {
      assistantMsg.credentialId = cand.credential.credentialId;
      assistantMsg.keyLabel = cand.credential.label || `Key ${cand.credential.keyIndex}`;
    }
    if (res.reasoning) assistantMsg.reasoning = truncate(res.reasoning, 30_000);
    if (Array.isArray(res.reasoningDetails) && res.reasoningDetails.length) assistantMsg.reasoning_details = res.reasoningDetails;
    if (routedModel) assistantMsg.routedModel = routedModel;
    if (res.toolCalls.length) assistantMsg.tool_calls = res.toolCalls;

    session.messages.push(assistantMsg);
    session.model = requestedSpec;
    session.lastUsedSpec = cand.spec;
    store?.save(session);

    emit({
      type: 'request_end',
      spec: cand.spec,
      providerId: cand.provider.id,
      model: cand.model,
      credentialId: cand.credential?.credentialId || null,
      keyLabel: candidateCredentialLabel(cand) || null,
      usage,
      finishReason: res.finishReason,
      durationMs,
      estimated,
      // Only set when a router actually answered through a different model.
      resolvedModel: routedModel,
    });
    emit({ type: 'assistant_done', message: assistantMsg });

    if (!res.toolCalls.length) {
      if (res.empty) emit({ type: 'notice', level: 'warn', message: 'The model returned an empty response. Try again, switch models with /model, or add another provider.' });
      completed = true;
      finishReason = 'complete';
      break;
    }

    // Execute tool calls sequentially, preserving history validity on cancel.
    let cancelledDuringTools = false;
    for (let ti = 0; ti < res.toolCalls.length; ti++) {
      const tc = res.toolCalls[ti];
      const name = tc.function?.name || '';
      const rawArgs = tc.function?.arguments || '{}';
      let args = {};
      let parseError = null;
      try {
        args = parseToolArgs(rawArgs);
      } catch (err) {
        parseError = err.message;
      }
      const summary = TOOLS[name] ? summarizeToolCall(name, args) : truncate(rawArgs, 80);
      emit({ type: 'tool_start', id: tc.id, name, args, rawArguments: rawArgs, summary, parseError });

      const t0 = Date.now();
      let result;
      if (parseError) {
        result = { ok: false, isError: true, content: `Error: could not parse tool arguments: ${parseError}. Received: ${truncate(rawArgs, 240)}`, meta: {} };
      } else if (signal?.aborted) {
        result = { ok: false, isError: true, content: 'Error: Cancelled by user.', meta: {} };
      } else {
        const hookCfg = config?.hooks && typeof config.hooks === 'object' ? config.hooks : null;
        let hookBlocked = null;
        if (Array.isArray(hookCfg?.preTool) && hookCfg.preTool.length) {
          const pre = await runHooks(hookCfg.preTool, { event: 'preTool', tool: name, args, cwd, mode: permissions.mode }, { signal });
          if (pre.blocked) hookBlocked = { ok: false, isError: true, content: `Error: blocked by a pre-tool hook: ${pre.reason}`, meta: {} };
        }
        if (hookBlocked) {
          result = hookBlocked;
        } else {
          result = await executeTool(name, args, {
            cwd,
            extraRoots: permissions.extraRoots,
            permissions,
            signal,
            session,
            config,
            mcp,
            onToolOutput: ({ stream, text }) => emit({ type: 'tool_output', id: tc.id, stream, text }),
            runSubagent: _subagentDepth === 0 ? ({ prompt, maxSteps: subMax, onProgress }) => runSubAgent({
              prompt, maxSteps: subMax, onProgress,
              env: { cwd, config, signal, catalog: cat, requestedSpec, sessionId: session.id, extraRoots: permissions.extraRoots, includeInstructions },
            }) : undefined,
          });
          if (Array.isArray(hookCfg?.postTool) && hookCfg.postTool.length && result && !signal?.aborted) {
            const post = await runHooks(hookCfg.postTool, { event: 'postTool', tool: name, args, cwd, mode: permissions.mode, isError: Boolean(result.isError), content: truncate(String(result.content || ''), 2000) }, { signal });
            if (post.output) result = { ...result, content: `${result.content || ''}\n[hook] ${post.output}` };
          }
        }
      }
      const toolDuration = Date.now() - t0;

      emit({
        type: 'tool_end',
        id: tc.id,
        name,
        ok: Boolean(result.ok),
        isError: Boolean(result.isError),
        denied: Boolean(result.denied),
        content: result.content,
        meta: result.meta || {},
        durationMs: toolDuration,
      });

      session.messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        name,
        content: result.content,
        at: Date.now(),
        ok: Boolean(result.ok),
        isError: Boolean(result.isError),
        denied: Boolean(result.denied),
        meta: { ...compactToolMeta(result.meta), durationMs: toolDuration },
      });
      store?.save(session);

      if (signal?.aborted) {
        // Fill in skipped tool results so the transcript remains a valid chat history.
        for (let k = ti + 1; k < res.toolCalls.length; k++) {
          const rtc = res.toolCalls[k];
          emit({ type: 'tool_start', id: rtc.id, name: rtc.function?.name || '', args: {}, summary: 'skipped (cancelled)', parseError: 'cancelled' });
          emit({ type: 'tool_end', id: rtc.id, name: rtc.function?.name || '', ok: false, isError: true, denied: false, content: 'Error: Cancelled by user.', meta: {}, durationMs: 0 });
          session.messages.push({ role: 'tool', tool_call_id: rtc.id, name: rtc.function?.name || '', content: 'Error: Cancelled by user.', at: Date.now(), meta: {} });
        }
        store?.save(session);
        cancelledDuringTools = true;
        finishReason = 'cancelled';
        emit({ type: 'notice', level: 'info', message: 'Cancelled.' });
        break;
      }
    }
    if (cancelledDuringTools) break;
  }

  emitBackgroundNotices();
  if (finishReason === 'complete' && !completed) {
    finishReason = 'max_steps';
    emit({ type: 'notice', level: 'warn', message: `Reached the maximum of ${max} steps. Ask Lemurix to continue when you're ready.` });
  }
  return finish(finishReason, lastError ? { error: lastError.message } : {});
}
