import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, execFile } from 'node:child_process';
import { saveConfig, effectiveMode } from '../config.js';
import { getProviders, getProvider, resolveBaseUrl } from '../providers/registry.js';
import { getCatalog, modelsForProvider } from '../providers/catalog.js';
import { modelSupportsTools } from '../providers/registry.js';
import { addStoredCredential, getCredential, getCredentials, listStoredCredentials, providerConfigured, recordCredentialFailure, recordCredentialSuccess, removeStoredCredential, setActiveCredential } from '../auth.js';
import { validateCredential, streamChat, fetchOpenRouterKeyInfo } from '../providers/client.js';
import { openRouterOAuth } from '../providers/oauth.js';
import { formatOpenRouterLimits, openRouterLimitsWarning } from '../commands/limits.js';
import { resolveCandidates } from '../providers/router.js';
import { runAgent } from '../agent/loop.js';
import { buildSystemPrompt, listInstructionFiles, readProjectInstructions, rememberNote, instructionFingerprint } from '../agent/prompt.js';

export { instructionFingerprint };
import { messagesTokens } from '../agent/context.js';
import { getToolSchemas, executeTool } from '../tools/index.js';
import { classifyCommand, runCommand } from '../tools/shell.js';
import {
  listBackgroundTasks, getBackgroundTask, killBackgroundTask,
  clearFinishedBackgroundTasks, drainCompletedNotifications, formatBackgroundTask,
} from '../tools/background.js';
import { PermissionManager, MODE_INFO, MODES, nextMode, normalizeMode } from '../permissions.js';
import { SessionStore, newSession, sessionToMarkdown } from '../session.js';
import { clearProviderCooldowns, healthSnapshot } from '../health.js';
import { createPainter, detectColorLevel, sanitizeTerminal, stripAnsi } from '../util/ansi.js';
import { formatTokens, truncate, estimateTokens, parseModelSpec, maskKey } from '../util/misc.js';
import { dataDir, displayPath, expandHome } from '../paths.js';
import { THEME, THEME_CHOICES, getTheme, getGlyphs } from './theme.js';
import { buildHealthRows, renderFrame, pickerFilteredEntries, filteredSessions, lastTurnFailed, EXAMPLE_PROMPTS, computeMentionMenu } from './render.js';
import { activeMention, expandFileMentions, listWorkspaceFiles } from '../util/mentions.js';
import { KeyStream } from './keyboard.js';
import * as Ed from './editor.js';
import { findCommand, parseSlash, slashMenuMatches } from './commands.js';
import { findProvider, CliError } from '../commands/util.js';
import { providerState } from '../commands/providers.js';
import { summarizeToolCall } from '../tools/index.js';
import { readClipboardImage, writeClipboard } from './clipboard.js';
import { loadCustomCommands, expandCustomCommand, customCommandList } from './custom-commands.js';
import { McpManager } from '../mcp/client.js';
import { copyLines, copySelectionText, copyVisibleLines, lastAssistantText, normalizedSelection, selectionTextFromLines, transcriptPlainText } from './copy.js';

const INIT_PROMPT =
  'Analyze this repository and create a concise LEMURIX.md file at the workspace root with project conventions for future AI coding sessions. Include: project overview and purpose, tech stack and key dependencies, directory structure highlights, build/test/lint commands, code style and conventions, architecture notes, and any gotchas. Inspect the relevant files first (README, manifests, configs, entry points). Keep it practical and under about 80 lines. If LEMURIX.md already exists, improve it rather than discarding useful content.';

function buildChips(catalog, config) {
  if (!catalog) {
    const providers = getProviders(config).filter((p) => !p.invalid);
    return providers.map((p) => {
      let state;
      if (p.local) state = 'offline';
      else if (!p.requiresKey && !p.needsAccountId) state = providerConfigured(p) ? 'connected' : 'unconfigured';
      else state = providerConfigured(p) ? 'connected' : 'unconfigured';
      return { id: p.id, name: p.shortName || p.name, state };
    });
  }
  return catalog.providers.map((p) => {
    const res = catalog.byProvider[p.id];
    let state;
    if (p.local) state = res && res.source !== 'offline' && res.models?.length ? 'connected' : 'offline';
    else if (res) state = res.configured && res.source !== 'offline' && res.models?.length ? 'connected' : 'unconfigured';
    else state = providerConfigured(p) ? 'connected' : 'unconfigured';
    return { id: p.id, name: p.shortName || p.name, state };
  });
}

function contextLimitFor(catalog, requestedSpec, actualSpec, autoOrder = []) {
  if (!catalog) return 96000;
  const spec = requestedSpec === 'auto' ? actualSpec || 'auto' : requestedSpec;
  if (spec === 'auto') {
    const order = [...(autoOrder || [])];
    for (const p of catalog.providers) if (p.custom && !order.includes(p.id)) order.push(p.id);
    for (const id of order) {
      const p = catalog.providers.find((x) => x.id === id);
      const res = catalog.byProvider[id];
      if (!p || !res || !res.configured || res.source === 'offline' || !res.models?.length) continue;
      const m = res.models.find((x) => x.recommended) || res.models[0];
      return Number(m?.context) || Number(p.defaultContext) || (p.local ? 32768 : 96000);
    }
    return 96000;
  }
  const parsed = parseModelSpec(spec);
  if (!parsed.provider) return 96000;
  const p = catalog.providers.find((x) => x.id === parsed.provider);
  if (!p) return 96000;
  const res = catalog.byProvider[parsed.provider];
  const m = res?.models?.find((x) => x.id === parsed.model);
  return Number(m?.context) || Number(p.defaultContext) || (p.local ? 32768 : 96000);
}

function hydrateItems(session) {
  const items = [];
  let calls = new Map();
  for (const m of session.messages || []) {
    if (m.role === 'user') {
      items.push({ type: 'user', text: String(m.displayText || m.content || ''), at: m.at || Date.now() });
    } else if (m.role === 'assistant') {
      const tcs = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      calls = new Map(tcs.map((tc) => [tc.id, tc]));
      items.push({
        type: 'assistant',
        id: `h${items.length}`,
        text: m.content || '',
        reasoning: m.reasoning || '',
        streaming: false,
        model: m.model || '',
        routedModel: m.routedModel || null,
        credentialId: m.credentialId || null,
        keyLabel: m.keyLabel || null,
        durationMs: m.durationMs,
        usage: m.usage,
        hasToolCalls: tcs.length > 0,
        expanded: m.reasoningExpanded,
        at: m.at || Date.now(),
      });
    } else if (m.role === 'tool') {
      const tc = calls.get(m.tool_call_id);
      let args = {};
      if (tc) {
        try {
          args = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          args = {};
        }
      }
      const name = m.name || tc?.function?.name || 'tool';
      const content = String(m.content ?? '');
      const isErr = Boolean(m.isError) || content.startsWith('Error:');
      const denied = Boolean(m.denied) || (isErr && /Permission denied|blocked by Lemurix|Plan mode is read-only|not connected|No interactive approver/.test(content));
      items.push({
        type: 'tool',
        id: m.tool_call_id,
        callId: m.tool_call_id,
        name,
        args,
        summary: summarizeToolCall(name, args) || '',
        status: denied ? 'denied' : isErr ? 'error' : 'ok',
        startedAt: m.at || Date.now(),
        endedAt: m.at || Date.now(),
        durationMs: m.meta?.durationMs || 0,
        content,
        meta: m.meta || {},
        expanded: m.detailsExpanded,
        liveOutput: '',
      });
    }
  }
  if (Array.isArray(session.todos) && session.todos.length) {
    items.push({ type: 'todos', todos: session.todos });
  }
  return items;
}

/** Cheap git branch detection without spawning a subprocess. */
/**
 * Structured context-window report for /context: estimated segment sizes
 * (system prompt, project instructions, tool schemas, conversation) plus
 * role tallies and instruction-file status. `reportedTokens` (the last
 * provider-reported prompt size) wins for the headline usage when present.
 */
/** Per-session usage totals with a per-model breakdown, for /usage. */
export function summarizeToolChanges(items = []) {
  let additions = 0;
  let deletions = 0;
  const files = new Map();
  for (const it of items) {
    const m = it?.meta;
    if (!m || (m.kind !== 'write' && m.kind !== 'edit') || m.unchanged) continue;
    const a = m.additions || 0;
    const d = m.deletions || 0;
    if (!a && !d) continue;
    additions += a;
    deletions += d;
    const key = m.rel || m.path || 'unknown file';
    const prev = files.get(key) || { additions: 0, deletions: 0 };
    prev.additions += a;
    prev.deletions += d;
    files.set(key, prev);
  }
  if (!files.size) return null;
  return { additions, deletions, files };
}

export function formatChangeSummary(stats) {
  const names = [...stats.files.keys()];
  const n = names.length;
  const shown = names.slice(0, 3).join(', ') + (n > 3 ? ` +${n - 3} more` : '');
  return `+${stats.additions} −${stats.deletions} across ${n} file${n === 1 ? '' : 's'} (${shown}) · /diff to review`;
}

const PRIME_SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.next', '.venv', 'venv', '__pycache__', '.cache', 'coverage', '.turbo', '.lemurix', '.nyc_output']);

/** Repo snapshot for /prime: depth-limited tree + instruction file contents (budget-capped). */
export function buildPrimeContext(cwd = '.') {
  const root = path.resolve(cwd);
  const tree = [];
  const walk = (dir, depth, prefix) => {
    if (tree.length > 180 || depth > 3) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const e of entries) {
      if (tree.length > 180) return;
      if (PRIME_SKIP_DIRS.has(e.name)) continue;
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      tree.push(e.isDirectory() ? `${rel}/` : rel);
      if (e.isDirectory()) walk(path.join(dir, e.name), depth + 1, rel);
    }
  };
  walk(root, 0, '');
  const parts = [
    `Here is the current repository context for ${displayPath(root)}. Treat it as background for my upcoming requests — confirm briefly what stands out, then wait for my next message.`,
  ];
  const branch = detectGitBranch(root);
  if (branch) parts.push(`Git branch: ${branch}`);
  parts.push('## Tree\n```\n' + (tree.join('\n') || '(empty directory)') + (tree.length > 180 ? '\n… (truncated)' : '') + '\n```');
  const instructions = listInstructionFiles(root).filter((f) => f.exists);
  if (!instructions.length) {
    parts.push('## Instruction files\n\n(none found — /init can create LEMURIX.md)');
  } else {
    const sections = [];
    let budget = 12000;
    for (const f of instructions) {
      if (budget <= 0) { sections.push('(further instruction files omitted — context budget reached)'); break; }
      let content = '';
      try { content = fs.readFileSync(path.join(root, f.rel), 'utf8'); } catch { continue; }
      if (content.length > budget) content = content.slice(0, budget) + '\n… (truncated)';
      budget -= content.length;
      sections.push(`### ${f.rel}\n\n${content}`);
    }
    parts.push('## Instruction files\n\n' + sections.join('\n\n'));
  }
  return parts.join('\n\n');
}

/** Derive the audit trail (denied / blocked / outside / ran) from transcript tool items. */
export function buildAuditReport({ items = [], cwd = '' } = {}) {
  const rows = [];
  const root = cwd ? path.resolve(cwd) : '';
  const insideWorkspace = (p) => {
    if (!p || !root) return true;
    const abs = path.resolve(root, String(p));
    return abs === root || abs.startsWith(root + path.sep);
  };
  for (const it of items) {
    if (!it || it.type !== 'tool') continue;
    const meta = it.meta || {};
    const text = `${it.name || 'tool'}${it.summary ? ` — ${it.summary}` : ''}`;
    const at = it.startedAt || it.at || 0;
    const blob = `${it.summary || ''} ${it.content || ''}`;
    if (it.status === 'denied') rows.push({ kind: 'denied', text, at });
    else if (it.status === 'error' && /blocked|refused/i.test(blob)) rows.push({ kind: 'blocked', text, at });
    else if (it.status === 'error') rows.push({ kind: 'error', text, at });
    else if ((meta.kind === 'write' || meta.kind === 'edit') && meta.path && !insideWorkspace(meta.path)) {
      rows.push({ kind: 'outside', text: `${text} (outside workspace)`, at });
    } else rows.push({ kind: 'ran', text, at });
  }
  return rows;
}

/** Estimate USD cost for a model id from cached catalog pricing, or null when unknown/free. */
export function estimateModelCost(catalog, model, promptTokens = 0, completionTokens = 0) {
  const pricing = catalog?.models?.get?.(String(model || '').toLowerCase())?.pricing;
  const pin = Number(pricing?.prompt) || 0;
  const pout = Number(pricing?.completion) || 0;
  if (!pin && !pout) return null;
  return { prompt: pin, completion: pout, cost: ((Number(promptTokens) || 0) / 1e6) * pin + ((Number(completionTokens) || 0) / 1e6) * pout };
}

export function buildUsageReport({ session = null, items = [], catalog = null } = {}) {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const usage = session?.usage || {};
  const byModel = new Map();
  let userTurns = 0;
  let assistantMsgs = 0;
  let toolCalls = 0;
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user') {
      userTurns++;
    } else if (m.role === 'assistant') {
      assistantMsgs++;
      toolCalls += Array.isArray(m.tool_calls) ? m.tool_calls.length : 0;
      const u = m.usage || {};
      const key = m.model || 'unknown';
      const cur = byModel.get(key) || { model: key, requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, knownCost: 0, hasKnownCost: false };
      cur.requests++;
      cur.promptTokens += u.promptTokens || 0;
      cur.completionTokens += u.completionTokens || 0;
      cur.totalTokens += u.totalTokens || (u.promptTokens || 0) + (u.completionTokens || 0);
      byModel.set(key, cur);
    }
  }
  let durationMs = 0;
  for (const it of items || []) {
    if (it?.type === 'assistant' && it.durationMs) durationMs += it.durationMs;
  }
  const promptTokens = usage.promptTokens || 0;
  const completionTokens = usage.completionTokens || 0;
  const byModelList = [...byModel.values()].sort((a, b) => b.totalTokens - a.totalTokens);
  let estimatedCost = 0;
  let hasKnownCost = false;
  for (const m of byModelList) {
    const est = estimateModelCost(catalog, m.model, m.promptTokens, m.completionTokens);
    m.knownCost = est ? est.cost : 0;
    m.hasKnownCost = Boolean(est);
    if (est) { estimatedCost += est.cost; hasKnownCost = true; }
  }
  return {
    estimatedCost,
    hasKnownCost,
    requests: usage.requests || assistantMsgs,
    promptTokens,
    completionTokens,
    totalTokens: usage.totalTokens || promptTokens + completionTokens,
    userTurns,
    assistantMsgs,
    toolCalls,
    durationMs,
    byModel: byModelList,
  };
}

export function buildContextReport({ cwd, mode = 'ask', modelSpec = 'auto', session = null, limit = 0, reportedTokens = 0, theme = THEME } = {}) {
  const system = buildSystemPrompt({ cwd, mode, modelSpec });
  const instructions = readProjectInstructions(cwd);
  const instructionsTokens = instructions ? estimateTokens(instructions.text) : 0;
  const systemTokens = Math.max(0, estimateTokens(system) - instructionsTokens);
  const toolTokens = estimateTokens(getToolSchemas());
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const convTokens = messagesTokens(messages);
  const byRole = { user: 0, assistant: 0, tool: 0 };
  let images = 0;
  for (const m of messages) {
    if (m?.role === 'user') byRole.user += 1;
    else if (m?.role === 'assistant') byRole.assistant += 1;
    else if (m?.role === 'tool') byRole.tool += 1;
    if (Array.isArray(m?.images)) images += m.images.length;
  }
  const computed = systemTokens + instructionsTokens + toolTokens + convTokens;
  const used = Number(reportedTokens) > 0 ? Number(reportedTokens) : computed;
  const segments = [
    { label: 'System prompt', tokens: systemTokens, color: theme.accent },
    ...(instructionsTokens ? [{ label: `Instructions (${instructions.file})`, tokens: instructionsTokens, color: theme.green }] : []),
    { label: `Tool schemas (${getToolSchemas().length} tools)`, tokens: toolTokens, color: theme.yellow },
    { label: 'Conversation', tokens: convTokens, color: theme.blue },
  ];
  return {
    limit: Math.max(1, Number(limit) || 0),
    used,
    computed,
    pct: Math.min(100, Math.round((used / Math.max(1, Number(limit) || 1)) * 100)),
    segments,
    messages: { count: messages.length, ...byRole, images },
    summaryTokens: session?.summary ? estimateTokens(session.summary) : 0,
    memory: listInstructionFiles(cwd).map((f) => ({ ...f, active: instructions?.file === f.rel })),
  };
}

function taskBufferTruncated(task) {
  return Boolean(task?.droppedChars > 0);
}

/** Resolve the external editor command from $VISUAL/$EDITOR (may carry args). */
export function resolveEditorCommand(env = process.env, platform = process.platform) {
  const raw = String(env.VISUAL || env.EDITOR || '').trim();
  if (raw) return /\s/.test(raw) ? { shell: raw } : { command: raw, args: [] };
  return platform === 'win32' ? { command: 'notepad', args: [] } : { command: 'vi', args: [] };
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

/** Run the editor on a file with inherited stdio. Returns the spawn result. */
export function runEditorOnFile(file, env = process.env, platform = process.platform) {
  const spec = resolveEditorCommand(env, platform);
  if (spec.shell) return spawnSync(`${spec.shell} ${shellQuote(file)}`, { shell: true, stdio: 'inherit' });
  return spawnSync(spec.command, [...spec.args, file], { stdio: 'inherit' });
}

/** Read back an edited prompt: normalize CRLF and drop one trailing newline. */
export function readEditedPrompt(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
  } catch {
    return null;
  }
}

function gitRun(cwd, args) {
  try {
    return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 15_000 });
  } catch {
    return null;
  }
}

/**
 * Working-tree change summary for /diff: tracked diff vs HEAD (or the index
 * on a fresh repo with no commits), plus untracked file names. Returns
 * { lines, summary, untracked, truncated, freshRepo } or { error } when cwd
 * is not inside a git work tree.
 */
export function getWorkingTreeDiff(cwd) {
  const probe = gitRun(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (!probe || probe.status !== 0 || String(probe.stdout).trim() !== 'true') {
    return { error: 'not-a-repo' };
  }
  const hasHead = gitRun(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])?.status === 0;
  const diff = gitRun(cwd, hasHead ? ['diff', 'HEAD', '--'] : ['diff', '--cached', '--']);
  const stat = gitRun(cwd, hasHead ? ['diff', '--shortstat', 'HEAD', '--'] : ['diff', '--shortstat', '--cached', '--']);
  const status = gitRun(cwd, ['status', '--porcelain']);
  const untracked = String(status?.stdout || '')
    .split('\n')
    .filter((l) => l.startsWith('?? '))
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
  let lines = String(diff?.stdout || '').replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  let truncated = false;
  const MAX_LINES = 6000;
  if (lines.length > MAX_LINES) {
    lines = lines.slice(0, MAX_LINES);
    truncated = true;
  }
  return { lines, summary: String(stat?.stdout || '').trim(), untracked, truncated, freshRepo: !hasHead };
}

export function detectGitBranch(cwd) {
  try {
    let dir = path.resolve(cwd || '.');
    for (let i = 0; i < 8; i++) {
      const gitPath = path.join(dir, '.git');
      let gitDir = gitPath;
      try {
        if (fs.statSync(gitPath).isFile()) {
          const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitPath, 'utf8'));
          if (!match) break;
          gitDir = path.resolve(dir, match[1].trim());
        }
      } catch {
        /* not a git dir at this level */
      }
      try {
        const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
        if (head.startsWith('ref: refs/heads/')) return head.slice('ref: refs/heads/'.length);
        if (head) return head.slice(0, 7);
      } catch {
        /* keep walking up */
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    /* best effort */
  }
  return null;
}

function historyFromSession(session) {
  const out = [];
  for (const m of session?.messages || []) {
    if (m.role !== 'user') continue;
    const text = String(m.displayText || m.content || '').trim();
    if (text && out[out.length - 1] !== text) out.push(text);
  }
  return out.slice(-100);
}

function lastStreamItem(state) {
  for (let i = state.items.length - 1; i >= 0; i--) {
    const it = state.items[i];
    if (it.type === 'assistant' && it.id === state.currentStreamId) return it;
  }
  return null;
}

function lastRunningTool(state, id) {
  for (let i = state.items.length - 1; i >= 0; i--) {
    const it = state.items[i];
    if (it.type === 'tool' && it.callId === id && it.status === 'running') return it;
  }
  for (let i = state.items.length - 1; i >= 0; i--) {
    const it = state.items[i];
    if (it.type === 'tool' && it.callId === id) return it;
  }
  return null;
}

function transcriptForSummary(messages) {
  const parts = [];
  for (const m of messages) {
    if (m.role === 'user') parts.push(`USER:\n${m.content || ''}`);
    else if (m.role === 'assistant') {
      let s = `ASSISTANT:\n${m.content || ''}`;
      if (m.tool_calls?.length) s += `\n[tool calls: ${m.tool_calls.map((tc) => tc.function?.name || 'tool').join(', ')}]`;
      parts.push(s);
    } else if (m.role === 'tool') parts.push(`TOOL ${m.name || ''}:\n${truncate(String(m.content || ''), 1500)}`);
  }
  let text = parts.join('\n\n');
  if (text.length > 90_000) text = text.slice(0, 32_000) + '\n… [middle of conversation omitted] …\n' + text.slice(-54_000);
  return text;
}

export class TuiApp {
  constructor({ parsed, ui, config, cwd }) {
    this.flags = parsed.flags || {};
    // One-session CLI override; does not persist to config.json.
    if (this.flags.noFallback) config.fallback = false;
    this.config = config;
    this.cwd = cwd;
    this.ui = ui;
    this.P = createPainter(detectColorLevel(process.stdout));
    this.theme = getTheme(this.config?.ui?.theme) || THEME;
    const useAscii = Boolean(this.flags.ascii || config.ui?.ascii);
    this.ascii = useAscii;
    this.glyphs = getGlyphs({ ui: { ascii: useAscii } });
    this.mouseEnabled = config.ui?.mouse !== false;
    this.store = new SessionStore();
    this.mcp = McpManager.fromConfig(config);
    this._mcpReady = null;
    this.disposed = false;
    this._cleaned = false;
    this._renderTimer = null;
    this._toastTimer = null;
    this._tickTimer = null;
    this._catalogPromise = null;
    this._loginReturn = null;
    this._oauthAbort = null;
    this._resolveDone = null;

    const modelSpec = (typeof this.flags.model === 'string' && this.flags.model) || config.model || 'auto';
    const requestedMode = effectiveMode(config, {
      mode: typeof this.flags.mode === 'string' ? this.flags.mode : undefined,
      auto: this.flags.auto,
      ask: this.flags.ask,
      plan: this.flags.plan,
    });
    if (!MODES.includes(requestedMode)) throw new CliError(`Invalid mode "${requestedMode}" in config. Use: ask, auto, plan.`, 2);
    const mode = normalizeMode(requestedMode);

    let session = null;
    let pendingToast = null;
    try {
      if (typeof this.flags.session === 'string') session = this.store.load(this.flags.session);
      else if (typeof this.flags.resume === 'string') session = this.store.load(this.flags.resume);
      else if (this.flags.resume === true || this.flags.continue) {
        const latest = this.store.latest({ cwd });
        if (latest) session = this.store.load(latest.id);
        else pendingToast = { text: 'No previous session found — starting a new one.', tone: 'info' };
      }
    } catch (err) {
      throw new CliError(err.message || String(err));
    }
    if (!session) session = newSession({ cwd, model: modelSpec, mode });
    session.cwd = cwd;

    const extraRoots = [...(config.additionalDirs || [])];
    this.permissions = new PermissionManager({
      cwd,
      mode,
      extraRoots,
      allowOutsideWorkspace: Boolean(config.permissions?.allowOutsideWorkspace || this.flags.allowOutside),
    });
    this.permissions.approve = (req) => this.requestApproval(req);
    this.session = session;

    this._customCommands = loadCustomCommands(cwd);
    const items = hydrateItems(session);
    // Workspace trust (hard gate): instruction files shape the prompt like
    // user text does, so an unseen/changed fingerprint is HELD BACK from
    // the system prompt until the user approves it (/trust approve).
    // Approving/rejecting records the fingerprint in config.ui, so later
    // visits stay quiet; repos approved by an older soft-warn build have
    // their fingerprint recorded already and are unaffected.
    this._instructionsGated = false;
    this._trustFingerprint = null;
    try {
      const trust = instructionFingerprint(cwd);
      if (trust.fingerprint) {
        this._trustFingerprint = trust.fingerprint;
        const seen = this.config.ui?.instructionTrust || {};
        const recorded = seen[cwd];
        if (recorded !== trust.fingerprint) {
          this._instructionsGated = true;
          const blocked = recorded === `blocked:${trust.fingerprint}`;
          items.unshift({
            type: 'notice',
            level: blocked ? 'info' : 'warn',
            text: blocked
              ? `Project instructions from ${trust.files.join(', ')} were rejected earlier and are held back from the agent's guidance. Run /trust approve to load them.`
              : `Project instructions from ${trust.files.join(', ')} are being held back until you approve them — they shape the agent's behavior like a prompt. /trust approve to load them, /trust reject to keep them off.`,
          });
        }
      }
    } catch { /* the trust gate is best-effort; never block startup on it */ }
    const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant' && m.usage);
    const tokens = session.messages.length ? Math.max(lastAssistant?.usage?.totalTokens || 0, estimateTokens(session.messages)) : 0;
    const chips = buildChips(null, config);
    this.state = {
      cwd,
      config,
      ascii: useAscii,
      modelSpec,
      mode,
      showReasoning: false,
      verboseTools: false,
      items,
      sessions: this.store.list({ cwd, limit: 3 }),
      chips,
      readyCount: chips.filter((c) => c.state === 'connected').length,
      openRouterLimits: null,
      catalog: null,
      catalogLoading: true,
      context: { tokens, limit: 96000 },
      input: { value: '', cursor: 0, history: historyFromSession(session), historyIndex: -1, draft: '' },
      overlay: null,
      historySearch: null,
      transcriptSearch: null,
      slashIndex: 0,
      pickerMemory: null,
      fileIndex: null,
      mentionIndex: 0,
      selection: null,
      scroll: 0,
      toast: null,
      toasts: [],
      pendingImages: [],
      customCommands: customCommandList(this._customCommands),
      running: false,
      runStartedAt: null,
      queued: [],
      gitBranch: detectGitBranch(cwd),
      compacting: null,
      runAbort: null,
      compactAbort: null,
      activeSpec: null,
      currentStreamId: null,
      streamSeq: 0,
      lastUsedSpec: session.lastUsedSpec || null,
      pendingToast,
      lastCtrlC: 0,
      startedAt: Date.now(),
    };
  }

  // -------------------------------------------------------------------------
  // Terminal lifecycle
  // -------------------------------------------------------------------------

  async run() {
    this.setupTerminal();
    this._mcpReady = this.mcp.connectAll().then((results) => {
      if (this.disposed) return;
      const failed = results.filter((r) => !r.ok);
      const tools = results.reduce((n, r) => n + (r.tools || 0), 0);
      if (failed.length) this.toast(`MCP: ${failed.map((f) => f.name).join(', ')} failed to start — /mcp for details`, 'warn', 4200);
      else if (tools) this.toast(`MCP connected — ${tools} tool${tools === 1 ? '' : 's'} available`, 'success', 2600);
      if (!this.disposed) this.requestRender();
    }).catch(() => {});
    await new Promise((resolve) => {
      this._resolveDone = resolve;
      this.startBackground();
      this.flush();
    });
    this.cleanup();
  }

  setupTerminal() {
    const inp = process.stdin;
    const out = process.stdout;
    // Enable SGR mouse reporting so the mouse wheel scrolls the transcript
    // instead of being translated to Up/Down arrow keys by the terminal.
    out.write('\x1b[?1049h\x1b[?25l\x1b[?2004h' + (this.mouseEnabled ? '\x1b[?1000h\x1b[?1002h\x1b[?1006h' : '') + '\x1b[2J\x1b[H');
    inp.setRawMode(true);
    inp.resume();
    inp.setEncoding('utf8');
    this.keys = new KeyStream({ onKey: (k) => this.onKey(k) });
    this._onData = (chunk) => this.keys.feed(chunk);
    inp.on('data', this._onData);
    this._onResize = () => this.requestRender();
    out.on('resize', this._onResize);
    process.on('SIGWINCH', this._onResize);
    this._onTerm = () => {
      this.cleanup();
      process.exit(0);
    };
    process.once('SIGTERM', this._onTerm);
    process.once('SIGHUP', this._onTerm);
    // Safety net: if anything throws outside a key handler (e.g. a render timer),
    // restore the terminal (raw mode, alt screen, mouse reporting) before exiting
    // so a crash never leaves the user's shell stuck.
    this._onFatal = (err) => {
      this.cleanup();
      try {
        process.stderr.write('\nLemurix TUI error: ' + (err?.stack || err) + '\n');
      } catch {
        /* ignore */
      }
      process.exit(1);
    };
    process.once('uncaughtException', this._onFatal);
    process.once('unhandledRejection', this._onFatal);
    this._onExit = () => {
      try {
        if (inp.isTTY) inp.setRawMode(false);
      } catch {
        /* ignore */
      }
    };
    process.once('exit', this._onExit);
    this._tickTimer = setInterval(() => {
      if (this.disposed) return;
      if (this.state.toast && Date.now() >= this.state.toast.until) {
        this.state.toast = null;
        this.requestRender();
      }
      // Background-task completions surface even between turns (the loop
      // drains the same queue mid-turn; drainCompletedNotifications marks
      // each task once, so whichever path runs first wins).
      const finished = drainCompletedNotifications();
      if (finished.length) {
        for (const t of finished) {
          const text = `Background task #${t.id} ${t.status}${t.exitCode !== null && t.exitCode !== undefined ? ` (exit ${t.exitCode})` : ''}: ${truncate(t.command, 70)} — /tasks to inspect`;
          if (!this.state.running && !this.state.overlay) {
            this.state.items.push({ type: 'notice', level: t.status === 'done' ? 'info' : 'warn', text });
          }
          this.toast(text, t.status === 'done' ? 'success' : 'warn', 3600);
        }
        this.requestRender();
      }
      if (this.needsAnimation()) this.requestRender();
    }, 90);
    this._tickTimer.unref?.();
  }

  cleanup() {
    if (this._cleaned) return;
    this._cleaned = true;
    try { this.mcp?.dispose(); } catch { /* ignore */ }
    this.disposed = true;
    clearInterval(this._tickTimer);
    clearTimeout(this._renderTimer);
    clearTimeout(this._toastTimer);
    this.keys?.destroy();
    const inp = process.stdin;
    const out = process.stdout;
    try {
      inp.removeListener('data', this._onData);
      out.removeListener('resize', this._onResize);
      process.removeListener('SIGWINCH', this._onResize);
      process.removeListener('SIGTERM', this._onTerm);
      process.removeListener('SIGHUP', this._onTerm);
      process.removeListener('uncaughtException', this._onFatal);
      process.removeListener('unhandledRejection', this._onFatal);
      process.removeListener('exit', this._onExit);
    } catch {
      /* ignore */
    }
    try {
      if (inp.isTTY) inp.setRawMode(false);
    } catch {
      /* ignore */
    }
    try {
      inp.pause();
    } catch {
      /* ignore */
    }
    try {
      out.write('\x1b[?2004l' + (this.mouseEnabled ? '\x1b[?1006l\x1b[?1002l\x1b[?1000l' : '') + '\x1b[0m\x1b[?25h\x1b[?1049l');
    } catch {
      /* ignore */
    }
  }

  quit() {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.state.runAbort?.abort();
      this.state.compactAbort?.abort();
      this._oauthAbort?.abort();
    } catch {
      /* ignore */
    }
    const resolve = this._resolveDone;
    this._resolveDone = null;
    resolve?.();
  }

  fatal(err) {
    this.cleanup();
    try {
      process.stderr.write('\nLemurix TUI error: ' + (err?.stack || err) + '\n');
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
    const resolve = this._resolveDone;
    this._resolveDone = null;
    resolve?.();
  }

  needsAnimation() {
    if (this.config?.ui?.animations === false) return false;
    const st = this.state;
    return Boolean(
      st.running ||
      st.compacting ||
      st.catalogLoading ||
      st.overlay?.busy ||
      (st.overlay?.type === 'model' && st.overlay?.refreshing) ||
      // Home entrance sheen (first ~1.2s with no transcript yet).
      (!st.items?.length && !st.overlay && st._homeSince != null && Date.now() - st._homeSince < 1200),
    );
  }

  requestRender() {
    if (this.disposed || this._renderTimer) return;
    this._renderTimer = setTimeout(() => {
      this._renderTimer = null;
      if (!this.disposed) this.flush();
    }, 16);
  }

  flush() {
    if (this.disposed) return;
    const width = Math.max(20, process.stdout.columns || 100);
    const height = Math.max(8, process.stdout.rows || 30);
    const frame = renderFrame(this.state, { width, height, P: this.P, theme: this.theme, glyphs: this.glyphs, now: Date.now() });
    this._lastLines = frame.split('\r\n');
    this._trackSelection();
    try {
      process.stdout.write('\x1b[?2026h\x1b[H' + frame + '\x1b[?2026l');
    } catch {
      /* terminal went away */
    }
  }

  // -------------------------------------------------------------------------
  // Background data
  // -------------------------------------------------------------------------

  startBackground() {
    this.loadCatalog({ refresh: false, silent: true });
    this.loadOpenRouterLimits();
    this.loadSessions();
    const p = this.state.pendingToast;
    if (p) {
      this.state.pendingToast = null;
      this.toast(p.text, p.tone, 2600);
    }
  }

  /** Live OpenRouter free-request quota (the only provider exposing this). */
  async loadOpenRouterLimits() {
    const provider = getProvider('openrouter', this.config);
    if (!provider || provider.invalid) return null;
    const cred = getCredential(provider);
    if (!cred?.key) return null;
    try {
      const info = await fetchOpenRouterKeyInfo(cred, { baseUrl: resolveBaseUrl(provider, cred) });
      if (this.disposed) return info;
      this.state.openRouterLimits = info;
      this.requestRender();
      return info;
    } catch {
      return null;
    }
  }

  async loadCatalog({ refresh = false, silent = true } = {}) {
    if (this._catalogPromise) return this._catalogPromise;
    this._catalogPromise = (async () => {
      try {
        const cat = await getCatalog(this.config, { refresh });
        if (!this.disposed) this.applyCatalog(cat);
        return cat;
      } catch (err) {
        if (!this.disposed) {
          this.state.catalogLoading = false;
          if (!silent) this.toast('Catalog refresh failed: ' + (err.message || err), 'error', 4000);
          this.requestRender();
        }
        return null;
      } finally {
        this._catalogPromise = null;
      }
    })();
    return this._catalogPromise;
  }

  async ensureCatalog() {
    if (this.state.catalog) return this.state.catalog;
    return await this.loadCatalog({ silent: false });
  }

  applyCatalog(cat) {
    this.state.catalog = cat;
    this.state.catalogLoading = false;
    this.state.chips = buildChips(cat, this.config);
    this.state.readyCount = this.state.chips.filter((c) => c.state === 'connected').length;
    this.updateContextLimit();
    if (this.state.overlay?.type === 'model') this.rebuildModelOverlay();
    if (this.state.overlay?.type === 'health') this._rebuildHealthOverlay();
    this.requestRender();
  }

  updateContextLimit() {
    this.state.context.limit = contextLimitFor(this.state.catalog, this.state.modelSpec, this.state.lastUsedSpec, this.config.autoOrder);
  }

  async refreshProviderModels(provider, { refresh = true } = {}) {
    try {
      const res = await modelsForProvider(provider, this.config, { refresh });
      if (this.disposed) return res;
      if (!this.state.catalog) {
        const cat = await getCatalog(this.config, { refresh: false });
        if (!this.disposed) this.applyCatalog(cat);
        return res;
      }
      this.state.catalog.byProvider[provider.id] = res;
      if (!this.state.catalog.providers.some((p) => p.id === provider.id)) this.state.catalog.providers.push(provider);
      this.state.chips = buildChips(this.state.catalog, this.config);
      this.state.readyCount = this.state.chips.filter((c) => c.state === 'connected').length;
      this.updateContextLimit();
      this.requestRender();
      return res;
    } catch {
      return null;
    }
  }

  loadSessions() {
    const list = this.store.list({ cwd: this.cwd, limit: 3 });
    this.state.sessions = list;
    if (this.state.overlay?.type === 'sessions') {
      this.state.overlay.list = this.store.list({ cwd: this.cwd, limit: 40 });
      const len = filteredSessions(this.state.overlay).length;
      this.state.overlay.index = Math.max(0, Math.min(Math.max(0, len - 1), this.state.overlay.index || 0));
    }
    this.requestRender();
  }

  async _readClipboardImage(destPath) {
    return readClipboardImage(destPath);
  }

  async _pasteImageFromClipboard() {
    const st = this.state;
    if (this.disposed) return;
    st.pendingImages = st.pendingImages || [];
    if (st.pendingImages.length >= 4) {
      this.toast('Already 4 pasted images attached — send the message or delete a token first.', 'warn', 3200);
      return;
    }
    const dir = path.join(dataDir(), 'pastes');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* surfaced by the read attempt below */ }
    const dest = path.join(dir, `paste-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}.png`);
    let method;
    try {
      method = await this._readClipboardImage(dest);
    } catch {
      this.toast('No image on the clipboard (needs pngpaste, wl-clipboard, or xclip).', 'warn', 3600);
      return;
    }
    if (this.disposed) return;
    st.pendingImages.push({ path: dest, mediaType: 'image/png' });
    const before = st.input.value.slice(0, st.input.cursor);
    this.insertInput(`${before && !/\s$/.test(before) ? ' ' : ''}@${dest} `);
    this.toast(`Image pasted (${method}) — attaches when you send.`, 'success', 2600);
    this.requestRender();
  }

  // Merge Ctrl+V pasted images whose @token is still in the outgoing text.
  // Tokens are stripped from the prompt (the image itself travels in
  // `images`); entries whose token was deleted are pruned unless a queued
  // message still references them. Runs BEFORE @mention expansion so the
  // out-of-workspace paste path is never mistaken for a skipped mention.
  _consumePendingImages(promptText) {
    const st = this.state;
    const pending = st.pendingImages || [];
    if (!pending.length || typeof promptText !== 'string') return { text: promptText, images: [], notices: [], paths: [] };
    const queuedText = (st.queued || []).join('\n');
    st.pendingImages = pending.filter((p) => promptText.includes('@' + p.path) || queuedText.includes('@' + p.path));
    const present = pending.filter((p) => promptText.includes('@' + p.path));
    if (!present.length) return { text: promptText, images: [], notices: [], paths: [] };
    let text = promptText;
    for (const p of present) text = text.split('@' + p.path).join('');
    text = text.replace(/ {2,}/g, ' ').replace(/^\s+|\s+$/g, '');
    if (!text) text = 'Look at the attached image(s).';
    const images = [];
    for (const p of present) {
      try {
        const buf = fs.readFileSync(p.path);
        const mediaType = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : (p.mediaType || 'image/png');
        images.push({ path: displayPath(p.path), mediaType, data: buf.toString('base64'), bytes: buf.length });
      } catch { /* paste file cleaned up externally — skip it */ }
    }
    st.pendingImages = st.pendingImages.filter((p) => !present.includes(p));
    const notices = images.length
      ? [{ level: 'info', text: `Attached ${images.length} pasted image${images.length === 1 ? '' : 's'} — needs a vision-capable model` }]
      : [];
    return { text, images, notices, paths: present.map((p) => p.path) };
  }

  async _runVerifyHook(stats) {
    const cmd = typeof this.config?.ui?.verifyCommand === 'string' ? this.config.ui.verifyCommand.trim() : '';
    if (!cmd || !stats) return;
    const st = this.state;
    if (st.runAbort?.signal?.aborted) return;
    const risk = classifyCommand(cmd);
    if (risk.level === 'blocked') {
      st.items.push({ type: 'notice', level: 'warn', text: `Verify hook skipped — "${truncate(cmd, 60)}" is blocked by the safety policy (${risk.reason}).` });
      return;
    }
    st.items.push({ type: 'notice', level: 'info', text: `Verify: ${truncate(cmd, 90)}` });
    this.requestRender();
    try {
      const res = await runCommand({ command: cmd, timeout_ms: 180_000 }, { cwd: this.cwd, extraRoots: [], signal: st.runAbort?.signal });
      if (st.runAbort?.signal?.aborted) return;
      const exitCode = res?.meta?.exitCode ?? res?.exitCode;
      const ok = !res?.isError && (exitCode === undefined || exitCode === null || exitCode === 0);
      const tail = truncate(String(res?.output || '').trim().split('\n').slice(-6).join('\n'), 600);
      st.items.push({
        type: 'notice',
        level: ok ? 'info' : 'error',
        summary: ok,
        text: `Verify ${ok ? 'passed' : 'FAILED'}: ${truncate(cmd, 70)}${tail ? `\n${tail}` : ''}`,
      });
    } catch (err) {
      if (st.runAbort?.signal?.aborted) return;
      st.items.push({ type: 'notice', level: 'error', text: `Verify failed to run: ${truncate(err?.message || String(err), 200)}` });
    }
    this.requestRender();
  }

  _pushTurnSummary() {
    const st = this.state;
    const from = Number.isInteger(st._turnStartIndex) ? st._turnStartIndex : st.items.length;
    const stats = summarizeToolChanges(st.items.slice(from));
    if (stats) {
      st.items.push({ type: 'notice', level: 'info', summary: true, text: formatChangeSummary(stats) });
    }
    st._turnStartIndex = st.items.length;
  }

  toast(text, tone = 'info', ms = 2600) {
    const t = String(text ?? '');
    const st = this.state;
    st.toasts = st.toasts || [];
    const now = Date.now();
    const last = st.toasts[st.toasts.length - 1];
    if (last && last.text === t && last.tone === tone) {
      last.until = now + ms;
    } else {
      st.toasts.push({ text: t, tone, until: now + ms });
      while (st.toasts.length > 3) st.toasts.shift();
    }
    st.toast = st.toasts[st.toasts.length - 1];
    this._scheduleToastTimer();
    this.requestRender();
  }

  // Up to 3 toasts are kept: the newest owns the footer line, older ones
  // float at the top-right of the frame (see renderFrame). One timer
  // prunes whichever expires next and re-arms for the rest.
  _scheduleToastTimer() {
    clearTimeout(this._toastTimer);
    const list = this.state.toasts || [];
    if (!list.length) {
      this.state.toast = null;
      return;
    }
    const delay = Math.max(30, Math.min(...list.map((t) => t.until)) - Date.now() + 30);
    this._toastTimer = setTimeout(() => {
      if (this.disposed) return;
      const now = Date.now();
      this.state.toasts = (this.state.toasts || []).filter((t) => t.until > now);
      this.state.toast = this.state.toasts[this.state.toasts.length - 1] || null;
      if (this.state.toasts.length) this._scheduleToastTimer();
      this.requestRender();
    }, delay);
    this._toastTimer.unref?.();
  }

  // -------------------------------------------------------------------------
  // Key routing
  // -------------------------------------------------------------------------

  onKey(key) {
    if (this.disposed) return;
    try {
      this._handleKey(key);
    } catch (err) {
      this.fatal(err);
    }
  }

  _handleKey(key) {
    if (key.name === 'ctrl-l') {
      // Redraw and jump back to the latest output.
      this.state.scroll = 0;
      this.state.selection = null;
      this.flush();
      return;
    }
    if (key.name === 'mouse-down' || key.name === 'mouse-drag' || key.name === 'mouse-up') {
      return this.handleMouseSelection(key);
    }
    // Any keyboard input (including wheel scroll) invalidates a mouse
    // selection: the frame content is about to change under it.
    if (this.state.selection) {
      this.state.selection = null;
      this.requestRender();
    }
    const ov = this.state.overlay;
    if (ov?.type === 'model' && (key.name === 'ctrl-g' || key.name === 'alt-m')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (ov?.type === 'copy' && key.name === 'alt-c') {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (!ov) {
      if (key.name === 'f1') return this.openHelpOverlay();
      if ((key.name === 'ctrl-g' || key.name === 'alt-m') && !this.state.compacting && !this.state.historySearch) {
        return this._runAsync(this.openModelPicker());
      }
      if (key.name === 'alt-l' && !this.state.compacting && !this.state.historySearch) {
        return this.toggleModelLock();
      }
      if (key.name === 'alt-s' && !this.state.running && !this.state.compacting && !this.state.historySearch) {
        return this.openSessionsOverlay();
      }
      if (key.name === 'alt-h' && !this.state.historySearch) {
        return this.openHealthOverlay();
      }
      if (key.name === 'alt-c' && !this.state.historySearch) {
        return this.openCopyOverlay();
      }
      if (key.name === 'alt-y' && !this.state.historySearch) {
        return this.copyLastAnswer();
      }
      if (/^alt-[123]$/.test(key.name) && !this.state.compacting && !this.state.historySearch) {
        const example = EXAMPLE_PROMPTS[Number(key.name.slice(4)) - 1];
        if (example) {
          const inp = this.state.input;
          inp.value = example;
          inp.cursor = example.length;
          inp.historyIndex = -1;
          inp.draft = '';
          this.state.slashIndex = 0;
          this.requestRender();
          return;
        }
      }
      if (key.name === 'alt-q' && !this.state.historySearch) {
        return this.openQueueOverlay();
      }
      if (key.name === 'mouse-click') {
        // Toggle ONLY the block under the cursor: a thought block toggles
        // that thought, a tool header/output toggles that tool's details.
        // Clicks anywhere else (or without coordinates, e.g. legacy X10
        // reports) must not change anything here.
        const sbPage = this._scrollbarPage(key);
        if (sbPage) { this.scrollBy(sbPage); return; }
        const target = this._toggleTargetAt(key);
        if (target) {
          const item = (this.state.items || [])[target.index];
          if (item) {
            if (target.kind === 'user') {
              this._beginEditFromMessage(target.index);
            } else if (target.kind === 'copy') {
              this._runAsync(this.copyToClipboard(item.text || '', 'Copied answer'));
            } else {
              const current = target.kind === 'reasoning'
                ? (item.expanded ?? this.state.showReasoning)
                : (item.expanded ?? this.state.verboseTools);
              item.expanded = !current;
              this._persistExpandedItem(target.index, target.kind);
              this.toast(
                target.kind === 'reasoning'
                  ? (item.expanded ? 'Reasoning expanded' : 'Reasoning collapsed')
                  : (item.expanded ? 'Details expanded' : 'Details collapsed'),
                'info', 1200);
              this.requestRender();
            }
          }
        }
        return;
      }
    }
    if (ov) {
      if (ov.type === 'approval') return this.handleApprovalKey(key);
      if (ov.type === 'model') return this.handleModelKey(key);
      if (ov.type === 'login') return this.handleLoginKey(key);
      if (ov.type === 'help') return this.handleHelpKey(key);
      if (ov.type === 'health') return this.handleHealthKey(key);
      if (ov.type === 'keys') return this.handleKeysKey(key);
      if (ov.type === 'rewind') return this.handleRewindKey(key);
      if (ov.type === 'theme') return this.handleThemeKey(key);
      if (ov.type === 'usage') return this.handleUsageKey(key);
      if (ov.type === 'audit') return this.handleAuditKey(key);
      if (ov.type === 'diff') return this.handleDiffKey(key);
      if (ov.type === 'context') return this.handleContextKey(key);
      if (ov.type === 'tasks') return this.handleTasksKey(key);
      if (ov.type === 'sessions') return this.handleSessionsKey(key);
      if (ov.type === 'copy') return this.handleCopyKey(key);
      if (ov.type === 'queue') return this.handleQueueKey(key);
      return;
    }
    this.handleComposerKey(key);
  }

  _matches() {
    const st = this.state;
    if (st.overlay || st.running || st.compacting) return null;
    return slashMenuMatches(st.input.value, st.customCommands);
  }

  _clampSlash(matches) {
    return Math.max(0, Math.min(matches.length - 1, this.state.slashIndex || 0));
  }

  // -------------------------------------------------------------------------
  // Composer
  // -------------------------------------------------------------------------

  handleComposerKey(key) {
    if (this.state.historySearch) return this.handleHistorySearchKey(key);
    if (this.state.transcriptSearch) return this.handleTranscriptSearchKey(key);
    const k = key.name;
    const st = this.state;
    const matches = this._matches();
    const mentionMenu = computeMentionMenu(st);
    const mentionNav = (dir) => {
      st.mentionIndex = (mentionMenu.sel + dir + mentionMenu.matches.length) % mentionMenu.matches.length;
      this.requestRender();
    };

    if (k === 'text') return this.insertInput(key.text);
    if (k === 'paste') return this.insertInput(key.text, { paste: true });
    if (k === 'ctrl-v') { this._runAsync(this._pasteImageFromClipboard()); return; }
    if (k === 'enter') {
      if (matches) {
        const cmd = matches[this._clampSlash(matches)];
        this.clearInput();
        this._runAsync(this.runSlash('/' + cmd.name));
        return;
      }
      if (mentionMenu) {
        this._completeMention(mentionMenu);
        return;
      }
      if (!st.input.value && !st.running && !st.compacting && lastTurnFailed(st)) {
        this.retryLastTurn();
        return;
      }
      this._runAsync(this.submitInput());
      return;
    }
    if (k === 'newline') return this.insertInput('\n');
    if (k === 'tab') {
      if (mentionMenu) {
        this._completeMention(mentionMenu);
        return;
      }
      if (matches) {
        const cmd = matches[this._clampSlash(matches)];
        const v = `/${cmd.name} `;
        st.input.value = v;
        st.input.cursor = v.length;
        st.input.historyIndex = -1;
        st.input.draft = '';
        st.slashIndex = 0;
        this.requestRender();
      } else {
        this._applyEdit(Ed.insertAt(st.input.value, st.input.cursor, '  '));
      }
      return;
    }
    if (k === 'shift-tab') return this.cycleMode();
    if (k === 'backspace') return this._applyEdit(Ed.backspace(st.input.value, st.input.cursor));
    if (k === 'delete') return this._applyEdit(Ed.deleteForward(st.input.value, st.input.cursor));
    if (k === 'ctrl-w' || k === 'word-backspace') return this._applyEdit(Ed.deleteWordBack(st.input.value, st.input.cursor));
    if (k === 'ctrl-u') return this._applyEdit(Ed.killToStart(st.input.value, st.input.cursor));
    if (k === 'ctrl-k') return this._applyEdit(Ed.killToEnd(st.input.value, st.input.cursor));
    if (k === 'left') return this._applyCursor(Ed.moveLeft(st.input.value, st.input.cursor));
    if (k === 'right') return this._applyCursor(Ed.moveRight(st.input.value, st.input.cursor));
    if (k === 'word-left') return this._applyCursor(Ed.wordLeft(st.input.value, st.input.cursor));
    if (k === 'word-right') return this._applyCursor(Ed.wordRight(st.input.value, st.input.cursor));
    if (k === 'home' || k === 'end') {
      // With an empty prompt and scrollback available, Home/End jump through
      // the transcript; otherwise they move within the current input line.
      if (!st.input.value && (st.maxScroll || 0) > 0) {
        st.scroll = k === 'home' ? st.maxScroll : 0;
        this.requestRender();
        return;
      }
      return this._applyCursor({
        value: st.input.value,
        cursor: k === 'home' ? Ed.lineStart(st.input.value, st.input.cursor) : Ed.lineEnd(st.input.value, st.input.cursor),
      });
    }
    if (k === 'history-prev' || k === 'history-next') {
      if (matches) {
        st.slashIndex = (this._clampSlash(matches) + (k === 'history-prev' ? -1 : 1) + matches.length) % matches.length;
        this.requestRender();
      } else if (mentionMenu) {
        mentionNav(k === 'history-prev' ? -1 : 1);
      } else if (k === 'history-prev') this.historyPrev();
      else this.historyNext();
      return;
    }
    if (k === 'up' || k === 'down') {
      if (matches) {
        st.slashIndex = (this._clampSlash(matches) + (k === 'up' ? -1 : 1) + matches.length) % matches.length;
        this.requestRender();
        return;
      }
      if (mentionMenu) {
        mentionNav(k === 'up' ? -1 : 1);
        return;
      }
      const typingOrHistory = st.input.value.length > 0 || st.input.historyIndex !== -1;
      if (!typingOrHistory && (st.maxScroll || 0) > 0) {
        // Empty prompt: Up/Down scroll the conversation instead of flipping
        // through recent prompts/commands. Ctrl+P / Ctrl+N always do history.
        this.scrollBy(k === 'up' ? 3 : -3);
        return;
      }
      if (k === 'up') this.historyPrev();
      else this.historyNext();
      return;
    }
    if (k === 'escape') {
      if (st.running) {
        this.abortRun();
      } else if (st.compacting) {
        this.abortRun();
      } else if (mentionMenu) {
        const inp = st.input;
        inp.value = inp.value.slice(0, mentionMenu.mention.start) + inp.value.slice(inp.cursor);
        inp.cursor = mentionMenu.mention.start;
        st.mentionIndex = 0;
        this.requestRender();
      } else if (st.editBranch) {
        st.editBranch = null;
        this.toast('Edit cancelled — history unchanged.', 'info', 1800);
        this.requestRender();
      } else if (st.input.value) {
        this.clearInput();
      } else if (st.scroll > 0) {
        st.scroll = 0;
        this.requestRender();
      }
      return;
    }
    if (k === 'ctrl-c') return this.handleCtrlC();
    if (k === 'ctrl-d') {
      if (st.input.value) this._applyEdit(Ed.deleteForward(st.input.value, st.input.cursor));
      else if (!st.running && !st.compacting) this.quit();
      else this.abortRun();
      return;
    }
    if (k === 'ctrl-r') {
      this.openHistorySearch();
      return;
    }
    if (k === 'ctrl-f') {
      this.openTranscriptFind();
      return;
    }
    if (k === 'ctrl-x') {
      this.openExternalEditor();
      return;
    }
    if (k === 'ctrl-o') {
      this.toggleVerboseAll();
      return;
    }
    if (k === 'ctrl-t') {
      this.toggleReasoningAll();
      return;
    }
    if (k === 'pageup' || k === 'wheel-up') return this.scrollBy(k === 'pageup' ? 10 : 3);
    if (k === 'pagedown' || k === 'wheel-down') return this.scrollBy(k === 'pagedown' ? -10 : -3);
  }

  // -------------------------------------------------------------------------
  // Reverse prompt history search (Ctrl+R)
  // -------------------------------------------------------------------------

  openExternalEditor() {
    const st = this.state;
    if (this.disposed || st.running || st.compacting || this._editorOpen) return;
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      const spec = resolveEditorCommand();
      this.toast(`External editor needs a real terminal (would run: ${spec.shell || spec.command}).`, 'warn', 3000);
      return;
    }
    const file = path.join(os.tmpdir(), `lemurix-prompt-${process.pid}.md`);
    try {
      fs.writeFileSync(file, st.input.value || '', { mode: 0o600 });
    } catch (err) {
      this.toast('Could not create a temp file for the editor: ' + (err?.message || err), 'warn', 2800);
      return;
    }
    this._editorOpen = true;
    this._suspendTerminal();
    let res = null;
    let spawnError = null;
    try {
      res = runEditorOnFile(file);
    } catch (err) {
      spawnError = err;
    } finally {
      this._resumeTerminal();
      this._editorOpen = false;
    }
    const edited = readEditedPrompt(file);
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    const failure = spawnError || res?.error;
    if (failure) {
      this.toast(`Could not launch your editor (${failure.message || 'spawn failed'}) — prompt unchanged.`, 'warn', 3200);
    } else if (res && res.status !== 0) {
      this.toast('Editor exited with an error — prompt unchanged.', 'warn', 2800);
    } else if (edited !== null && edited !== st.input.value) {
      st.input.value = edited;
      st.input.cursor = edited.length;
      st.input.historyIndex = -1;
      st.input.draft = '';
      st.slashIndex = 0;
      this.toast('Prompt updated from your editor.', 'success', 1600);
    }
    this.requestRender();
  }

  _suspendTerminal() {
    clearTimeout(this._renderTimer);
    this._renderTimer = null;
    try {
      process.stdin.removeListener('data', this._onData);
      process.stdin.pause();
    } catch {
      /* ignore */
    }
    try {
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
    } catch {
      /* ignore */
    }
    try {
      process.stdout.write('\x1b[?2004l' + (this.mouseEnabled ? '\x1b[?1006l\x1b[?1002l\x1b[?1000l' : '') + '\x1b[0m\x1b[?25h\x1b[?1049l');
    } catch {
      /* ignore */
    }
  }

  _resumeTerminal() {
    try {
      process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[?2004h' + (this.mouseEnabled ? '\x1b[?1000h\x1b[?1002h\x1b[?1006h' : '') + '\x1b[2J\x1b[H');
    } catch {
      /* ignore */
    }
    try {
      if (process.stdin.isTTY) process.stdin.setRawMode(true);
    } catch {
      /* ignore */
    }
    try {
      process.stdin.resume();
      process.stdin.on('data', this._onData);
    } catch {
      /* ignore */
    }
    if (!this.disposed) this.flush();
  }

  openContextOverlay() {
    const st = this.state;
    const report = buildContextReport({
      cwd: this.cwd,
      mode: st.mode,
      modelSpec: st.modelSpec,
      session: this.session,
      limit: st.context?.limit || 0,
      reportedTokens: st.context?.tokens || 0,
      theme: this.theme,
    });
    st.overlay = { type: 'context', scroll: 0, report };
    this.requestRender();
  }

  handleContextKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'context') return;
    const k = key.name;
    if (k === 'escape' || k === 'ctrl-c' || k === 'enter' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    const page = Math.max(1, (process.stdout.rows || 30) - 8);
    if (k === 'up' || k === 'history-prev' || k === 'wheel-up') ov.scroll = Math.max(0, (ov.scroll || 0) - 1);
    else if (k === 'down' || k === 'history-next' || k === 'wheel-down') ov.scroll = (ov.scroll || 0) + 1;
    else if (k === 'pageup') ov.scroll = Math.max(0, (ov.scroll || 0) - page);
    else if (k === 'pagedown') ov.scroll = (ov.scroll || 0) + page;
    else if (k === 'home') ov.scroll = 0;
    else if (k === 'end') ov.scroll = Number.MAX_SAFE_INTEGER;
    this.requestRender();
  }

  _taskSnapshot() {
    return listBackgroundTasks().map((t) => ({
      id: t.id, command: t.command, cwd: t.cwd, status: t.status,
      exitCode: t.exitCode, startedAt: t.startedAt, endedAt: t.endedAt,
    }));
  }

  openTasksOverlay() {
    this.state.overlay = { type: 'tasks', index: 0, tasks: this._taskSnapshot() };
    this.requestRender();
  }

  _refreshTasksOverlay() {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'tasks') return;
    ov.tasks = this._taskSnapshot();
    ov.index = ov.tasks.length ? Math.max(0, Math.min(ov.tasks.length - 1, ov.index || 0)) : 0;
  }

  handleTasksKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'tasks') return;
    const k = key.name;
    const tasks = ov.tasks || [];
    if (k === 'escape' || k === 'ctrl-c') {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'text' && key.text === 'r') { this._refreshTasksOverlay(); this.requestRender(); return; }
    if (k === 'up' || k === 'history-prev' || k === 'wheel-up' || (k === 'text' && key.text === 'k')) {
      if (tasks.length) ov.index = (ov.index - 1 + tasks.length) % tasks.length;
      this.requestRender();
      return;
    }
    if (k === 'down' || k === 'tab' || k === 'history-next' || k === 'wheel-down' || (k === 'text' && key.text === 'j')) {
      if (tasks.length) ov.index = (ov.index + 1) % tasks.length;
      this.requestRender();
      return;
    }
    const sel = tasks.length ? tasks[Math.max(0, Math.min(tasks.length - 1, ov.index || 0))] : null;
    if (!sel) return;
    if (k === 'text' && key.text === 'x') {
      const res = killBackgroundTask(sel.id);
      this.toast(res.message, res.ok ? 'info' : 'warn', 2400);
      this._refreshTasksOverlay();
      this.requestRender();
      return;
    }
    if (k === 'text' && key.text === 'c') {
      const removed = clearFinishedBackgroundTasks();
      this.toast(removed ? `Cleared ${removed} finished task${removed === 1 ? '' : 's'}.` : 'No finished tasks to clear.', 'info', 2000);
      this._refreshTasksOverlay();
      this.requestRender();
      return;
    }
    if (k === 'text' && key.text === 'o') {
      const live = getBackgroundTask(sel.id);
      if (!live) { this.toast(`Task #${sel.id} is gone.`, 'warn', 2000); this._refreshTasksOverlay(); this.requestRender(); return; }
      const lines = formatBackgroundTask(live, { tailChars: 20_000 }).split('\n');
      this.state.overlay = {
        type: 'diff', title: `Task #${live.id} output`, scroll: Number.MAX_SAFE_INTEGER,
        lines, summary: '', untracked: [], truncated: taskBufferTruncated(live), freshRepo: false,
      };
      this.requestRender();
    }
  }

  openMemoryOverlay() {
    const files = listInstructionFiles(this.cwd);
    const active = readProjectInstructions(this.cwd);
    const lines = [];
    for (const f of files) {
      const mark = f.exists ? (active?.file === f.rel ? '● active' : '○ present') : '○ missing';
      lines.push(`${mark}  ${f.rel}${f.exists ? `  (${f.bytes} bytes)` : ''}`);
    }
    lines.push('');
    if (active) {
      lines.push(`Active file: ${active.file} (first match wins; loaded into every system prompt)`);
      lines.push('');
      for (const line of active.text.split('\n')) lines.push(line);
    } else {
      lines.push('No project instructions found yet.');
      lines.push('Create LEMURIX.md with conventions for future sessions, or run /init.');
      lines.push('Tip: /remember <note> saves a durable note into LEMURIX.md.');
    }
    this.state.overlay = { type: 'diff', title: 'Project memory', scroll: 0, lines, summary: '', untracked: [], truncated: false, freshRepo: false };
    this.requestRender();
  }

  handleRememberCommand(args) {
    const note = String(args || '').trim();
    if (!note) {
      this.toast('Usage: /remember <note> — saved to project memory (LEMURIX.md).', 'warn', 2800);
      return;
    }
    if (this.state.mode === 'plan') {
      this.toast('Plan mode is read-only — switch modes (Shift+Tab) before /remember.', 'warn', 3000);
      return;
    }
    try {
      const { file, created } = rememberNote(this.cwd, note);
      this.toast(created ? `Created ${file} with your note — applies from your next message.` : `Remembered in ${file} — applies from your next message.`, 'success', 3000);
    } catch (err) {
      this.toast('Could not save note: ' + (err?.message || err), 'warn', 3000);
    }
    this.requestRender();
  }

  handlePlanCommand() {
    if (this.state.mode === 'plan') {
      this.setMode('ask');
      this.toast('Plan mode off — Ask mode: edits and commands will ask for approval.', 'info', 2800);
    } else {
      this.setMode('plan');
    }
  }

  openDiffOverlay() {
    const res = getWorkingTreeDiff(this.cwd);
    if (res.error === 'not-a-repo') {
      this.toast('Not a git repository — /diff shows uncommitted changes inside a git work tree.', 'warn', 3400);
      return;
    }
    this.state.overlay = { type: 'diff', scroll: 0, ...res };
    this.requestRender();
  }

  handleDiffKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'diff') return;
    const k = key.name;
    if (k === 'escape' || k === 'ctrl-c' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    const page = Math.max(1, (process.stdout.rows || 30) - 8);
    if (k === 'up' || k === 'history-prev' || k === 'wheel-up') ov.scroll = Math.max(0, (ov.scroll || 0) - 1);
    else if (k === 'down' || k === 'history-next' || k === 'wheel-down') ov.scroll = (ov.scroll || 0) + 1;
    else if (k === 'pageup') ov.scroll = Math.max(0, (ov.scroll || 0) - page);
    else if (k === 'pagedown') ov.scroll = (ov.scroll || 0) + page;
    else if (k === 'home') ov.scroll = 0;
    else if (k === 'end') ov.scroll = Number.MAX_SAFE_INTEGER;
    this.requestRender();
  }

  openHistorySearch() {
    const st = this.state;
    const history = st.input.history || [];
    if (!history.length) {
      this.toast('No prompt history yet.', 'info', 1800);
      return;
    }
    st.historySearch = { query: '', matches: history.slice().reverse(), index: 0, restore: st.input.value, restoreCursor: st.input.cursor };
    this.requestRender();
  }

  _refreshHistorySearch(query) {
    const hs = this.state.historySearch;
    if (!hs) return;
    const q = String(query || '').trim().toLowerCase();
    const history = (this.state.input.history || []).slice().reverse();
    hs.query = String(query || '');
    hs.matches = q ? history.filter((t) => String(t).toLowerCase().includes(q)) : history;
    hs.index = 0;
    this.requestRender();
  }

  handleHistorySearchKey(key) {
    const hs = this.state.historySearch;
    if (!hs) return;
    const k = key.name;
    const n = hs.matches.length;
    const sel = Math.max(0, Math.min(Math.max(0, n - 1), hs.index || 0));
    if (k === 'escape' || k === 'ctrl-c' || k === 'ctrl-g') {
      this.state.input.value = hs.restore || '';
      this.state.input.cursor = Math.min(hs.restoreCursor || 0, this.state.input.value.length);
      this.state.input.historyIndex = -1;
      this.state.historySearch = null;
      this.requestRender();
      return;
    }
    if (k === 'ctrl-r' || k === 'up' || k === 'history-prev') {
      if (n) hs.index = (sel + 1) % n;
      this.requestRender();
      return;
    }
    if (k === 'down' || k === 'history-next') {
      if (n) hs.index = (sel - 1 + n) % n;
      this.requestRender();
      return;
    }
    if (k === 'text' || k === 'paste') {
      this._refreshHistorySearch(hs.query + sanitizeTerminal(key.text || '').replace(/\s+/g, ' '));
      return;
    }
    if (k === 'backspace') {
      this._refreshHistorySearch([...(hs.query || '')].slice(0, -1).join(''));
      return;
    }
    if (k === 'ctrl-u') {
      this._refreshHistorySearch('');
      return;
    }
    if (k === 'enter' && n) {
      const text = hs.matches[sel];
      const inp = this.state.input;
      inp.value = text;
      inp.cursor = text.length;
      inp.historyIndex = -1;
      inp.draft = '';
      this.state.slashIndex = 0;
      this.state.historySearch = null;
      this.requestRender();
    }
  }

  // -------------------------------------------------------------------------
  // Transcript find (Ctrl+F)
  // -------------------------------------------------------------------------

  openTranscriptFind() {
    const st = this.state;
    if (st.historySearch) st.historySearch = null;
    st.transcriptSearch = { query: '', index: 0 };
    st._find = null;
    this.requestRender();
  }

  _setFindQuery(q) {
    const ts = this.state.transcriptSearch;
    if (!ts) return;
    ts.query = q;
    ts.index = 0;
    this.flush(); // recompute _find matches for the new query
    this._jumpToFindMatch(0);
    this.requestRender();
  }

  _jumpToFindMatch(dir) {
    const ts = this.state.transcriptSearch;
    const f = this.state._find;
    if (!ts || !f || !f.matches?.length) return;
    const n = f.matches.length;
    ts.index = (((ts.index || 0) + dir) % n + n) % n;
    const row = f.matches[ts.index].row;
    const maxStart = Math.max(0, f.total - f.bodyH);
    const start = Math.max(0, Math.min(maxStart, row - Math.floor(f.bodyH / 3)));
    this.state.scroll = Math.max(0, f.maxScroll - start);
  }

  handleTranscriptSearchKey(key) {
    const ts = this.state.transcriptSearch;
    if (!ts) return;
    const k = key.name;
    const close = () => {
      this.state.transcriptSearch = null;
      this.state._find = null;
      this.requestRender();
    };
    if (k === 'escape' || k === 'ctrl-c' || k === 'ctrl-g') { close(); return; }
    if (k === 'enter' || k === 'ctrl-n') { this._jumpToFindMatch(1); this.requestRender(); return; }
    if (k === 'ctrl-p') { this._jumpToFindMatch(-1); this.requestRender(); return; }
    if (k === 'pageup' || k === 'wheel-up') return this.scrollBy(k === 'pageup' ? 10 : 3);
    if (k === 'pagedown' || k === 'wheel-down') return this.scrollBy(k === 'pagedown' ? -10 : -3);
    if (k === 'up') return this.scrollBy(3);
    if (k === 'down') return this.scrollBy(-3);
    if (k === 'home') { this.state.scroll = this.state.maxScroll || 0; this.requestRender(); return; }
    if (k === 'end') { this.state.scroll = 0; this.requestRender(); return; }
    if (k === 'backspace') { this._setFindQuery([...(ts.query || '')].slice(0, -1).join('')); return; }
    if (k === 'ctrl-u') { this._setFindQuery(''); return; }
    if (k === 'text' || k === 'paste') {
      this._setFindQuery((ts.query || '') + sanitizeTerminal(key.text || '').replace(/[\r\n]+/g, ' '));
      return;
    }
  }

  // -------------------------------------------------------------------------
  // Undo last exchange (/undo)
  // -------------------------------------------------------------------------

  /**
   * Persist one item's click-toggle state onto its backing session message
   * (reasoningExpanded / detailsExpanded) so a resumed session restores the
   * same expanded/collapsed view. Best-effort: the ordinal match is verified
   * against item content / tool call id, so an aborted partial turn can
   * never shift flags onto the wrong message.
   */
  _persistExpandedItem(itemIndex, kind, save = true) {
    const done = this._applyExpandedToMessage(itemIndex, kind);
    if (done && save) {
      try { this.store.save(this.session); } catch { /* best effort */ }
    }
    return done;
  }

  _persistAllExpanded() {
    const st = this.state;
    let changed = false;
    (st.items || []).forEach((item, idx) => {
      if (item.type === 'assistant' && item.reasoning && item.expanded !== undefined) {
        changed = this._applyExpandedToMessage(idx, 'reasoning') || changed;
      } else if (item.type === 'tool' && item.expanded !== undefined) {
        changed = this._applyExpandedToMessage(idx, 'tool') || changed;
      }
    });
    if (changed) {
      try { this.store.save(this.session); } catch { /* best effort */ }
    }
  }

  _applyExpandedToMessage(itemIndex, kind) {
    const st = this.state;
    const item = (st.items || [])[itemIndex];
    if (!item || !this.session) return false;
    const isReasoning = kind === 'reasoning';
    const role = isReasoning ? 'assistant' : 'tool';
    const field = isReasoning ? 'reasoningExpanded' : 'detailsExpanded';
    const itemType = isReasoning ? 'assistant' : 'tool';
    let ordinal = -1;
    let count = 0;
    for (let i = 0; i <= itemIndex; i++) {
      if (st.items[i].type === itemType) ordinal = count++;
    }
    if (ordinal < 0) return false;
    const msgs = this.session.messages || [];
    let seen = -1;
    for (const m of msgs) {
      if (m.role !== role || ++seen !== ordinal) continue;
      if (isReasoning) {
        if (String(m.content || '') !== String(item.text || '')) return false;
      } else if (item.callId && m.tool_call_id !== item.callId) {
        return false;
      }
      if (item.expanded === undefined) delete m[field];
      else m[field] = Boolean(item.expanded);
      return true;
    }
    return false;
  }

  /**
   * Branch editing: clicking a past user message's header loads it into the
   * composer. Nothing is truncated until the edited text is actually sent
   * (submitInput calls _applyEditBranch), so abandoning the edit — Esc, or
   * clearing the composer — leaves history intact.
   */
  _beginEditFromMessage(itemIndex) {
    const st = this.state;
    if (st.running || st.compacting) {
      this.toast('Agent is busy — press Esc to cancel first.', 'warn', 2200);
      return;
    }
    const item = (st.items || [])[itemIndex];
    if (!item || item.type !== 'user') return;
    st.editBranch = { itemIndex };
    const prompt = String(item.text || '');
    st.input.value = prompt;
    st.input.cursor = prompt.length;
    st.input.historyIndex = -1;
    st.input.draft = '';
    st.selection = null;
    st.scroll = 0;
    this.toast('Editing this message — sending replaces everything after it. Esc cancels.', 'info', 3400);
    this.requestRender();
  }

  /** Apply a pending branch edit: drop every message/item from the branched user turn onward. */
  _applyEditBranch() {
    const st = this.state;
    const branch = st.editBranch;
    st.editBranch = null;
    if (!branch || !this.session) return;
    const itemIndex = branch.itemIndex;
    const items = st.items || [];
    if (!items[itemIndex] || items[itemIndex].type !== 'user') return;
    let ordinal = -1;
    let count = 0;
    for (let i = 0; i <= itemIndex; i++) {
      if (items[i].type === 'user') ordinal = count++;
    }
    if (ordinal < 0) return;
    const msgs = this.session.messages || [];
    let seen = -1;
    let msgIdx = -1;
    for (let i = 0; i < msgs.length; i++) {
      if (msgs[i].role === 'user' && ++seen === ordinal) { msgIdx = i; break; }
    }
    if (msgIdx >= 0) this.session.messages = msgs.slice(0, msgIdx);
    st.items = items.slice(0, itemIndex);
    try { st.context.tokens = messagesTokens(this.session.messages); } catch { /* best effort */ }
    st.scroll = 0;
    st.selection = null;
  }

  /** Run git in the workspace; resolves stdout, or null on any failure. */
  _git(args) {
    return new Promise((resolve) => {
      execFile('git', ['-C', this.cwd, ...args], { encoding: 'utf8', timeout: 20_000, maxBuffer: 1_048_576 }, (err, stdout) => {
        resolve(err ? null : String(stdout || ''));
      });
    });
  }

  /**
   * Snapshot tracked files before an agent turn (`git stash create` makes
   * a commit object without touching the worktree or index). Returns the
   * hash, or null outside a git repo / on a clean tree. Keeps the last 20.
   */
  async _createCheckpoint(prompt) {
    try {
      const inside = await this._git(['rev-parse', '--is-inside-work-tree']);
      if (!inside || !inside.trim()) return null;
      const out = await this._git(['stash', 'create', '-m', 'lemurix checkpoint']);
      const hash = (out || '').trim().split('\n')[0];
      if (!/^[0-9a-f]{7,64}$/i.test(hash) || !this.session) return null;
      const list = [...(this.session.checkpoints || []), { hash, at: Date.now(), prompt: truncate(String(prompt || ''), 80) }];
      this.session.checkpoints = list.slice(-20);
      try { this.store.save(this.session); } catch { /* best effort */ }
      return hash;
    } catch {
      return null;
    }
  }

  /** Restore tracked files to a checkpoint (untracked files untouched). */
  async _restoreCheckpoint(hash) {
    const out = await this._git(['checkout', hash, '--', '.']);
    return out !== null;
  }

  openRewindOverlay() {
    const rows = [...(this.session?.checkpoints || [])].reverse();
    this.state.overlay = { type: 'rewind', rows, index: 0, scroll: 0, armed: null };
    this.requestRender();
  }

  handleRewindKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'rewind') return;
    const k = key.name;
    const rows = ov.rows || [];
    const clamp = () => { ov.index = Math.max(0, Math.min(Math.max(0, rows.length - 1), ov.index || 0)); };
    if (k === 'escape' || k === 'ctrl-c' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'up' || k === 'wheel-up' || k === 'history-prev') { ov.index = (ov.index || 0) - 1; ov.armed = null; clamp(); }
    else if (k === 'down' || k === 'wheel-down' || k === 'history-next') { ov.index = (ov.index || 0) + 1; ov.armed = null; clamp(); }
    else if (k === 'pageup') { ov.index = (ov.index || 0) - 10; ov.armed = null; clamp(); }
    else if (k === 'pagedown') { ov.index = (ov.index || 0) + 10; ov.armed = null; clamp(); }
    else if (k === 'home') { ov.index = 0; ov.armed = null; clamp(); }
    else if (k === 'end') { ov.index = rows.length - 1; ov.armed = null; clamp(); }
    else if (k === 'enter') {
      const row = rows[Math.max(0, Math.min(rows.length - 1, ov.index || 0))];
      if (!row) return;
      if (ov.armed !== row.hash) {
        ov.armed = row.hash;
        this.toast('Press Enter again to restore tracked files to this checkpoint.', 'warn', 3200);
        this.requestRender();
        return;
      }
      this.state.overlay = null;
      this.requestRender();
      this._runAsync((async () => {
        const ok = await this._restoreCheckpoint(row.hash);
        if (this.disposed) return;
        this.toast(
          ok
            ? 'Files restored to checkpoint — untracked files untouched. Review with /diff.'
            : 'Restore failed — the working tree may have conflicts. Check git status.',
          ok ? 'success' : 'error', 4200);
        this.requestRender();
      })());
      return;
    } else return;
    this.requestRender();
  }

  undoLastExchange() {
    const st = this.state;
    if (st.running || st.compacting) {
      this.toast('Agent is busy — press Esc to cancel first.', 'warn', 2200);
      return;
    }
    if (st.overlay) {
      this.toast('Close the current overlay first (Esc).', 'warn', 2000);
      return;
    }
    const msgs = this.session?.messages || [];
    let idx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') { idx = i; break; }
    }
    if (idx < 0) {
      this.toast('Nothing to undo yet.', 'info', 1800);
      return;
    }
    const undone = msgs[idx];
    this.session.messages = msgs.slice(0, idx);
    try { this.store.save(this.session); } catch { /* best effort */ }
    // Mirror in the transcript: drop everything from the last user item on.
    let itemIdx = -1;
    for (let i = st.items.length - 1; i >= 0; i--) {
      if (st.items[i].type === 'user') { itemIdx = i; break; }
    }
    if (itemIdx >= 0) st.items = st.items.slice(0, itemIdx);
    st.scroll = 0;
    st.selection = null;
    st.editBranch = null;
    // Restore the undone prompt (as typed, before @mention expansion).
    const prompt = String(undone.displayText || undone.content || '');
    st.input.value = prompt;
    st.input.cursor = prompt.length;
    st.input.historyIndex = -1;
    st.input.draft = '';
    st.slashIndex = 0;
    // Recount context exactly like session load does.
    const lastAssistant = [...this.session.messages].reverse().find((m) => m.role === 'assistant' && m.usage);
    st.context.tokens = this.session.messages.length
      ? Math.max(lastAssistant?.usage?.totalTokens || 0, estimateTokens(this.session.messages))
      : 0;
    this.toast('Undid the last exchange — prompt restored in the composer.', 'success', 2400);
    this.requestRender();
  }

  _applyEdit(res) {
    const inp = this.state.input;
    inp.value = res.value;
    inp.cursor = res.cursor;
    inp.historyIndex = -1;
    inp.draft = '';
    this.state.slashIndex = 0;
    this.requestRender();
  }

  _applyCursor(res) {
    const inp = this.state.input;
    inp.value = res.value;
    inp.cursor = res.cursor;
    this.requestRender();
  }

  clearInput() {
    const inp = this.state.input;
    inp.value = '';
    inp.cursor = 0;
    inp.historyIndex = -1;
    inp.draft = '';
    this.state.slashIndex = 0;
    this.requestRender();
  }

  _ensureFileIndex() {
    if (this.state.fileIndex != null) return;
    try {
      this.state.fileIndex = listWorkspaceFiles(this.cwd);
    } catch {
      this.state.fileIndex = [];
    }
  }

  _completeMention(menu) {
    const st = this.state;
    const inp = st.input;
    const file = menu.matches[menu.sel];
    if (!file) return;
    const before = inp.value.slice(0, menu.mention.start);
    const after = inp.value.slice(inp.cursor);
    const insert = `@${file} `;
    inp.value = before + insert + after;
    inp.cursor = before.length + insert.length;
    inp.historyIndex = -1;
    inp.draft = '';
    st.mentionIndex = 0;
    st.slashIndex = 0;
    this.requestRender();
  }

  insertInput(text, { paste = false } = {}) {
    const inp = this.state.input;
    let t = sanitizeTerminal(paste ? text : String(text ?? ''));
    t = t.replace(/\t/g, '    ');
    if (inp.value.length + t.length > 120_000) {
      this.toast('Input is too long.', 'warn', 2000);
      return;
    }
    this._applyEdit(Ed.insertAt(inp.value, inp.cursor, t));
    if (this.state.fileIndex == null && activeMention(inp.value, inp.cursor)) this._ensureFileIndex();
  }

  historyPrev() {
    const inp = this.state.input;
    const h = inp.history;
    if (!h.length) return;
    if (inp.historyIndex === -1) {
      inp.draft = inp.value;
      inp.historyIndex = h.length - 1;
    } else if (inp.historyIndex > 0) inp.historyIndex--;
    inp.value = h[inp.historyIndex];
    inp.cursor = inp.value.length;
    this.state.slashIndex = 0;
    this.requestRender();
  }

  historyNext() {
    const inp = this.state.input;
    if (inp.historyIndex === -1) return;
    if (inp.historyIndex < inp.history.length - 1) {
      inp.historyIndex++;
      inp.value = inp.history[inp.historyIndex];
    } else {
      inp.historyIndex = -1;
      inp.value = inp.draft || '';
    }
    inp.cursor = inp.value.length;
    this.state.slashIndex = 0;
    this.requestRender();
  }

  scrollBy(delta) {
    const max = Math.max(0, this.state.maxScroll || 0);
    this.state.scroll = Math.max(0, Math.min(max, (this.state.scroll || 0) + delta));
    this.requestRender();
  }

  handleCtrlC() {
    const now = Date.now();
    const st = this.state;
    if (st.running || st.compacting) {
      this.abortRun();
      st.lastCtrlC = now;
      return;
    }
    if (st.input.value) {
      this.clearInput();
      this.toast('Input cleared — Ctrl+C again to quit', 'info', 1600);
      st.lastCtrlC = now;
      return;
    }
    if (now - (st.lastCtrlC || 0) < 1200) {
      this.quit();
      return;
    }
    st.lastCtrlC = now;
    this.toast('Press Ctrl+C again to quit · Ctrl+D also quits', 'info', 1600);
  }

  abortRun() {
    const st = this.state;
    if (st.overlay?.type === 'queue') st.overlay = null;
    if (this._shellAbort) {
      this._shellAbort.abort();
      this.toast('Cancelling shell command…', 'warn', 1400);
    } else if (st.runAbort) {
      st.runAbort.abort();
      const dropped = (st.queued || []).length;
      st.queued = [];
      this.toast(dropped ? `Cancelling… (${dropped} queued message${dropped === 1 ? '' : 's'} dropped)` : 'Cancelling…', 'warn', 1400);
    } else if (st.compactAbort) {
      st.compactAbort.abort();
      this.toast('Cancelling compaction…', 'warn', 1200);
    }
  }

  _runAsync(promise) {
    Promise.resolve(promise).catch((err) => {
      if (this.disposed) return;
      this.state.items.push({ type: 'notice', level: 'error', text: sanitizeTerminal(err?.message || String(err)) });
      this.requestRender();
    });
  }

  _needsProviderSetup() {
    const st = this.state;
    if (st.catalogLoading) return false;
    if (st.modelSpec && st.modelSpec !== 'auto') return false;
    const chips = st.chips || [];
    return chips.length > 0 && chips.every((c) => c.state !== 'connected');
  }

  /**
   * `!command` direct shell: runs a user-typed command without the model
   * and appends the call + output to the session, so the next turn can
   * see what happened. Blocked in Plan mode and by the catastrophic
   * classifier; Esc aborts via abortRun.
   */
  async runDirectShell(command) {
    const st = this.state;
    if (!this.session) this.session = newSession({ cwd: this.cwd, model: st.modelSpec, mode: st.mode });
    const id = `sh${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
    const item = {
      type: 'tool', id, callId: id, name: 'run_command',
      summary: `$ ${command}`, status: 'running',
      startedAt: Date.now(), durationMs: 0, content: '', liveOutput: '',
      meta: { kind: 'command' },
    };
    st.items.push(item);
    const toolMsg = { role: 'tool', tool_call_id: id, name: 'run_command', content: '', meta: { kind: 'command' }, at: Date.now() };
    this.session.messages.push(
      { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command }) } }] },
      toolMsg,
    );
    const ac = new AbortController();
    this._shellAbort = ac;
    st.running = true;
    st.scroll = 0;
    this.requestRender();
    const started = Date.now();
    let res;
    try {
      res = await executeTool('run_command', { command }, {
        cwd: this.cwd,
        sessionId: this.session.id,
        signal: ac.signal,
        extraRoots: this.permissions?.extraRoots || [],
        onToolOutput: ({ text }) => {
          item.liveOutput = (item.liveOutput + text).slice(-200_000);
          this.requestRender();
        },
      });
    } catch (err) {
      res = { ok: false, content: `Error: ${err?.message || String(err)}`, meta: {}, isError: true };
    }
    const durationMs = Date.now() - started;
    this._shellAbort = null;
    st.running = false;
    item.status = res.isError ? 'error' : 'ok';
    item.durationMs = durationMs;
    item.content = res.content || '';
    item.liveOutput = item.content;
    item.meta = { kind: 'command', command, exitCode: res.meta?.exitCode ?? (res.isError ? 1 : 0), durationMs };
    toolMsg.content = item.content;
    toolMsg.meta = item.meta;
    try { this.store.save(this.session); } catch { /* best effort */ }
    this.requestRender();
  }

  async submitInput() {
    const st = this.state;
    const inp = st.input;
    const text = inp.value.trim();
    if (!text) return;
    if (st.running) {
      if (text.startsWith('/')) {
        this.toast('Slash commands are unavailable while the agent is running.', 'warn', 2000);
        return;
      }
      if (st.queued.length >= 3) {
        this.toast('Queue is full (3 messages) — press Esc to cancel the run.', 'warn', 2200);
        return;
      }
      if (inp.history[inp.history.length - 1] !== text) {
        inp.history.push(text);
        if (inp.history.length > 100) inp.history.shift();
      }
      st.editBranch = null;
      st.queued.push(text);
      inp.value = '';
      inp.cursor = 0;
      inp.historyIndex = -1;
      inp.draft = '';
      this.toast(`Queued message ${st.queued.length}/3 · Esc cancels the run`, 'info', 2000);
      this.requestRender();
      return;
    }
    if (st.compacting) {
      this.toast('Compacting… press Esc to cancel first.', 'warn', 2000);
      return;
    }
    if (!text.startsWith('/') && !text.startsWith('!') && this._needsProviderSetup()) {
      // First-run dead end avoided: instead of failing the turn after the
      // user hits Enter, open provider setup and keep their typed draft.
      this.handleLoginCommand('');
      this.toast('Connect a provider first — your message is still in the composer.', 'warn', 3400);
      return;
    }
    if (inp.history[inp.history.length - 1] !== text) {
      inp.history.push(text);
      if (inp.history.length > 100) inp.history.shift();
    }
    inp.historyIndex = -1;
    inp.draft = '';
    inp.value = '';
    inp.cursor = 0;
    st.slashIndex = 0;
    st.scroll = 0;
    if (text.startsWith('/')) {
      await this.runSlash(text);
      return;
    }
    if (text.startsWith('!')) {
      const command = text.slice(1).trim();
      if (!command) {
        this.toast('Type a command after ! — e.g. !git status', 'warn', 2000);
        return;
      }
      if (st.mode === 'plan') {
        this.toast('Shell commands are blocked in Plan mode — press Shift+Tab to switch mode.', 'warn', 3000);
        return;
      }
      const cls = classifyCommand(command);
      if (cls.level === 'blocked') {
        this.toast(`Blocked (${cls.reason || 'dangerous command'}): ${truncate(command, 60)}`, 'error', 3600);
        return;
      }
      await this.runDirectShell(command);
      return;
    }
    this._applyEditBranch();
    await this.startAgentTurn(text);
  }

  // -------------------------------------------------------------------------
  // Slash commands
  // -------------------------------------------------------------------------

  async runSlash(raw) {
    const parsed = parseSlash(raw);
    if (!parsed) return;
    const cmd = findCommand(parsed.name);
    if (!cmd) {
      const custom = this._customCommands?.get(parsed.name);
      if (custom) {
        if (this.state.running || this.state.compacting) {
          this.toast('Agent is busy — wait for the current run, then retry.', 'warn', 2600);
          return;
        }
        const text = expandCustomCommand(custom.prompt, parsed.rawArgs);
        this._runAsync(this.startAgentTurn(text, { displayText: `/${parsed.name}${parsed.rawArgs ? ` ${truncate(parsed.rawArgs, 60)}` : ''}` }));
        return;
      }
      this.toast(`Unknown command /${parsed.name} — type /help for the list.`, 'warn', 2600);
      return;
    }
    const args = parsed.rawArgs;
    switch (cmd.name) {
      case 'help':
        this.openHelpOverlay();
        break;
      case 'model':
        await this.handleModelCommand(args);
        break;
      case 'retry':
        this.retryLastTurn();
        break;
      case 'undo':
        this.undoLastExchange();
        break;
      case 'rewind':
        this.openRewindOverlay();
        break;
      case 'btw':
        await this.handleBtwCommand(args);
        break;
      case 'queue':
        this.openQueueOverlay();
        break;
      case 'diff':
        this.openDiffOverlay();
        break;
      case 'edit':
        this.openExternalEditor();
        break;
      case 'context':
        this.openContextOverlay();
        break;
      case 'tasks':
        this.openTasksOverlay();
        break;
      case 'memory':
        this.openMemoryOverlay();
        break;
      case 'remember':
        this.handleRememberCommand(args);
        break;
      case 'plan':
        this.handlePlanCommand();
        break;
      case 'login':
        this.handleLoginCommand(args);
        break;
      case 'logout':
        await this.handleLogoutCommand(args);
        break;
      case 'keys':
        await this.handleKeysCommand(args);
        break;
      case 'mode':
        this.handleModeCommand(args);
        break;
      case 'new':
        this.newSessionAction();
        break;
      case 'resume':
        if (args) this.loadSession(args);
        else this.openSessionsOverlay();
        break;
      case 'sessions':
        this.openSessionsOverlay();
        break;
      case 'compact':
        await this.compactConversation();
        break;
      case 'init':
        if (this.state.mode === 'plan') this.toast('Plan mode is read-only — switch modes (Shift+Tab) before /init.', 'warn', 3000);
        else this._runAsync(this.startAgentTurn(INIT_PROMPT, { displayText: '/init' }));
        break;
      case 'prime':
        this._runAsync(this.startAgentTurn(buildPrimeContext(this.cwd), { displayText: '/prime' }));
        break;
      case 'export':
        this.handleExport(args);
        break;
      case 'add-dir':
        this.handleAddDir(args);
        break;
      case 'providers':
        this.handleProvidersInfo();
        break;
      case 'health':
        this.openHealthOverlay();
        break;
      case 'limits':
        await this.handleLimitsCommand();
        break;
      case 'status':
        this.handleStatusInfo();
        break;
      case 'usage':
        this.openUsageOverlay();
        break;
      case 'audit':
        this.openAuditOverlay();
        break;
      case 'trust':
        this.handleTrustCommand(args);
        break;
      case 'commit':
        await this.handleCommitCommand(args);
        break;
      case 'pr':
        await this.handlePrCommand(args);
        break;
      case 'fork':
        this.handleForkCommand(args);
        break;
      case 'mcp':
        this.handleMcpCommand();
        break;
      case 'verbose':
        this.toggleVerboseAll();
        break;
      case 'think':
        this.toggleReasoningAll();
        break;
      case 'theme':
        this.handleThemeCommand(args);
        break;
      case 'copy':
        this.copyLastAnswer();
        break;
      case 'quit':
        this.quit();
        break;
      default:
        break;
    }
  }

  handleModeCommand(args) {
    const a = args.trim().toLowerCase();
    if (!a) {
      this.cycleMode();
      return;
    }
    if (!MODES.includes(a)) {
      this.toast('Usage: /mode [ask|auto|plan]', 'warn', 2200);
      return;
    }
    this.setMode(a);
  }

  cycleMode() {
    this.setMode(nextMode(this.state.mode));
  }

  setMode(mode) {
    const m = normalizeMode(mode);
    this.state.mode = m;
    this.permissions.setMode(m);
    if (this.session) this.session.mode = m;
    try {
      this.store.save(this.session);
    } catch {
      /* saving is best-effort here */
    }
    const info = MODE_INFO[m];
    this.toast(`${info.title}: ${info.description}`, m === 'plan' ? 'info' : 'success', 2800);
    this.requestRender();
  }

  handleLoginCommand(args) {
    const a = args.trim();
    const providers = getProviders(this.config).filter((p) => !p.invalid);
    if (!a) {
      this._loginReturn = null;
      this.state.overlay = { type: 'login', stage: 'pick', providers: this.buildLoginProviders(), index: 0, afterLogin: null };
      this.requestRender();
      return;
    }
    const provider = findProvider(providers, a);
    if (!provider) {
      this.toast(`Unknown provider "${truncate(a, 24)}". Try /login to pick from a list.`, 'warn', 2600);
      return;
    }
    this._loginReturn = null;
    this._openLoginForProvider(provider, null);
  }

  buildLoginProviders() {
    return getProviders(this.config)
      .filter((p) => !p.invalid)
      .map((p) => {
        const res = this.state.catalog?.byProvider[p.id];
        const st = providerState(p, res);
        return {
          id: p.id,
          name: p.name,
          tierLabel: p.tierLabel || p.tier,
          state: st.state === 'connected' ? 'connected' : st.state === 'offline' ? 'offline' : 'unconfigured',
          sourceLabel: st.sourceLabel,
        };
      });
  }

  _openLoginForProvider(provider, afterSpec) {
    const st = this.state;
    if (!provider.requiresKey && !provider.needsAccountId) {
      // Keyless/local endpoint: an API key is optional — some gateways
      // (auth-required proxies, paid tiers) reject keyless calls. Offer the
      // optional-key stage; an empty entry falls back to plain verification.
      const prev = st.overlay;
      if (prev && (prev.type === 'model' || prev.type === 'keys')) this._loginReturn = { overlay: prev };
      st.overlay = {
        type: 'login',
        stage: 'optkey',
        provider,
        inputs: { key: '', accountId: '' },
        busy: false,
        error: null,
        afterLogin: afterSpec ? { spec: afterSpec } : null,
      };
      this.requestRender();
      return;
    }
    const prev = st.overlay;
    if (prev && (prev.type === 'model' || prev.type === 'keys')) this._loginReturn = { overlay: prev };
    st.overlay = {
      type: 'login',
      stage: 'key',
      provider,
      inputs: { key: '', accountId: (process.env[provider.accountIdEnv || ''] || '').trim() },
      busy: false,
      error: null,
      afterLogin: afterSpec ? { spec: afterSpec } : null,
    };
    this.requestRender();
  }

  async _connectLocal(provider, afterSpec) {
    this.toast(`Checking ${provider.name}…`, 'info', 1600);
    try {
      const cred = getCredential(provider);
      const v = await validateCredential(provider, { key: cred.key || '', accountId: cred.accountId || '' }, { timeoutMs: 3500 });
      if (this.disposed) return;
      if (v.ok) {
        const res = await this.refreshProviderModels(provider, { refresh: true });
        const n = res?.models?.length ?? v.modelCount ?? 0;
        if (afterSpec) {
          this.applyModel(afterSpec);
          this._loginReturn = null;
          this.toast(`${provider.name} is ready · using ${truncate(afterSpec, 36)}`, 'success', 3200);
        } else {
          this.toast(`${provider.name} is ready · ${n} model${n === 1 ? '' : 's'}`, 'success', 2800);
        }
      } else {
        this.toast(`${provider.name} is not reachable: ${v.error || 'check the local server'}`, 'error', 4200);
      }
    } catch (err) {
      if (this.disposed) return;
      this.toast(`${provider.name} check failed: ${err.message}`, 'error', 4200);
    }
  }

  closeLoginBack() {
    if (this._oauthAbort) {
      try {
        this._oauthAbort.abort();
      } catch {
        /* ignore */
      }
      this._oauthAbort = null;
    }
    const ret = this._loginReturn;
    this._loginReturn = null;
    if (ret?.overlay) {
      this.state.overlay = ret.overlay;
    } else {
      this.state.overlay = null;
    }
    this.requestRender();
  }

  startKeyStage(provider, afterLogin) {
    this.state.overlay = {
      type: 'login',
      stage: 'key',
      provider,
      inputs: { key: '', accountId: (process.env[provider.accountIdEnv || ''] || '').trim() },
      busy: false,
      error: null,
      afterLogin: afterLogin || null,
    };
    this.requestRender();
  }

  handleLoginKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'login') return;
    const k = key.name;
    if (ov.stage === 'pick') {
      const list = ov.providers || [];
      if (!list.length) {
        if (k === 'escape' || k === 'ctrl-c') this.closeLoginBack();
        return;
      }
      const sel = Math.max(0, Math.min(list.length - 1, ov.index || 0));
      if (k === 'up' || k === 'shift-tab' || k === 'wheel-up' || k === 'history-prev') {
        ov.index = (sel - 1 + list.length) % list.length;
        this.requestRender();
      } else if (k === 'down' || k === 'tab' || k === 'wheel-down' || k === 'history-next') {
        ov.index = (sel + 1) % list.length;
        this.requestRender();
      } else if (k === 'enter') {
        const row = list[sel];
        const provider = getProviders(this.config).find((p) => p.id === row.id);
        if (!provider) return;
        if (!provider.requiresKey && !provider.needsAccountId) {
          // Keyless endpoint: offer the optional-key stage instead of only
          // verifying reachability (auth-required gateways need a key).
          ov.stage = 'optkey';
          ov.provider = provider;
          ov.inputs = { key: '', accountId: '' };
          ov.error = null;
          this.requestRender();
        } else {
          this.startKeyStage(provider, ov.afterLogin);
        }
      } else if (k === 'escape' || k === 'ctrl-c') {
        this.closeLoginBack();
      }
      return;
    }

    // key / account stages
    if (k === 'ctrl-c') {
      this.closeLoginBack();
      return;
    }
    if (k === 'escape') {
      if (ov.busy) {
        this.closeLoginBack();
      } else if (ov.stage === 'account') {
        ov.stage = 'key';
        ov.error = null;
        this.requestRender();
      } else {
        this.closeLoginBack();
      }
      return;
    }
    if (k === 'ctrl-o' && ov.provider?.id === 'openrouter') {
      if (!ov.busy) this._runAsync(this.startOpenRouterOAuth());
      return;
    }
    if (ov.busy) return;
    const field = ov.stage === 'account' ? 'accountId' : 'key';
    if (k === 'text' || k === 'paste') {
      const t = sanitizeTerminal(key.text || '').replace(/\s+/g, '');
      if (t) {
        ov.inputs[field] = (ov.inputs[field] || '') + t;
        ov.error = null;
        this.requestRender();
      }
      return;
    }
    if (k === 'backspace') {
      const arr = [...(ov.inputs[field] || '')];
      arr.pop();
      ov.inputs[field] = arr.join('');
      ov.error = null;
      this.requestRender();
      return;
    }
    if (k === 'ctrl-u') {
      ov.inputs[field] = '';
      ov.error = null;
      this.requestRender();
      return;
    }
    if (k === 'enter') {
      this._runAsync(this.submitLoginInput());
    }
  }

  /**
   * OpenRouter browser sign-in (OAuth PKCE) started from the login modal with
   * Ctrl+O. On success the returned key is placed in the key field and goes
   * through the normal validation/save flow.
   */
  async startOpenRouterOAuth() {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'login' || ov.busy || ov.provider?.id !== 'openrouter') return;
    ov.busy = true;
    ov.oauth = true;
    ov.error = null;
    this.requestRender();
    const ac = new AbortController();
    this._oauthAbort = ac;
    let authUrl = '';
    try {
      const res = await openRouterOAuth({ keyLabel: 'Lemurix', timeoutMs: 180_000, signal: ac.signal, onUrl: (url) => { authUrl = url; } });
      if (this.disposed || this.state.overlay !== ov) return;
      ov.busy = false;
      ov.oauth = false;
      ov.inputs.key = res.key;
      await this.submitLoginInput();
    } catch (err) {
      if (this.disposed || this.state.overlay !== ov) return;
      ov.busy = false;
      ov.oauth = false;
      if (err?.name === 'AbortError' || err?.code === 'aborted') {
        this.requestRender();
        return;
      }
      const hint = authUrl && /timed out|browser/i.test(err?.message || '') ? ` If your browser did not open, visit: ${authUrl}` : '';
      ov.error = `${err?.message || 'Browser sign-in failed.'}${hint}`;
      this.requestRender();
    } finally {
      if (this._oauthAbort === ac) this._oauthAbort = null;
    }
  }

  async submitLoginInput() {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'login' || ov.busy) return;
    const provider = ov.provider;
    const key = (ov.inputs.key || '').trim();
    let accountId = (ov.inputs.accountId || '').trim();
    if (ov.stage === 'key') {
      if (!key && provider.requiresKey) {
        ov.error = 'Paste a key first.';
        this.requestRender();
        return;
      }
      if (provider.needsAccountId && !accountId) {
        ov.stage = 'account';
        ov.error = null;
        this.requestRender();
        return;
      }
    } else if (ov.stage === 'account') {
      if (!accountId) {
        ov.error = 'Enter your Account ID.';
        this.requestRender();
        return;
      }
      if (!key && provider.requiresKey) {
        ov.stage = 'key';
        ov.error = 'Paste your API token first.';
        this.requestRender();
        return;
      }
    }
    if (ov.stage === 'optkey' && !key) {
      // No key pasted: keyless providers stay keyless — just verify the
      // endpoint (no credential is stored, nothing is overwritten).
      const spec = ov.afterLogin?.spec || null;
      this.state.overlay = null;
      this._runAsync(this._connectLocal(provider, spec));
      return;
    }
    const credential = { key, accountId };
    ov.busy = true;
    ov.error = null;
    this.requestRender();
    let v;
    try {
      v = await validateCredential(provider, credential, { timeoutMs: 12_000 });
    } catch (err) {
      v = { ok: false, error: err?.message || String(err), code: 'error' };
    }
    if (this.disposed || this.state.overlay !== ov) return;
    ov.busy = false;

    if (v.ok || !['auth_error', 'config_error'].includes(v.code)) {
      // Success, or a non-auth issue (offline, no credits, rate limit): save and tell the user.
      try {
        addStoredCredential(provider.id, { key, ...(accountId ? { accountId } : {}) });
      } catch (err) {
        ov.error = 'Could not save credentials: ' + err.message;
        this.requestRender();
        return;
      }
      const refreshed = await this.refreshProviderModels(provider, { refresh: v.ok });
      if (this.disposed) return;
      const after = ov.afterLogin;
      const live = getProviders(this.config).find((p) => p.id === provider.id) || provider;
      const res = refreshed || this.state.catalog?.byProvider[provider.id];
      const liveModels = res?.models || [];
      const liveKnown = res && (res.source === 'live' || res.source === 'cache') && liveModels.length > 0;
      let chosenSpec = after?.spec || null;
      let replacedFrom = null;
      if (chosenSpec) {
        const wanted = parseModelSpec(chosenSpec);
        // A curated preview model may not exist in this account's live catalog
        // (e.g. Mistral 5 Flash on a tier without preview access). Never save
        // an unavailable model as the selected model after connecting.
        if (wanted.provider === provider.id && liveKnown && !liveModels.some((m) => m.id === wanted.model)) {
          const pick = liveModels.find((m) => m.recommended) || liveModels[0];
          if (pick) {
            replacedFrom = wanted.model;
            chosenSpec = `${provider.id}/${pick.id}`;
          }
        }
      }
      this.state.overlay = null;
      this._loginReturn = null;
      const mistralNote = provider.id === 'mistral' ? ' · API calls need a Mistral plan with API usage' : '';
      if (chosenSpec) {
        this.applyModel(chosenSpec);
        if (v.ok) {
          if (replacedFrom) {
            this.toast(`Connected to ${provider.name} · "${truncate(replacedFrom, 26)}" isn't in your plan's catalog — selected ${truncate(chosenSpec, 34)} instead${mistralNote}`, 'warn', 5600);
          } else {
            this.toast(`Connected to ${provider.name} · using ${truncate(chosenSpec, 36)}${mistralNote}`, provider.id === 'mistral' ? 'warn' : 'success', mistralNote ? 5200 : 3200);
          }
        } else {
          this.toast(`Saved ${provider.name} key (${v.code === 'payment_required' ? 'API needs credits' : 'not verified yet'}) · model set to ${truncate(chosenSpec, 28)}`, 'warn', 4200);
        }
      } else if (v.ok) {
        const count = liveKnown ? liveModels.length : v.modelCount || 0;
        if (provider.id === 'mistral') this.toast(`Connected to ${live.name} · ${count} models listed · API calls need a Mistral plan with API usage`, 'warn', 5200);
        else this.toast(`Connected to ${live.name} · ${count} model${count === 1 ? '' : 's'} ready`, 'success', 3000);
      } else if (v.code === 'payment_required') {
        this.toast(`Saved ${live.name} key — the API needs credits (HTTP 402). Mistral Free mode may not include API usage.`, 'warn', 4800);
      } else {
        this.toast(`Saved ${live.name} key, but it could not be verified: ${truncate(v.error || 'unknown error', 80)}`, 'warn', 4200);
      }
      this.updateContextLimit();
      this.requestRender();
      return;
    }

    // Auth/config error: stay in the modal and let the user fix it.
    ov.error = v.error || 'The key was rejected.';
    ov.inputs.key = '';
    if (ov.stage === 'account' && /account/i.test(ov.error)) ov.inputs.accountId = '';
    this.requestRender();
  }

  async handleModelCommand(args) {
    const a = args.trim();
    if (!a) {
      this.openModelPicker();
      return;
    }
    if (a === 'auto') {
      this.applyModel('auto');
      this.toast('Model set to auto — best available free model with automatic failover.', 'success', 3000);
      return;
    }
    await this.ensureCatalog();
    const entries = this.buildModelEntries().filter((e) => e.kind === 'model');
    const entry = entries.find((e) => e.spec === a);
    if (entry) {
      if (entry.configured) {
        this.applyModel(entry.spec);
        this.toast(`Model set to ${entry.spec}`, 'success', 2600);
      } else {
        this._openLoginForProvider(entry.provider, entry.spec);
      }
      return;
    }
    const parsed = parseModelSpec(a);
    if (parsed.provider) {
      const provider = this.state.catalog?.providers.find((p) => p.id === parsed.provider) || getProvider(parsed.provider, this.config);
      if (provider && providerConfigured(provider) && (!provider.needsAccountId || getCredential(provider).accountId)) {
        const res = this.state.catalog?.byProvider[parsed.provider];
        const liveKnown = res && (res.source === 'live' || res.source === 'cache') && res.models?.length > 0;
        // OpenRouter's catalog is deliberately filtered to free models, so an
        // explicit paid/other model id there is still allowed. For other
        // providers, refuse a model that is not in the account's live catalog
        // (e.g. a curated preview model that is not in the current tier).
        if (provider.id !== 'openrouter' && liveKnown && !res.models.some((m) => m.id === parsed.model)) {
          const pick = res.models.find((m) => m.recommended) || res.models[0];
          this.toast(`"${truncate(parsed.model, 32)}" isn't in ${provider.name}'s catalog for this account — try /model${pick ? ` (e.g. ${provider.id}/${truncate(pick.id, 28)})` : ''}`, 'warn', 4400);
          return;
        }
        this.applyModel(a);
        this.toast(`Model set to ${a}`, 'success', 2600);
        return;
      }
      if (provider) {
        this._openLoginForProvider(provider, a);
        return;
      }
    }
    this.toast(`Unknown model "${truncate(a, 44)}" — use /model to browse.`, 'warn', 3000);
  }

  async handleLogoutCommand(args) {
    const [providerArg, selector = null] = args.trim().split(/\s+/, 2);
    const providers = getProviders(this.config).filter((p) => !p.invalid);
    if (!providerArg) {
      const stored = providers.filter((p) => listStoredCredentials(p).length > 0).map((p) => p.id);
      this.toast(stored.length ? `Stored keys: ${stored.join(', ')} — use /logout <provider> [key-id-or-label]` : 'No stored keys. (Environment variables are not managed here.)', 'info', 4000);
      return;
    }
    const provider = findProvider(providers, providerArg);
    if (!provider) {
      this.toast(`Unknown provider "${truncate(providerArg, 24)}"`, 'warn', 2400);
      return;
    }
    const had = removeStoredCredential(provider.id, selector);
    const remaining = getCredential(provider);
    await this.refreshProviderModels(provider, { refresh: false });
    if (this.disposed) return;
    if (had) {
      this.toast(`Removed ${selector ? 'selected stored key' : 'all stored keys'} for ${provider.name}${remaining.source.startsWith('env:') ? ` · ${remaining.envVar} is still set` : ''}`, 'success', 3600);
    } else {
      this.toast(`No stored key${selector ? ' matching that selector' : ''} for ${provider.name}`, 'info', 2400);
    }
  }

  openKeysOverlay(preferProviderId = null) {
    this.state.overlay = { type: 'keys', index: 0, scroll: 0, rows: [] };
    this._rebuildKeysOverlay(preferProviderId);
    this.requestRender();
  }

  _keysRowsData() {
    const providers = getProviders(this.config).filter((p) => !p.invalid);
    const withCreds = [];
    let storedCount = 0;
    let envCount = 0;
    for (const provider of providers) {
      const stored = listStoredCredentials(provider);
      const env = getCredentials(provider).filter((c) => c.source.startsWith('env:'));
      if (stored.length || env.length) withCreds.push({ provider, stored, env });
    }
    withCreds.sort((a, b) => a.provider.name.localeCompare(b.provider.name));
    const rows = [];
    for (const { provider, stored, env } of withCreds) {
      storedCount += stored.length;
      envCount += env.length;
      const active = getCredential(provider);
      const total = stored.length + env.length;
      const metaParts = [`${total} key${total === 1 ? '' : 's'}`];
      if (active.source === 'stored') metaParts.push(`active: ${active.label}`);
      else if (active.source.startsWith('env:')) metaParts.push(active.envVar);
      else if (provider.requiresKey) metaParts.push('no active key');
      rows.push({ kind: 'provider', providerId: provider.id, name: provider.name, meta: metaParts.join(' · ') });
      for (const e of stored) {
        rows.push({
          kind: 'cred', providerId: provider.id, source: 'stored', id: e.id,
          label: e.label, maskedKey: e.maskedKey, accountId: e.accountId || '',
          active: Boolean(e.active), envVar: '', coolingUntil: e.cooldownUntil || 0,
          lastErrorCode: e.lastErrorCode || '',
        });
      }
      for (const e of env) {
        rows.push({
          kind: 'cred', providerId: provider.id, source: 'env', id: e.credentialId,
          label: e.label, maskedKey: maskKey(e.key), accountId: e.accountId || '',
          active: false, envVar: e.envVar || '', coolingUntil: 0, lastErrorCode: '',
        });
      }
    }
    const pCount = withCreds.length;
    rows.unshift({
      kind: 'summary',
      text: pCount
        ? `${pCount} provider${pCount === 1 ? '' : 's'} with credentials · ${storedCount} stored · ${envCount} from env · raw keys never shown`
        : 'No credentials configured yet',
    });
    return rows;
  }

  _rebuildKeysOverlay(preferProviderId = null) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'keys') return;
    ov.rows = this._keysRowsData();
    const credRows = ov.rows.map((r, i) => (r.kind === 'cred' ? i : -1)).filter((i) => i >= 0);
    if (preferProviderId) {
      const at = ov.rows.findIndex((r) => r.kind === 'cred' && r.providerId === preferProviderId);
      if (at >= 0) {
        ov.index = credRows.indexOf(at);
        ov.scroll = 0;
      }
    }
    ov.index = Math.max(0, Math.min(Math.max(0, credRows.length - 1), ov.index || 0));
  }

  /** Live key-validation seam for the keys overlay (Enter). */
  async _validateKey(provider, credential) {
    return validateCredential(provider, credential, { timeoutMs: 12_000 });
  }

  _selectedKeyRow() {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'keys') return null;
    const creds = (ov.rows || []).filter((r) => r.kind === 'cred');
    if (!creds.length) return null;
    return creds[Math.max(0, Math.min(creds.length - 1, ov.index || 0))] || null;
  }

  handleKeysKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'keys') return;
    const k = key.name;
    const count = (ov.rows || []).filter((r) => r.kind === 'cred').length;
    const move = (d) => { ov.index = Math.max(0, Math.min(Math.max(0, count - 1), (ov.index || 0) + d)); };
    if (k === 'escape' || k === 'ctrl-c' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'up' || k === 'wheel-up' || k === 'history-prev') move(-1);
    else if (k === 'down' || k === 'wheel-down' || k === 'history-next') move(1);
    else if (k === 'pageup') move(-10);
    else if (k === 'pagedown') move(10);
    else if (k === 'home') move(-9999);
    else if (k === 'end') move(9999);
    else if (k === 'enter') {
      const row = this._selectedKeyRow();
      const provider = row ? getProviders(this.config).find((p) => p.id === row.providerId) : null;
      if (!row || !provider || ov.validating) return;
      const cred = getCredentials(provider).find((c) => c.credentialId === row.id
        && (row.source === 'env' ? c.source.startsWith('env:') : c.source === 'stored'));
      if (!cred) {
        this.toast('That credential is no longer available.', 'warn', 2200);
        return;
      }
      ov.validating = `${row.source}:${row.id}`;
      this.requestRender();
      this._runAsync((async () => {
        let v;
        try {
          v = await this._validateKey(provider, { key: cred.key || '', accountId: cred.accountId || '' });
        } catch (err) {
          v = { ok: false, code: 'network_error', error: err?.message || String(err) };
        }
        if (this.disposed || this.state.overlay !== ov) return;
        ov.validating = null;
        try {
          if (v.ok) recordCredentialSuccess(provider, cred);
          else recordCredentialFailure(provider, cred, v);
        } catch { /* best effort */ }
        this._rebuildKeysOverlay();
        this.toast(
          v.ok
            ? `${provider.name} key valid · ${v.modelCount || 0} models · ${Math.round(v.latencyMs || 0)}ms`
            : `${provider.name} key check failed: ${v.error || v.code || 'unknown error'}`,
          v.ok ? 'success' : 'warn', 3800);
        this.requestRender();
      })());
      return;
    } else if (k === 'text' && key.text === 'r') {
      this._rebuildKeysOverlay();
      this.toast('Credentials refreshed', 'info', 1200);
    } else if (k === 'text' && key.text === 'a') {
      const row = this._selectedKeyRow();
      if (row) {
        const provider = getProviders(this.config).find((p) => p.id === row.providerId);
        if (provider) {
          this._openLoginForProvider(provider, null);
          return;
        }
      } else {
        this._loginReturn = { overlay: ov };
        this.state.overlay = { type: 'login', stage: 'pick', providers: this.buildLoginProviders(), index: 0, afterLogin: null };
        this.requestRender();
      }
      return;
    } else if (k === 'text' && key.text === 'u') {
      const row = this._selectedKeyRow();
      if (!row) return;
      if (row.source === 'env') {
        this.toast(`That key comes from ${row.envVar || 'the environment'} — manage it in your shell, not here.`, 'warn', 3200);
        return;
      }
      if (row.active) {
        this.toast('That key is already active.', 'info', 1800);
        return;
      }
      try {
        const entry = setActiveCredential(row.providerId, row.id);
        const provider = getProviders(this.config).find((p) => p.id === row.providerId);
        if (provider) this._runAsync(this.refreshProviderModels(provider, { refresh: false }));
        this._rebuildKeysOverlay();
        this.toast(`Active key: ${entry.label}`, 'success', 2200);
      } catch (err) {
        this.toast(err.message || String(err), 'warn', 3200);
      }
      this.requestRender();
      return;
    } else if (k === 'text' && key.text === 'x') {
      const row = this._selectedKeyRow();
      if (!row) return;
      if (row.source === 'env') {
        this.toast(`Environment keys (${row.envVar || 'env'}) cannot be removed here — unset the variable instead.`, 'warn', 3200);
        return;
      }
      const provider = getProviders(this.config).find((p) => p.id === row.providerId);
      const removed = removeStoredCredential(row.providerId, row.id);
      if (provider) this._runAsync(this.refreshProviderModels(provider, { refresh: false }));
      this._rebuildKeysOverlay();
      const left = provider ? listStoredCredentials(provider).length : 0;
      this.toast(
        removed
          ? `Removed ${row.label || 'key'}${provider ? ` from ${provider.name}` : ''}${left === 0 ? ' — no stored keys left for it' : ''}`
          : 'No stored key matched that entry',
        removed ? 'success' : 'info', 2800);
      this.requestRender();
      return;
    } else return;
    this.requestRender();
  }

  applyTheme(name, { silent = false } = {}) {
    const wanted = String(name || '').trim().toLowerCase();
    const theme = getTheme(wanted);
    if (!theme) {
      if (!silent) this.toast(`Unknown theme "${truncate(wanted, 24)}" — try night, paper or ocean.`, 'warn', 3000);
      return false;
    }
    this.theme = theme;
    this.config.ui = { ...(this.config.ui || {}), theme: wanted };
    try {
      saveConfig(this.config);
    } catch (err) {
      if (!silent) this.toast('Could not save theme: ' + err.message, 'warn', 3000);
    }
    this.state.config = this.config;
    const choice = THEME_CHOICES.find((c) => c.id === wanted);
    if (!silent) this.toast(`Theme: ${choice?.label || wanted}`, 'success', 2000);
    this.requestRender();
    return true;
  }

  handleThemeCommand(args) {
    const name = args.trim();
    if (!name) {
      const current = getTheme(this.config?.ui?.theme) ? String(this.config.ui.theme).toLowerCase() : 'night';
      this.state.overlay = {
        type: 'theme',
        rows: THEME_CHOICES.map((c) => ({ ...c })),
        index: Math.max(0, THEME_CHOICES.findIndex((c) => c.id === current)),
        current,
      };
      this.requestRender();
      return;
    }
    this.applyTheme(name);
  }

  handleThemeKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'theme') return;
    const k = key.name;
    const rows = ov.rows || [];
    const clamp = () => { ov.index = Math.max(0, Math.min(Math.max(0, rows.length - 1), ov.index || 0)); };
    if (k === 'escape' || k === 'ctrl-c' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'up' || k === 'wheel-up' || k === 'history-prev') { ov.index = (ov.index || 0) - 1; clamp(); }
    else if (k === 'down' || k === 'wheel-down' || k === 'history-next') { ov.index = (ov.index || 0) + 1; clamp(); }
    else if (k === 'enter') {
      const row = rows[Math.max(0, Math.min(rows.length - 1, ov.index || 0))];
      this.state.overlay = null;
      if (row) this.applyTheme(row.id);
      return;
    } else return;
    this.requestRender();
  }

  openUsageOverlay() {
    this.state.overlay = {
      type: 'usage',
      report: buildUsageReport({ session: this.session, items: this.state.items, catalog: this.state.catalog }),
    };
    this.requestRender();
  }

  openAuditOverlay() {
    const rows = buildAuditReport({ items: this.state.items, cwd: this.cwd });
    // Start at the latest activity; the renderer clamps to the last page.
    this.state.overlay = { type: 'audit', rows, scroll: rows.length };
    this.requestRender();
  }

  handleAuditKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'audit') return;
    const k = key.name;
    if (k === 'escape' || k === 'ctrl-c' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    const maxScroll = Math.max(0, (ov.rows || []).length - 1);
    if (k === 'up') ov.scroll = Math.max(0, (ov.scroll || 0) - 1);
    else if (k === 'down') ov.scroll = Math.min(maxScroll, (ov.scroll || 0) + 1);
    else if (k === 'pageup') ov.scroll = Math.max(0, (ov.scroll || 0) - 10);
    else if (k === 'pagedown') ov.scroll = Math.min(maxScroll, (ov.scroll || 0) + 10);
    else if (k === 'text' && key.text === 'r') {
      ov.rows = buildAuditReport({ items: this.state.items, cwd: this.cwd });
      this.toast('Audit trail refreshed', 'info', 1200);
    } else return;
    this.requestRender();
  }

  async _requireGitRepo(what) {
    const inside = await this._git(['rev-parse', '--is-inside-work-tree']);
    if (!inside) {
      this.toast(`Not a git repository — ${what} needs one.`, 'warn', 3000);
      return false;
    }
    return true;
  }

  async handleCommitCommand(args = '') {
    const st = this.state;
    if (st.running || st.compacting) { this.toast('Agent is busy — wait for the current run.', 'warn', 2400); return; }
    if (st.mode === 'plan') { this.toast('Plan mode is read-only — switch modes (Shift+Tab) before /commit.', 'warn', 3000); return; }
    if (!(await this._requireGitRepo('/commit'))) return;
    const status = await this._git(['status', '--porcelain']);
    if (!status || !status.trim()) { this.toast('Working tree is clean — nothing to commit.', 'info', 2600); return; }
    const message = String(args || '').trim();
    const prompt = `Create a git commit of the current changes:\n\n1. Run \`git status\` and \`git diff\` plus \`git diff --cached\` to understand every change (use \`git diff --stat HEAD\` for an overview).\n2. Stage everything with \`git add -A\`.\n3. ${message ? `Commit with exactly this message: ${JSON.stringify(message)}` : 'Write a concise conventional-commit style subject line (e.g. "fix: nil cache on startup") and use it.'}\n4. Run \`git log -1 --oneline\` and report the new commit hash and subject.\nDo not push. If some changes look unrelated, half-finished, or risky to include, stop and explain instead of committing.`;
    this._runAsync(this.startAgentTurn(prompt, { displayText: message ? `/commit ${truncate(message, 60)}` : '/commit' }));
  }

  async handlePrCommand(args = '') {
    const st = this.state;
    if (st.running || st.compacting) { this.toast('Agent is busy — wait for the current run.', 'warn', 2400); return; }
    if (st.mode === 'plan') { this.toast('Plan mode is read-only — switch modes (Shift+Tab) before /pr.', 'warn', 3000); return; }
    if (!(await this._requireGitRepo('/pr'))) return;
    const gh = spawnSync('gh', ['--version'], { encoding: 'utf8', timeout: 8000 });
    if (gh.status !== 0) { this.toast('GitHub CLI (gh) not found — install it to use /pr: https://cli.github.com', 'warn', 3600); return; }
    const title = String(args || '').trim();
    const prompt = `Open a pull request for the current branch:\n\n1. Run \`git status\` and \`git log origin/main..HEAD --oneline\` (fall back to \`git log -10 --oneline\` if there is no origin/main) to see what will be included. Summarize the changes.\n2. If the branch has no upstream, push it with \`git push -u origin HEAD\`.\n3. Create the PR with \`gh pr create\`. ${title ? `Use exactly this title: ${JSON.stringify(title)}` : 'Write a concise title from the commit subjects.'} Fill the body with a short summary of the changes and how they were tested.\n4. Report the PR URL. If creation fails (e.g. no commits ahead, auth issues), report the exact error instead of retrying blindly.`;
    this._runAsync(this.startAgentTurn(prompt, { displayText: title ? `/pr ${truncate(title, 60)}` : '/pr' }));
  }

  handleForkCommand(args = '') {
    const st = this.state;
    if (st.running || st.compacting) { this.toast('Agent is busy — wait for the current run to finish before forking.', 'warn', 2600); return; }
    if (!this.session || !this.session.messages?.length) { this.toast('Nothing to fork yet — start a conversation first.', 'info', 2600); return; }
    const forked = newSession({ cwd: this.cwd, model: this.session.model || st.modelSpec, mode: st.mode });
    forked.messages = structuredClone(this.session.messages || []);
    forked.usage = structuredClone(this.session.usage || {});
    forked.title = truncate(String(args || '').trim() || `${this.session.title || 'Fork'} (fork)`, 120);
    forked.checkpoints = structuredClone(this.session.checkpoints || []);
    forked.lastUsedSpec = this.session.lastUsedSpec || null;
    if (Array.isArray(this.session.todos)) forked.todos = structuredClone(this.session.todos);
    try { this.store.save(forked); } catch { /* loadSession works from memory regardless */ }
    this.loadSession(forked);
    this.toast(`Forked into a new session (${forked.id}) — the original is untouched.`, 'success', 3000);
    this.requestRender();
  }

  handleMcpCommand() {
    const mgr = this.mcp;
    if (!mgr || !mgr.configuredCount) {
      this.toast('No MCP servers configured — add "mcpServers" to config.json (see README).', 'info', 3600);
      return;
    }
    const lines = mgr.status().map((s) => (s.connected
      ? `${s.name}: connected (${s.tools.length} tool${s.tools.length === 1 ? '' : 's'}: ${s.tools.slice(0, 6).join(', ')}${s.tools.length > 6 ? '…' : ''})`
      : `${s.name}: not connected${s.error ? ` — ${truncate(s.error, 80)}` : ''}`));
    this.state.items.push({ type: 'notice', level: 'info', text: `MCP servers:\n${lines.join('\n')}` });
    this.requestRender();
  }

  handleTrustCommand(args = '') {
    const action = String(args || '').trim().toLowerCase().split(/\s+/)[0] || '';
    const cwd = this.cwd;
    const trust = instructionFingerprint(cwd);
    if (!trust.fingerprint) {
      this.toast('No project instruction files found (LEMURIX.md / AGENTS.md).', 'info', 2800);
      return;
    }
    this.config.ui = this.config.ui || {};
    const seen = this.config.ui.instructionTrust || (this.config.ui.instructionTrust = {});
    const persist = () => { try { saveConfig(this.config); } catch { /* toast still confirms in-session */ } };
    if (action === 'approve' || action === 'allow') {
      seen[cwd] = trust.fingerprint;
      this._instructionsGated = false;
      this._trustFingerprint = trust.fingerprint;
      persist();
      this.toast(`Trusted ${trust.files.join(', ')} — instructions load from your next message.`, 'success', 3200);
      return;
    }
    if (action === 'reject' || action === 'block') {
      seen[cwd] = `blocked:${trust.fingerprint}`;
      this._instructionsGated = true;
      this._trustFingerprint = trust.fingerprint;
      persist();
      this.toast(`Rejected ${trust.files.join(', ')} — held back from the agent's guidance.`, 'warn', 3200);
      return;
    }
    if (action === 'reset') {
      delete seen[cwd];
      this._instructionsGated = true;
      this._trustFingerprint = trust.fingerprint;
      persist();
      this.toast('Trust record cleared — instructions are held back until approved.', 'info', 3200);
      return;
    }
    const recorded = seen[cwd];
    const stateLabel = recorded === trust.fingerprint
      ? 'trusted'
      : recorded === `blocked:${trust.fingerprint}` ? 'rejected (held back)' : 'not yet approved (held back)';
    this.toast(
      `Instructions from ${trust.files.join(', ')}: ${stateLabel}. /trust approve|reject|reset`,
      recorded === trust.fingerprint ? 'success' : 'warn',
      4400,
    );
  }

  handleUsageKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'usage') return;
    const k = key.name;
    if (k === 'escape' || k === 'ctrl-c' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'text' && key.text === 'r') {
      ov.report = buildUsageReport({ session: this.session, items: this.state.items, catalog: this.state.catalog }),
      this.toast('Usage refreshed', 'info', 1200);
      this.requestRender();
    }
  }

  async handleKeysCommand(args) {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    const providers = getProviders(this.config).filter((p) => !p.invalid);
    if (!parts.length) {
      this.openKeysOverlay();
      return;
    }
    const provider = findProvider(providers, parts[0]);
    if (!provider) {
      this.toast(`Unknown provider "${truncate(parts[0], 24)}"`, 'warn', 2400);
      return;
    }
    const action = parts[1] || 'list';
    const selector = parts[2] || null;
    if (action === 'add') {
      // Open the key-entry stage for ANY provider (including keyless ones,
      // via the optional-key stage) so a key can be added in-app.
      this._openLoginForProvider(provider, null);
      return;
    }
    if (action === 'list') {
      this.openKeysOverlay(provider.id);
      const has = listStoredCredentials(provider).length
        || getCredentials(provider).some((c) => c.source.startsWith('env:'));
      if (!has) this.toast(`No keys stored for ${provider.name} yet — press a in the list to add one.`, 'info', 3400);
      return;
    }
    if (action === 'use' && selector) {
      try {
        const entry = setActiveCredential(provider.id, selector);
        await this.refreshProviderModels(provider, { refresh: false });
        this.toast(`Active ${provider.name} key: ${entry.label}`, 'success', 2600);
      } catch (err) {
        this.toast(err.message || String(err), 'warn', 3200);
      }
      return;
    }
    if ((action === 'rm' || action === 'remove') && selector) {
      const removed = removeStoredCredential(provider.id, selector);
      await this.refreshProviderModels(provider, { refresh: false });
      this.toast(removed ? `Removed stored key from ${provider.name}` : `No stored key matching that selector for ${provider.name}`, removed ? 'success' : 'info', 2600);
      return;
    }
    this.toast('Usage: /keys [provider] · /keys <provider> add|use <id>|rm <id>', 'warn', 4200);
  }

  newSessionAction() {
    if (this.state.running || this.state.compacting) {
      this.toast('Agent is busy — press Esc to cancel first.', 'warn', 2200);
      return;
    }
    this.session = newSession({ cwd: this.cwd, model: this.state.modelSpec, mode: this.state.mode });
    this.state.items = [];
    this.state.overlay = null;
    this.state.context.tokens = 0;
    this.state.scroll = 0;
    this.state.activeSpec = null;
    this.state.currentStreamId = null;
    this.state.lastUsedSpec = null;
    this._loginReturn = null;
    this.state.editBranch = null;
    this.updateContextLimit();
    this.toast('New session started', 'success', 1800);
    this.requestRender();
  }

  loadSession(idOrSession) {
    try {
      const s = typeof idOrSession === 'string' ? this.store.load(idOrSession) : idOrSession;
      s.cwd = this.cwd;
      this.session = s;
      this.state.items = hydrateItems(s);
      this.state.editBranch = null;
      this.state.input.history = historyFromSession(s);
      this.state.input.historyIndex = -1;
      this.state.overlay = null;
      this.state.activeSpec = null;
      this.state.currentStreamId = null;
      this.state.scroll = 0;
      this.state.lastUsedSpec = s.lastUsedSpec || null;
      const lastAssistant = [...s.messages].reverse().find((m) => m.role === 'assistant' && m.usage);
      this.state.context.tokens = s.messages.length ? Math.max(lastAssistant?.usage?.totalTokens || 0, estimateTokens(s.messages)) : 0;
      this.updateContextLimit();
      this.toast(`Resumed: ${sanitizeTerminal(s.title || 'session')}`, 'success', 2200);
      this.requestRender();
      return true;
    } catch (err) {
      this.toast(err.message || String(err), 'error', 3600);
      return false;
    }
  }

  /**
   * /btw <question>: a read-only side agent answers in a throwaway session
   * (seeded with a digest of the latest exchange for context) without
   * touching the main conversation history.
   */
  async handleBtwCommand(args) {
    const st = this.state;
    const question = args.trim();
    if (!question) {
      this.toast('Usage: /btw <question>', 'warn', 2400);
      return;
    }
    if (st.running || st.compacting) {
      this.toast('Agent is busy — wait for the current run to finish.', 'warn', 2800);
      return;
    }
    st.items.push({ type: 'notice', level: 'info', text: `Side question: ${truncate(question, 120)}` });
    const item = {
      type: 'assistant', id: `side-${Date.now().toString(36)}`, text: '', reasoning: '',
      streaming: true, hasToolCalls: false, model: st.modelSpec, side: true, startedAt: Date.now(),
    };
    st.items.push(item);
    const ac = new AbortController();
    st.runAbort = ac;
    st.running = true;
    st.scroll = 0;
    this.requestRender();
    try {
      const res = await this._runSideAgent({ question, onText: (t) => { item.text = t; this.requestRender(); } });
      if (this.disposed) return;
      item.text = res?.text || item.text || '';
      item.usage = res?.usage || null;
      if (res?.spec) item.model = res.spec;
      if (!res?.ok && !item.text) {
        const idx = st.items.indexOf(item);
        if (idx >= 0) st.items.splice(idx, 1);
        st.items.push({ type: 'notice', level: 'error', text: 'Side question failed or was cancelled.' });
      }
    } catch (err) {
      if (!this.disposed) {
        const idx = st.items.indexOf(item);
        if (idx >= 0) st.items.splice(idx, 1);
        st.items.push({ type: 'notice', level: 'error', text: `Side question failed: ${sanitizeTerminal(err?.message || String(err))}` });
      }
    } finally {
      item.streaming = false;
      if (!this.disposed) {
        st.running = false;
        st.runAbort = null;
        this.drainQueue();
        this.requestRender();
      }
    }
  }

  async _runSideAgent({ question, onText = () => {} }) {
    const st = this.state;
    const items = st.items || [];
    const lastUser = [...items].reverse().find((i) => i.type === 'user');
    const lastAsst = [...items].reverse().find((i) => i.type === 'assistant' && !i.side);
    const digest = [
      lastUser ? `User asked: ${truncate(String(lastUser.text || ''), 600)}` : '',
      lastAsst ? `Assistant replied: ${truncate(String(lastAsst.text || ''), 1200)}` : '',
    ].filter(Boolean).join('\n');
    const prompt = `Answer this side question directly and briefly. You may use the read-only tools to check facts; do not modify anything.\n\nQuestion: ${question}${digest ? `\n\nRecent conversation (for reference only):\n${digest}` : ''}`;
    const session = newSession({ cwd: this.cwd, model: st.modelSpec, mode: st.mode });
    let text = '';
    const res = await runAgent({
      prompt,
      session,
      store: null,
      config: this.config,
      permissions: this.permissions,
      workspace: this.cwd,
      emit: (ev) => {
        if (ev?.type === 'text_delta' && ev.delta) {
          text += ev.delta;
          onText(text);
        }
      },
      signal: st.runAbort?.signal,
      modelSpec: st.modelSpec,
      catalog: st.catalog || null,
      maxSteps: 8,
      allowedTools: ['read_file', 'list_dir', 'glob', 'grep'],
    });
    if (!text) {
      const last = [...session.messages].reverse().find((m) => m.role === 'assistant');
      text = String(last?.content || '');
    }
    return { text, ok: res?.ok !== false, usage: res?.usage || null, spec: res?.spec || null };
  }

  handleExport(args) {
    const session = this.session;
    if (!session || (!session.messages?.length && !session.summary)) {
      this.toast('Nothing to export yet.', 'info', 2000);
      return;
    }
    const name = args.trim() || `lemurix-${session.id}.md`;
    const file = path.resolve(this.cwd, expandHome(name));
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, sessionToMarkdown(session, { cwd: this.cwd }), 'utf8');
      this.toast(`Exported to ${displayPath(file)}`, 'success', 3200);
    } catch (err) {
      this.toast(`Export failed: ${err.message}`, 'error', 4200);
    }
  }

  handleAddDir(args) {
    const a = args.trim();
    if (!a) {
      const lines = [`Workspace: ${this.cwd}`, ...this.permissions.extraRoots.map((r) => `Additional: ${r}`)];
      this.state.items.push({ type: 'notice', level: 'info', text: lines.join('\n') });
      this.requestRender();
      return;
    }
    const target = path.resolve(this.cwd, expandHome(a));
    try {
      const real = fs.realpathSync(target);
      if (!fs.statSync(real).isDirectory()) throw new Error('not a directory');
      if (this.permissions.resolve(real).inside) {
        this.toast(`${displayPath(real)} is already inside the workspace.`, 'info', 2600);
        return;
      }
      this.permissions.addRoot(real);
      this.state.items.push({ type: 'notice', level: 'info', text: `Added folder for this session: ${displayPath(real)}` });
      this.toast(`Added ${displayPath(real)} for this session`, 'success', 2800);
    } catch (err) {
      this.toast(`Could not add folder: ${err.message}`, 'error', 4000);
    }
  }

  /** Retry the last prompt when the previous turn ended without an assistant reply. */
  retryLastTurn() {
    const st = this.state;
    if (st.running) {
      this.toast('Agent is already running — press Esc to cancel it first.', 'warn', 2400);
      return;
    }
    if (st.compacting) {
      this.toast('Compacting… press Esc to cancel first.', 'warn', 2400);
      return;
    }
    const msgs = this.session?.messages || [];
    const last = msgs[msgs.length - 1];
    if (!last) {
      this.toast('Nothing to retry yet.', 'info', 1800);
      return;
    }
    if (last.role !== 'user') {
      this.toast('Nothing to retry — the last turn already has a response. Send a new message or edit your prompt.', 'info', 3000);
      return;
    }
    // Remove trailing error/notice items after the last user block so the
    // transcript stays clean, but keep the original user message visible.
    let lastUserIdx = -1;
    for (let i = st.items.length - 1; i >= 0; i--) {
      if (st.items[i].type === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx >= 0) st.items = st.items.slice(0, lastUserIdx + 1);
    st.scroll = 0;
    this._runAsync(
      this.startAgentTurn(last.content, {
        displayText: last.displayText || last.content,
        appendUserItem: false,
        appendSessionUser: false,
      }),
    );
  }

  async handleLimitsCommand() {
    const st = this.state;
    const provider = getProviders(this.config).find((p) => p.id === 'openrouter');
    if (!provider) {
      this.toast('OpenRouter is disabled in your config.', 'warn', 2400);
      return;
    }
    const cred = getCredential(provider);
    if (!providerConfigured(provider) || !cred.key) {
      this.toast('OpenRouter is not connected — use /login openrouter first.', 'info', 3200);
      return;
    }
    try {
      const info = await fetchOpenRouterKeyInfo(cred, { baseUrl: resolveBaseUrl(provider, cred), timeoutMs: 10_000 });
      if (this.disposed) return;
      st.openRouterLimits = info;
      st.items.push({ type: 'notice', level: 'info', text: ['OpenRouter limits (live)', ...formatOpenRouterLimits(info)].join('\n') });
      const warning = openRouterLimitsWarning(info);
      if (warning) st.items.push({ type: 'notice', level: 'warn', text: warning });
      const daily = info.freeDaily ? `OpenRouter free requests: ${info.freeDaily.used}/${info.freeDaily.limit ?? '?'} used today` : 'OpenRouter limits loaded';
      this.toast(daily, warning ? 'warn' : 'info', 2600);
      this.requestRender();
    } catch (err) {
      if (this.disposed) return;
      this.toast('Limits check failed: ' + truncate(err?.message || String(err), 90), 'error', 4000);
    }
  }

  handleProvidersInfo() {
    const providers = getProviders(this.config).filter((p) => !p.invalid);
    const lines = providers.map((p) => {
      const res = this.state.catalog?.byProvider[p.id];
      const st = providerState(p, res);
      const count = res?.models?.length || 0;
      if (p.local) {
        return `${st.state === 'connected' ? '●' : '○'} ${p.id} — ${st.state === 'connected' ? `local server connected · ${count} model${count === 1 ? '' : 's'}` : `not running · ${p.tierLabel}`}`;
      }
      if (st.state === 'connected') return `● ${p.id} — connected via ${st.sourceLabel} · ${count} model${count === 1 ? '' : 's'}`;
      return `○ ${p.id} — not connected · ${p.tierLabel} · /login ${p.id}`;
    });
    lines.push('', 'Connect: /login [provider] · Details: lemurix providers');
    this.state.items.push({ type: 'notice', level: 'info', text: lines.join('\n') });
    this.requestRender();
  }

  handleStatusInfo() {
    const st = this.state;
    const s = this.session;
    const u = s?.usage || {};
    const lines = [
      `Session: ${s?.id || '—'} · ${sanitizeTerminal(s?.title || 'New session')}`,
      `Workspace: ${this.cwd}`,
      `Model: ${st.modelSpec}${st.lastUsedSpec ? ` (last used ${st.lastUsedSpec})` : ''}`,
      ...(() => {
        const provider = st.lastUsedSpec ? getProvider(st.lastUsedSpec.split('/')[0], this.config) : null;
        if (!provider) return [];
        const credentials = getCredentials(provider);
        if (credentials.length < 2) return [];
        const active = getCredential(provider);
        return [`Credentials: ${credentials.length} keys · active ${active.label || active.credentialId} (automatic rotation)`];
      })(),
      `Mode: ${MODE_INFO[st.mode].label} — ${MODE_INFO[st.mode].description}`,
      `Access: ${[this.cwd, ...this.permissions.extraRoots].map((r) => displayPath(r)).join(' · ')}`,
      `Context: ~${formatTokens(st.context.tokens)} / ${formatTokens(st.context.limit)} tokens`,
      `Usage: ${u.requests || 0} request${u.requests === 1 ? '' : 's'} · ${formatTokens(u.promptTokens || 0)} in · ${formatTokens(u.completionTokens || 0)} out (${formatTokens((u.promptTokens || 0) + (u.completionTokens || 0))} total)`,
      `Messages: ${s?.messages?.length || 0}${s?.summary ? ' · has compacted summary' : ''}`,
    ];
    st.items.push({ type: 'notice', level: 'info', text: lines.join('\n') });
    this.requestRender();
  }

  toggleModelLock() {
    const locking = this.config.fallback !== false;
    if (locking) {
      // Pin the current concrete model when possible so "lock" really means
      // "stay on this model".
      const pin = (this.state.modelSpec && this.state.modelSpec !== 'auto')
        ? this.state.modelSpec
        : (this.state.lastUsedSpec || this.state.activeSpec || null);
      if (pin) {
        this.state.modelSpec = pin;
        this.config.model = pin;
        this.state.lastUsedSpec = pin;
      }
      this.config.fallback = false;
    } else {
      this.config.fallback = true;
    }
    this.state.config = this.config;
    try {
      saveConfig(this.config);
    } catch (err) {
      this.toast(`Could not save config: ${err.message}`, 'error', 3000);
      return;
    }
    const spec = this.state.modelSpec || this.config.model || 'auto';
    const text = locking
      ? `Model lock ON — pinned to ${spec}. No automatic fallback.`
      : 'Model lock OFF — automatic fallback enabled.';
    this.state.items.push({ type: 'notice', level: 'info', text });
    this.toast(locking ? `Locked: ${spec}` : 'Model unlocked', 'info', 1800);
    this.requestRender();
  }

  // -------------------------------------------------------------------------
  // Copy / clipboard
  // -------------------------------------------------------------------------

  async copyToClipboard(text, successText = 'Copied to clipboard') {
    const value = String(text ?? '');
    if (!value.trim()) {
      this.toast('Nothing to copy yet.', 'warn', 1800);
      return;
    }
    try {
      const res = await writeClipboard(value);
      if (this.disposed) return;
      if (res.native) {
        this.toast(successText, 'success', 1800);
      } else if (res.osc52) {
        // The terminal was asked via OSC 52, but no native helper confirmed.
        // Many terminals honor it; some (and tmux without set-clipboard)
        // silently drop it — say which path was used instead of overclaiming.
        this.toast(`${successText} (via terminal)`, 'success', 2200);
      } else {
        this.toast('Copy failed — no clipboard method available. Install xclip/xsel (X11) or wl-clipboard (Wayland).', 'warn', 3800);
      }
    } catch (err) {
      this.toast(`Copy failed: ${err?.message || err}`, 'warn', 2600);
    }
  }

  _frameLines() {
    if (Array.isArray(this._lastLines) && this._lastLines.length) return this._lastLines;
    const width = Math.max(20, process.stdout.columns || 100);
    const height = Math.max(8, process.stdout.rows || 30);
    const frame = renderFrame(this.state, { width, height, P: this.P, theme: this.theme, glyphs: this.glyphs, now: Date.now() });
    this._lastLines = frame.split('\r\n');
    return this._lastLines;
  }

  /**
   * Mouse-drag text selection over the rendered frame; copies on release.
   * The selection is anchored to a snapshot of the press-time frame plus the
   * anchor row's text, so streaming output scrolling the transcript cannot
   * corrupt it: flush() keeps the anchor glued via _trackSelection(), and
   * release maps the pointer back into snapshot coordinates before copying.
   */
  /**
   * True when a click at (x, y) lands on a reasoning header row of the last
   * rendered frame. Frame geometry: row 0 = header, then body rows; the
   * transcript is scrolled by state.scroll from the bottom. render.js
   * records each item's first transcript row in state._itemRows and the
   * reasoning blocks sit at the START of an assistant item, so a click on
   * the first 1-2 rows of an assistant item counts. Falls back to true for
   * coordinate-less clicks (legacy X10) so old terminals keep working.
   */
  /**
   * The clickable toggle block under a click, or null. render.js records
   * absolute transcript-row spans (state._toggleSpans) for every thought
   * block and tool output; frame row 0 is the header, so the clicked
   * transcript row is viewStart + (y - 1). Coordinate-less clicks return
   * null — they cannot be localized to one block, so they toggle nothing.
   */
  /**
   * Clicking the scrollbar track pages the transcript (+10 toward older
   * entries above the thumb, -10 toward the latest below it). Uses the
   * same thumb geometry as renderFrame; returns 0 for non-scrollbar clicks.
   */
  _scrollbarPage(key) {
    if (key.x == null || key.y == null) return 0;
    const st = this.state;
    if (st.overlay || !(st.maxScroll > 0)) return 0;
    const find = st._find;
    if (!find || !Array.isArray(this._lastLines) || !this._lastLines.length) return 0;
    const lineLen = stripAnsi(this._lastLines[0] || '').length;
    if (key.x < lineLen - 1) return 0;
    if (key.y < 1 || key.y > find.bodyH) return 0;
    const bodyH = find.bodyH;
    const thumbH = Math.max(1, Math.min(bodyH, Math.round((bodyH / (bodyH + st.maxScroll)) * bodyH)));
    const thumbTop = Math.round((st.scroll / st.maxScroll) * (bodyH - thumbH));
    const row = key.y - 1;
    if (row < thumbTop) return 10;
    if (row >= thumbTop + thumbH) return -10;
    return 0;
  }

  _toggleTargetAt(key) {
    if (key.x == null || key.y == null) return null;
    const st = this.state;
    if (st.overlay) return null;
    const spans = st._toggleSpans;
    const find = st._find;
    if (!spans || !spans.length || !find) return null;
    if (!Array.isArray(this._lastLines) || !this._lastLines.length) return null;
    if (key.y < 1 || key.y > find.bodyH) return null;
    const absRow = find.viewStart + (key.y - 1);
    return spans.find((sp) => absRow >= sp.start && absRow < sp.end) || null;
  }

  /** Ctrl+T / /think: flip the default AND every existing thought block. */
  toggleReasoningAll() {
    const st = this.state;
    st.showReasoning = !st.showReasoning;
    for (const item of st.items || []) {
      if (item.type === 'assistant' && item.reasoning) item.expanded = st.showReasoning;
    }
    this._persistAllExpanded();
    this.toast(st.showReasoning ? 'Reasoning: expanded' : 'Reasoning: collapsed', 'info', 1400);
  }

  /** Ctrl+O / /verbose: flip the default AND every existing tool output. */
  toggleVerboseAll() {
    const st = this.state;
    st.verboseTools = !st.verboseTools;
    for (const item of st.items || []) {
      if (item.type === 'tool') item.expanded = st.verboseTools;
    }
    this._persistAllExpanded();
    this.toast(st.verboseTools ? 'Tool output: expanded' : 'Tool output: collapsed', 'info', 1400);
  }

  handleMouseSelection(key) {
    const st = this.state;
    const pt = { x: Math.max(0, key.x || 0), y: Math.max(0, key.y || 0) };
    if (key.name === 'mouse-down') {
      const lines = this._frameLines();
      const anchorText = stripAnsi(lines[pt.y] || '');
      st.selection = {
        anchor: { ...pt },
        head: { ...pt },
        origin: { ...pt },
        snapshot: lines,
        anchorText,
        anchorPrefix: anchorText.slice(0, pt.x + 1),
        // A blank anchor row has no fingerprint to track through a
        // scrolling stream; it falls back to press-time coordinates.
        detached: !anchorText.trim(),
      };
      // Double-click selects a word, triple-click the whole line. The
      // streak derives from the last completed plain click (see mouse-up
      // below); a drag breaks the chain.
      const now = Date.now();
      const lc = this._dblClick;
      const fresh = lc && now - lc.t <= 450 && lc.x === pt.x && lc.y === pt.y;
      const streak = fresh ? Math.min(3, lc.streak + 1) : 1;
      this._gesture = { x: pt.x, y: pt.y, streak, dragged: false };
      if (streak >= 2) this._applyClickSelect(st.selection, pt, streak === 2 ? 'word' : 'line');
      this.requestRender();
      return;
    }
    if (!st.selection) { this._gesture = null; return; }
    // Only actual drag motion marks the gesture as dragged, and an
    // undragged release must not shrink a double/triple-click word/line
    // selection back to the click cell.
    if (key.name === 'mouse-drag' && this._gesture) this._gesture.dragged = true;
    const keepHead = st.selection.keep && key.name === 'mouse-up' && this._gesture && !this._gesture.dragged;
    if (!keepHead) st.selection.head = pt;
    this.requestRender();
    if (key.name !== 'mouse-up') return;
    const selState = st.selection;
    const origin = selState.origin || selState.anchor;
    // Streaming may have scrolled the content since the press: undo the
    // anchor's drift (anchor.y - origin.y) to map the head back into the
    // snapshot's coordinate space.
    const dy = selState.anchor.y - origin.y;
    const snapHead = { x: selState.head.x, y: Math.max(0, selState.head.y - dy) };
    const sel = normalizedSelection(origin, snapHead);
    const clicked = !selState.keep && sel.x0 === sel.x1 && sel.y0 === sel.y1;
    const text = clicked ? '' : selectionTextFromLines(selState.snapshot || this._frameLines(), sel);
    if (!clicked && text.trim()) {
      this._runAsync(this.copyToClipboard(text, `Copied ${text.length} chars`));
      // Keep the highlight (like a terminal selection) until the next
      // click or keypress clears it.
    } else {
      st.selection = null;
      this.requestRender();
    }
    // Maintain the double/triple-click chain: an undragged press+release
    // continues it (with this gesture's streak); a drag breaks it.
    const g = this._gesture;
    this._gesture = null;
    if (g && !g.dragged) {
      this._dblClick = { x: g.x, y: g.y, t: Date.now(), streak: g.streak };
    } else {
      this._dblClick = null;
    }
  }

  /** Expand a fresh click selection to the word or line under the cursor. */
  _applyClickSelect(sel, pt, mode) {
    const rowText = sel.anchorText || '';
    if (!rowText.trim()) return;
    if (mode === 'line') {
      sel.anchor = { x: 0, y: pt.y };
      sel.origin = { x: 0, y: pt.y };
      sel.head = { x: Math.max(0, rowText.length - 1), y: pt.y };
    } else {
      if (pt.x >= rowText.length || rowText[pt.x] === ' ') return;
      let s0 = pt.x;
      let e0 = pt.x;
      while (s0 > 0 && rowText[s0 - 1] !== ' ') s0--;
      while (e0 < rowText.length - 1 && rowText[e0 + 1] !== ' ') e0++;
      sel.anchor = { x: s0, y: pt.y };
      sel.origin = { x: s0, y: pt.y };
      sel.head = { x: e0, y: pt.y };
      sel.anchorPrefix = rowText.slice(0, s0 + 1);
    }
    sel.keep = true;
    sel.detached = false;
  }

  /** Re-anchor an active selection after a frame rewrite (streaming, spinners). */
  _trackSelection() {
    const sel = this.state.selection;
    if (!sel || sel.detached || !sel.anchorText || !Array.isArray(this._lastLines)) return;
    let found = -1;
    let best = Infinity;
    for (let y = 0; y < this._lastLines.length; y++) {
      if (stripAnsi(this._lastLines[y] || '') !== sel.anchorText) continue;
      const d = Math.abs(y - sel.anchor.y);
      if (d < best) { best = d; found = y; }
    }
    if (found < 0 && sel.anchorPrefix && sel.anchorPrefix.length >= 12) {
      // The anchor row itself is the growing stream line: its prefix is
      // stable even though appended text changed the full row.
      for (let y = 0; y < this._lastLines.length; y++) {
        if (!stripAnsi(this._lastLines[y] || '').startsWith(sel.anchorPrefix)) continue;
        const d = Math.abs(y - sel.anchor.y);
        if (d < best) { best = d; found = y; }
      }
    }
    if (found < 0) { sel.detached = true; return; } // anchor scrolled off-screen
    const dy = found - sel.anchor.y;
    if (dy !== 0) {
      sel.anchor.y = found;
      sel.head.y = Math.max(0, sel.head.y + dy);
    }
  }

  copyLastAnswer() {
    const text = lastAssistantText(this.state);
    if (!text) {
      this.toast('No assistant answer to copy yet.', 'warn', 1800);
      return;
    }
    this._runAsync(this.copyToClipboard(text, 'Copied last answer'));
  }

  openCopyOverlay() {
    const lines = copyLines(this.state);
    if (!lines.length) {
      this.toast('Nothing to copy yet. Run a prompt first.', 'warn', 2000);
      return;
    }
    // Start near the end (latest answer) for convenience.
    this.state.overlay = { type: 'copy', lines, query: '', index: Math.max(0, lines.length - 1), anchor: null, scroll: 0 };
    this.requestRender();
  }

  handleCopyKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'copy') return;
    const k = key.name;
    const visible = copyVisibleLines(ov);
    const max = Math.max(0, visible.length - 1);
    const clamp = (v) => Math.max(0, Math.min(max, v));
    if (k === 'escape' || k === 'ctrl-c' || k === 'alt-c') {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'up' || k === 'wheel-up' || k === 'history-prev') { ov.index = clamp((ov.index || 0) - 1); ov.anchor = null; this.requestRender(); return; }
    if (k === 'down' || k === 'wheel-down' || k === 'history-next') { ov.index = clamp((ov.index || 0) + 1); ov.anchor = null; this.requestRender(); return; }
    if (k === 'pageup') { ov.index = clamp((ov.index || 0) - 10); ov.anchor = null; this.requestRender(); return; }
    if (k === 'pagedown') { ov.index = clamp((ov.index || 0) + 10); ov.anchor = null; this.requestRender(); return; }
    if (k === 'home') { ov.index = 0; ov.anchor = null; this.requestRender(); return; }
    if (k === 'end') { ov.index = max; ov.anchor = null; this.requestRender(); return; }
    if (k === 'shift-up') {
      if (ov.anchor == null) ov.anchor = ov.index || 0;
      ov.index = clamp((ov.index || 0) - 1);
      this.requestRender();
      return;
    }
    if (k === 'shift-down') {
      if (ov.anchor == null) ov.anchor = ov.index || 0;
      ov.index = clamp((ov.index || 0) + 1);
      this.requestRender();
      return;
    }
    if (k === 'ctrl-a') {
      ov.anchor = 0;
      ov.index = max;
      this.requestRender();
      return;
    }
    if (k === 'backspace') {
      const arr = [...(ov.query || '')];
      arr.pop();
      ov.query = arr.join('');
      ov.index = 0; ov.anchor = null;
      this.requestRender();
      return;
    }
    if (k === 'ctrl-u') { ov.query = ''; ov.index = 0; ov.anchor = null; this.requestRender(); return; }
    if (k === 'text' || k === 'paste') {
      const t = sanitizeTerminal(key.text || '').replace(/\s+/g, ' ');
      if (t) { ov.query = (ov.query || '') + t; ov.index = 0; ov.anchor = null; this.requestRender(); }
      return;
    }
    if (k === 'enter' || k === 'alt-y') {
      const sel = copySelectionText(ov);
      const text = sel || copyVisibleLines(ov).map((v) => v.text).join('\n');
      this._runAsync(this.copyToClipboard(text, sel ? 'Copied selection' : 'Copied transcript text'));
      return;
    }
  }

  // -------------------------------------------------------------------------
  // Overlays: help / sessions
  // -------------------------------------------------------------------------

  openHelpOverlay() {
    this.state.overlay = { type: 'help', scroll: 0 };
    this.requestRender();
  }

  handleHelpKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'help') return;
    const k = key.name;
    if (k === 'escape' || k === 'enter' || k === 'ctrl-c' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'up' || k === 'wheel-up' || k === 'history-prev') ov.scroll = Math.max(0, (ov.scroll || 0) - 1);
    else if (k === 'down' || k === 'wheel-down' || k === 'history-next') ov.scroll = (ov.scroll || 0) + 1;
    else if (k === 'pageup') ov.scroll = Math.max(0, (ov.scroll || 0) - 12);
    else if (k === 'pagedown') ov.scroll = (ov.scroll || 0) + 12;
    else if (k === 'home') ov.scroll = 0;
    else if (k === 'end') ov.scroll = 99_999;
    else return;
    this.requestRender();
  }

  openHealthOverlay() {
    this.state.overlay = { type: 'health', index: 0, scroll: 0, rows: [] };
    this._rebuildHealthOverlay();
    this.requestRender();
  }

  _rebuildHealthOverlay() {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'health') return;
    ov.rows = buildHealthRows(this.state, healthSnapshot(), { P: this.P, theme: this.theme, glyphs: this.glyphs, now: Date.now() });
    const count = ov.rows.filter((r) => r.kind === 'provider').length;
    ov.index = Math.max(0, Math.min(Math.max(0, count - 1), ov.index || 0));
  }

  _healthSelectedProviderId() {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'health') return null;
    const ids = (ov.rows || []).filter((r) => r.kind === 'provider').map((r) => r.providerId);
    if (!ids.length) return null;
    return ids[Math.max(0, Math.min(ids.length - 1, ov.index || 0))] || null;
  }

  _healthProviderName(providerId) {
    return this.state.catalog?.providers.find((p) => p.id === providerId)?.name
      || (this.state.chips || []).find((c) => c.id === providerId)?.name
      || providerId;
  }

  handleHealthKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'health') return;
    const k = key.name;
    const count = (ov.rows || []).filter((r) => r.kind === 'provider').length;
    const move = (d) => { ov.index = Math.max(0, Math.min(Math.max(0, count - 1), (ov.index || 0) + d)); };
    if (k === 'escape' || k === 'ctrl-c' || (k === 'text' && key.text.trim().toLowerCase() === 'q')) {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'text' && key.text === 'r') {
      this._rebuildHealthOverlay();
      this.toast('Provider health refreshed', 'info', 1200);
      this._runAsync(this.loadCatalog({ refresh: true, silent: true }));
      this.requestRender();
      return;
    }
    if (k === 'text' && key.text === 'x') {
      const pid = this._healthSelectedProviderId();
      const name = this._healthProviderName(pid);
      const cleared = pid ? clearProviderCooldowns(pid) : 0;
      this._rebuildHealthOverlay();
      this.toast(
        cleared
          ? `Cleared ${cleared} cooldown(s) for ${name} — those models may fail again immediately`
          : `No active cooldowns for ${name}`,
        cleared ? 'success' : 'warn',
        2600,
      );
      this.requestRender();
      return;
    }
    if (k === 'enter') {
      const pid = this._healthSelectedProviderId();
      if (!pid) return;
      const chip = (this.state.chips || []).find((c) => c.id === pid);
      const provider = this.state.catalog?.providers.find((p) => p.id === pid);
      if (chip?.state === 'unconfigured') this.toast(`Connect it with /login ${pid}`, 'info', 2200);
      else if (chip?.state === 'offline' && provider?.startHint) this.toast(provider.startHint, 'info', 2800);
      else this.toast(`${this._healthProviderName(pid)}: press x to clear any cooldowns`, 'info', 2200);
      return;
    }
    if (k === 'up' || k === 'wheel-up' || k === 'history-prev') move(-1);
    else if (k === 'down' || k === 'wheel-down' || k === 'history-next') move(1);
    else if (k === 'pageup') move(-10);
    else if (k === 'pagedown') move(10);
    else if (k === 'home') move(-9999);
    else if (k === 'end') move(9999);
    else return;
    this.requestRender();
  }

  openSessionsOverlay() {
    this.state.overlay = { type: 'sessions', index: 0, query: '', list: this.store.list({ cwd: this.cwd, limit: 40 }) };
    this.requestRender();
  }

  handleSessionsKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'sessions') return;
    const k = key.name;
    const list = filteredSessions(ov);
    if (ov.rename) {
      const rn = ov.rename;
      if (k === 'escape' || k === 'ctrl-c') {
        ov.rename = null;
        this.requestRender();
        return;
      }
      if (k === 'enter') {
        const value = rn.value.trim();
        if (value) {
          try {
            const saved = this.store.rename(rn.id, value);
            const entry = (ov.list || []).find((s) => s.id === saved.id);
            if (entry) entry.title = saved.title;
            if (this.session?.id === saved.id) this.session.title = saved.title;
            this.toast(`Session renamed to "${truncate(saved.title, 48)}".`, 'success', 2200);
          } catch (err) {
            this.toast('Rename failed: ' + (err?.message || err), 'warn', 2800);
          }
        } else {
          this.toast('Title cannot be empty — press Esc to cancel.', 'warn', 2200);
        }
        ov.rename = null;
        this.requestRender();
        return;
      }
      if (k === 'text' || k === 'paste') {
        const t = sanitizeTerminal(key.text || '').replace(/\s+/g, ' ');
        if (t) {
          rn.value = rn.value.slice(0, rn.cursor) + t + rn.value.slice(rn.cursor);
          rn.cursor += t.length;
          this.requestRender();
        }
        return;
      }
      if (k === 'backspace') {
        if (rn.cursor > 0) {
          rn.value = rn.value.slice(0, rn.cursor - 1) + rn.value.slice(rn.cursor);
          rn.cursor -= 1;
        }
        this.requestRender();
        return;
      }
      if (k === 'delete') {
        rn.value = rn.value.slice(0, rn.cursor) + rn.value.slice(rn.cursor + 1);
        this.requestRender();
        return;
      }
      if (k === 'left') { rn.cursor = Math.max(0, rn.cursor - 1); this.requestRender(); return; }
      if (k === 'right') { rn.cursor = Math.min(rn.value.length, rn.cursor + 1); this.requestRender(); return; }
      if (k === 'home') { rn.cursor = 0; this.requestRender(); return; }
      if (k === 'end') { rn.cursor = rn.value.length; this.requestRender(); return; }
      if (k === 'ctrl-u') { rn.value = ''; rn.cursor = 0; this.requestRender(); return; }
      return;
    }
    if (k === 'escape' || k === 'ctrl-c') {
      if (ov.query) {
        ov.query = '';
        ov.index = 0;
        this.requestRender();
      } else {
        this.state.overlay = null;
        this.requestRender();
      }
      return;
    }
    if ((k === 'f2' || k === 'alt-r') && list.length) {
      const selNow = Math.max(0, Math.min(list.length - 1, ov.index || 0));
      const target = list[selNow];
      ov.rename = { id: target.id, value: String(target.title || ''), cursor: String(target.title || '').length };
      this.requestRender();
      return;
    }
    if (k !== 'delete') ov.confirmDelete = null;
    if (k === 'delete' && list.length) {
      const selNow = Math.max(0, Math.min(list.length - 1, ov.index || 0));
      const target = list[selNow];
      if (this.session?.id === target.id) {
        this.toast('That is the current session — start a /new session before deleting it.', 'warn', 3200);
        return;
      }
      if (ov.confirmDelete !== target.id) {
        ov.confirmDelete = target.id;
        this.toast(`Press Delete again to permanently delete "${truncate(String(target.title || 'Untitled'), 40)}".`, 'warn', 3200);
        this.requestRender();
        return;
      }
      ov.confirmDelete = null;
      try {
        this.store.delete(target.id);
        ov.list = (ov.list || []).filter((s) => s.id !== target.id);
        ov.index = Math.max(0, Math.min(Math.max(0, ov.list.length - 1), ov.index || 0));
        this.toast(`Deleted session "${truncate(String(target.title || 'Untitled'), 40)}".`, 'success', 2600);
      } catch (err) {
        this.toast('Delete failed: ' + (err?.message || err), 'warn', 3000);
      }
      this.requestRender();
      return;
    }
    if (k === 'text' || k === 'paste') {
      const t = sanitizeTerminal(key.text || '').replace(/\s+/g, ' ');
      if (t) {
        ov.query = (ov.query || '') + t;
        ov.index = 0;
        this.requestRender();
      }
      return;
    }
    if (k === 'backspace') {
      ov.query = [...(ov.query || '')].slice(0, -1).join('');
      ov.index = 0;
      this.requestRender();
      return;
    }
    if (k === 'ctrl-u') {
      ov.query = '';
      ov.index = 0;
      this.requestRender();
      return;
    }
    if (!list.length) return;
    const sel = Math.max(0, Math.min(list.length - 1, ov.index || 0));
    if (k === 'up' || k === 'shift-tab' || k === 'wheel-up' || k === 'history-prev') {
      ov.index = (sel - 1 + list.length) % list.length;
      this.requestRender();
    } else if (k === 'down' || k === 'tab' || k === 'wheel-down' || k === 'history-next') {
      ov.index = (sel + 1) % list.length;
      this.requestRender();
    } else if (k === 'enter') {
      this.loadSession(list[sel].id);
    }
  }

  // -------------------------------------------------------------------------
  // Overlays: model picker / login
  // -------------------------------------------------------------------------

  buildModelEntries() {
    const entries = [{ kind: 'auto', id: 'auto', spec: 'auto', configured: true, favorite: false, health: { status: 'unknown' } }];
    const cat = this.state.catalog;
    if (!cat) return entries;
    const favorites = new Set(Array.isArray(this.config.favorites) ? this.config.favorites : []);
    const health = healthSnapshot();
    const freeByProvider = new Map();
    const pinned = [];
    const otherReady = [];
    const otherLocked = [];
    const isRouter = (e) => e.provider.id === 'openrouter' && e.model.id === 'openrouter/free';
    for (const p of cat.providers) {
      const res = cat.byProvider[p.id];
      if (!res || !res.models?.length || res.source === 'offline') continue;
      const isConn = Boolean(res.configured);
      for (const m of res.models) {
        // Tools-only catalog: non tool-capable models never appear in the picker.
        if (!modelSupportsTools(p, m)) continue;
        const spec = `${p.id}/${m.id}`;
        // Strict free check: explicit free flag or local models only. Mistral
        // (freemium / API plan required), NVIDIA credits and other paid models
        // are never listed in the free sections.
        const entry = {
          kind: 'model',
          spec,
          provider: p,
          model: m,
          configured: isConn,
          free: m.free === true || p.tier === 'local',
          tools: true,
          favorite: favorites.has(spec),
          health: health.statuses[spec] || { status: 'unknown' },
        };
        if (entry.favorite) pinned.push({ ...entry, group: 'favorites' });
        else if (entry.free) {
          if (!freeByProvider.has(p.id)) freeByProvider.set(p.id, []);
          freeByProvider.get(p.id).push(entry);
        } else {
          (isConn ? otherReady : otherLocked).push(entry);
        }
      }
    }
    // Section 1: the best (non-pinned) free model from every provider.
    // Section 2: every remaining free model, provider by provider.
    const top = [];
    const more = [];
    for (const list of freeByProvider.values()) {
      let topIdx = list.findIndex((e) => !isRouter(e) && e.model.recommended);
      if (topIdx === -1) topIdx = list.findIndex((e) => !isRouter(e));
      if (topIdx === -1) topIdx = 0;
      top.push({ ...list[topIdx], group: 'free_top' });
      list.forEach((e, i) => {
        if (i !== topIdx) more.push({ ...e, group: 'free_more' });
      });
    }
    return [
      ...entries,
      ...pinned,
      ...top,
      ...more,
      ...otherReady.map((e) => ({ ...e, group: 'other_connected' })),
      ...otherLocked.map((e) => ({ ...e, group: 'other_locked' })),
    ];
  }

  openModelPicker() {
    const entries = this.buildModelEntries();
    const hasReady = entries.some((e) => e.kind !== 'auto' && e.configured);
    // Session memory: reopen where you left off (tab + search text).
    const mem = this.state.pickerMemory || null;
    const tab = mem?.tab && ['ready', 'free', 'favorites', 'all'].includes(mem.tab) ? mem.tab : hasReady ? 'ready' : 'all';
    const overlay = {
      type: 'model',
      entries,
      query: typeof mem?.query === 'string' ? mem.query : '',
      index: 0,
      tab,
      freeOnly: tab === 'free',
      favoritesOnly: tab === 'favorites',
      refreshing: false,
      error: null,
    };
    // Preselect the current model so the user sees where they are.
    const current = this.state.modelSpec || this.config.model || 'auto';
    const filtered = pickerFilteredEntries(overlay);
    let idx = filtered.findIndex((e) => e.spec === current);
    if (idx === -1 && current !== 'auto') idx = filtered.findIndex((e) => e.kind === 'auto');
    if (idx >= 0) overlay.index = idx;
    this.state.overlay = overlay;
    this.requestRender();
    this._runAsync(this.refreshCatalogsForOverlay());
  }

  rebuildModelOverlay(preferredSpec = null) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'model') return;
    const before = pickerFilteredEntries(ov);
    const prevSpec = preferredSpec || before[Math.max(0, Math.min(before.length - 1, ov.index || 0))]?.spec || 'auto';
    ov.entries = this.buildModelEntries();
    const after = pickerFilteredEntries(ov);
    let idx = after.findIndex((e) => e.spec === prevSpec);
    if (idx === -1) idx = 0;
    ov.index = Math.max(0, Math.min(Math.max(0, after.length - 1), idx));
  }

  async refreshCatalogsForOverlay() {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'model' || ov.refreshing) return;
    ov.refreshing = true;
    ov.error = null;
    this.requestRender();
    try {
      const cat = await getCatalog(this.config, { refresh: true });
      if (this.disposed) return;
      this.applyCatalog(cat);
    } catch (err) {
      if (!this.disposed && this.state.overlay === ov) ov.error = err?.message || String(err);
    } finally {
      if (!this.disposed && this.state.overlay === ov) {
        ov.refreshing = false;
        this.requestRender();
      }
    }
  }

  handleModelKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'model') return;
    const k = key.name;
    const filtered = pickerFilteredEntries(ov);
    const sel = Math.max(0, Math.min(Math.max(0, filtered.length - 1), ov.index || 0));
    const tabs = ['ready', 'free', 'favorites', 'all'];
    const remember = () => {
      this.state.pickerMemory = { tab: ov.tab, query: ov.query || '' };
    };
    const setTab = (next) => {
      ov.tab = next;
      ov.freeOnly = next === 'free';
      ov.favoritesOnly = next === 'favorites';
      ov.index = 0;
      remember();
      this.requestRender();
    };
    if (k === 'escape' || k === 'ctrl-c') {
      this.state.overlay = null;
      this.requestRender();
      return;
    }
    if (k === 'ctrl-r') {
      this._runAsync(this.refreshCatalogsForOverlay());
      return;
    }
    if (k === 'tab' || k === 'right') {
      const cur = tabs.indexOf(ov.tab || 'all');
      setTab(tabs[(cur + 1) % tabs.length]);
      return;
    }
    if (k === 'shift-tab' || k === 'left') {
      const cur = tabs.indexOf(ov.tab || 'all');
      setTab(tabs[(cur - 1 + tabs.length) % tabs.length]);
      return;
    }
    if (k === 'ctrl-f') {
      setTab(ov.tab === 'free' ? 'all' : 'free');
      return;
    }
    if (k === 'ctrl-b') {
      if (ov.tab !== 'favorites' && !(ov.entries || []).some((e) => e.favorite)) {
        this.toast('No favorites yet — select a model and press Ctrl+T to pin it.', 'info', 2400);
        return;
      }
      setTab(ov.tab === 'favorites' ? 'all' : 'favorites');
      return;
    }
    if (k === 'ctrl-y' || k === 'alt-c') {
      if (!filtered.length) return;
      const e = filtered[sel];
      const text = e.kind === 'auto' ? 'auto' : e.spec;
      this.copyToClipboard(text, `Copied ${truncate(text, 48)}`);
      return;
    }
    if (k === 'ctrl-t') {
      if (!filtered.length) return;
      const e = filtered[sel];
      if (e.kind === 'auto') {
        this.toast('Auto is always available — pin a specific model with Ctrl+T.', 'info', 2200);
        return;
      }
      const favs = new Set(Array.isArray(this.config.favorites) ? this.config.favorites : []);
      const added = !favs.has(e.spec);
      if (added) favs.add(e.spec);
      else favs.delete(e.spec);
      this.config.favorites = [...favs];
      try {
        saveConfig(this.config);
      } catch (err) {
        this.toast('Could not save favorites: ' + err.message, 'warn', 2800);
      }
      this.rebuildModelOverlay(e.spec);
      this.toast(added ? `★ Pinned ${truncate(e.spec, 42)}` : `Unpinned ${truncate(e.spec, 42)}`, added ? 'success' : 'info', 2000);
      this.requestRender();
      return;
    }
    if (k === 'up' || k === 'wheel-up' || k === 'history-prev') {
      if (filtered.length) ov.index = (sel - 1 + filtered.length) % filtered.length;
      this.requestRender();
      return;
    }
    if (k === 'down' || k === 'wheel-down' || k === 'history-next') {
      if (filtered.length) ov.index = (sel + 1) % filtered.length;
      this.requestRender();
      return;
    }
    if (k === 'pageup') {
      if (filtered.length) ov.index = Math.max(0, sel - 6);
      this.requestRender();
      return;
    }
    if (k === 'pagedown') {
      if (filtered.length) ov.index = Math.min(filtered.length - 1, sel + 6);
      this.requestRender();
      return;
    }
    if (k === 'text' || k === 'paste') {
      const t = sanitizeTerminal(key.text || '').replace(/\s+/g, ' ');
      if (t) {
        ov.query = (ov.query || '') + t;
        ov.index = 0;
        remember();
        this.requestRender();
      }
      return;
    }
    if (k === 'backspace') {
      const arr = [...(ov.query || '')];
      arr.pop();
      ov.query = arr.join('');
      ov.index = 0;
      remember();
      this.requestRender();
      return;
    }
    if (k === 'ctrl-u') {
      ov.query = '';
      ov.index = 0;
      remember();
      this.requestRender();
      return;
    }
    if (k === 'enter') {
      if (!filtered.length) return;
      const e = filtered[sel];
      if (e.kind === 'auto') {
        this.applyModel('auto');
        this.state.overlay = null;
        this.toast('Model set to auto — best available free model with automatic failover.', 'success', 3000);
        return;
      }
      if (e.configured) {
        this.applyModel(e.spec);
        this.state.overlay = null;
        this.toast(`Model set to ${e.spec}`, 'success', 2600);
        return;
      }
      this._openLoginForProvider(e.provider, e.spec);
    }
  }

  applyModel(spec, { silent = false } = {}) {
    this.config.model = spec;
    try {
      saveConfig(this.config);
    } catch (err) {
      if (!silent) this.toast('Could not save config: ' + err.message, 'warn', 3000);
    }
    this.state.modelSpec = spec;
    this.state.lastUsedSpec = null;
    this.updateContextLimit();
    this.requestRender();
  }

  // -------------------------------------------------------------------------
  // Overlays: approval
  // -------------------------------------------------------------------------

  requestApproval(req) {
    if (this.disposed) return Promise.resolve('deny');
    return new Promise((resolve) => {
      this.state.overlay = { type: 'approval', request: req, selected: 0, _resolve: resolve };
      this.requestRender();
    });
  }

  _approvalOptions(req) {
    const opts = [{ key: 'once', ans: 'once' }];
    if (req.allowSession !== false) opts.push({ key: 'session', ans: 'session' });
    opts.push({ key: 'deny', ans: 'deny' });
    return opts;
  }

  resolveApproval(answer) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'approval') return;
    const resolve = ov._resolve;
    this.state.overlay = null;
    this.requestRender();
    resolve?.(answer);
  }

  handleApprovalKey(key) {
    const ov = this.state.overlay;
    if (!ov || ov.type !== 'approval') return;
    const opts = this._approvalOptions(ov.request || {});
    const n = opts.length;
    const sel = Math.max(0, Math.min(n - 1, ov.selected || 0));
    const k = key.name;
    if (k === 'pageup' || k === 'pagedown' || k === 'shift-up' || k === 'shift-down') {
      const max = ov._maxPreviewScroll || 0;
      if (max > 0) {
        const delta = k === 'pageup' || k === 'shift-up' ? -6 : 6;
        ov.previewScroll = Math.max(0, Math.min(max, (ov.previewScroll || 0) + delta));
        this.requestRender();
      }
      return;
    }
    if (k === 'left' || k === 'up' || k === 'shift-tab' || k === 'wheel-up' || k === 'history-prev') {
      ov.selected = (sel - 1 + n) % n;
      this.requestRender();
      return;
    }
    if (k === 'right' || k === 'down' || k === 'tab' || k === 'wheel-down' || k === 'history-next') {
      ov.selected = (sel + 1) % n;
      this.requestRender();
      return;
    }
    if (k === 'enter') {
      this.resolveApproval(opts[sel].ans);
      return;
    }
    if (k === 'escape') {
      this.resolveApproval('deny');
      return;
    }
    if (k === 'ctrl-c' || k === 'ctrl-d') {
      this.resolveApproval('deny');
      this.abortRun();
      return;
    }
    if (k === 'text') {
      const t = key.text.trim().toLowerCase();
      if (!t || t.length > 6) return;
      if (t === '1' || t === 'y' || t === 'yes' || t === 'o' || t === 'once') return this.resolveApproval('once');
      if (t === '2') return this.resolveApproval(opts[1].ans);
      if (t === '3') return this.resolveApproval(opts[n - 1].ans);
      if (t === 'a' || t === 's' || t === 'always' || t === 'session') return this.resolveApproval(ov.request?.allowSession !== false ? 'session' : 'deny');
      if (t === 'n' || t === 'no' || t === 'd' || t === 'deny') return this.resolveApproval('deny');
    }
  }

  // -------------------------------------------------------------------------
  // Agent turn
  // -------------------------------------------------------------------------

  /**
   * Local servers started after Lemurix launched (or still starting) show as
   * offline with no models, which silently excludes them from auto mode.
   * Re-probe just those providers before a turn so Ollama/LM Studio/etc.
   * join the chain as soon as they appear.
   */
  async refreshOfflineLocals() {
    const cat = this.state.catalog;
    if (!cat?.providers) return;
    const stale = cat.providers.filter((provider) => {
      if (!provider.local || provider.invalid) return false;
      const res = cat.byProvider[provider.id];
      return !res || res.source === 'offline' || !(res.models || []).length;
    });
    if (!stale.length) return;
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined;
    await Promise.all(
      stale.map(async (provider) => {
        try {
          const res = await modelsForProvider(provider, this.config, { refresh: true, signal });
          if (!this.disposed) cat.byProvider[provider.id] = res;
        } catch {
          /* still offline; the turn proceeds without it */
        }
      }),
    );
    this.state.context.limit = contextLimitFor(this.state.catalog, this.state.modelSpec, this.state.lastUsedSpec, this.config.autoOrder);
    this.requestRender();
  }

  async startAgentTurn(promptText, { displayText = null, appendUserItem = true, appendSessionUser = true } = {}) {
    const st = this.state;
    if (st.running || st.compacting || this.disposed) return;
    if (!this.session) this.session = newSession({ cwd: this.cwd, model: st.modelSpec, mode: st.mode });
    this.session.cwd = this.cwd;
    let shownText = displayText ?? promptText;
    const attachmentNotices = [];
    let promptImages = null;
    if (appendSessionUser) {
      const consumed = this._consumePendingImages(promptText);
      if (consumed.images.length) {
        promptText = consumed.text;
        promptImages = consumed.images;
        attachmentNotices.push(...consumed.notices);
        if (typeof shownText === 'string') {
          for (const raw of consumed.paths) shownText = shownText.split('@' + raw).join('@' + path.basename(raw));
        }
      }
    }
    if (appendSessionUser && typeof promptText === 'string' && promptText.includes('@')) {
      const expanded = expandFileMentions(promptText, { cwd: this.cwd, roots: this.permissions?.roots?.() || [this.cwd] });
      if (expanded.attached.length || expanded.skipped.length || expanded.images?.length) {
        promptText = expanded.text;
        if (expanded.images?.length) {
          promptImages = [...(promptImages || []), ...expanded.images];
          attachmentNotices.push({ level: 'info', text: `Attached ${expanded.images.length} image${expanded.images.length === 1 ? '' : 's'}: ${expanded.images.map((a) => a.path).join(', ')} — needs a vision-capable model` });
        }
        if (expanded.attached.length) {
          attachmentNotices.push({ level: 'info', text: `Attached ${expanded.attached.length} file${expanded.attached.length === 1 ? '' : 's'}: ${expanded.attached.map((a) => a.path).join(', ')}` });
        }
        for (const skipped of expanded.skipped) {
          attachmentNotices.push({ level: 'warn', text: `@${skipped.path} not attached (${skipped.reason})` });
        }
      }
    }
    st._turnStartIndex = st.items.length;
    if (appendUserItem) st.items.push({ type: 'user', text: shownText, at: Date.now() });
    for (const notice of attachmentNotices) st.items.push({ type: 'notice', level: notice.level, text: notice.text });
    st.scroll = 0;
    st.running = true;
    st.runStartedAt = Date.now();
    st.gitBranch = detectGitBranch(this.cwd);
    st.activeSpec = null;
    st.currentStreamId = null;
    const ac = new AbortController();
    st.runAbort = ac;
    await this._createCheckpoint(shownText);
    this.requestRender();
    try {
      await this.refreshOfflineLocals();
      const res = await runAgent({
        prompt: appendSessionUser ? promptText : null,
        displayText: appendSessionUser ? shownText : null,
        images: appendSessionUser ? promptImages : null,
        session: this.session,
        store: this.store,
        config: this.config,
        permissions: this.permissions,
        workspace: this.cwd,
        emit: (ev) => this.onAgentEvent(ev),
        signal: ac.signal,
        modelSpec: st.modelSpec,
        includeInstructions: !this._instructionsGated,
        mcp: this.mcp || null,
        maxSteps: Number.isFinite(Number(this.flags.maxSteps)) && Number(this.flags.maxSteps) >= 1 ? Number(this.flags.maxSteps) : undefined,
        catalog: st.catalog || null,
      });
      if (!this.disposed && res?.finishReason === 'complete' && res.usage) {
        // Context meter was already updated in assistant_done; nothing else to do.
      }
    } catch (err) {
      if (!this.disposed) {
        st.items.push({ type: 'notice', level: 'error', text: 'Agent error: ' + sanitizeTerminal(err?.message || String(err)) });
      }
    } finally {
      st.running = false;
      st.runStartedAt = null;
      st.runAbort = null;
      st.activeSpec = null;
      st.currentStreamId = null;
      if (!this.disposed) {
        const turnStats = summarizeToolChanges(st.items.slice(Number.isInteger(st._turnStartIndex) ? st._turnStartIndex : st.items.length));
        this._pushTurnSummary();
        await this._runVerifyHook(turnStats);
        this.loadSessions();
        this.drainQueue();
        this.requestRender();
      }
    }
  }

  openQueueOverlay() {
    const st = this.state;
    if (!st.queued?.length) {
      this.toast('Queue is empty — type a message and press Enter while the agent runs to queue it.', 'info', 3000);
      return;
    }
    st.overlay = { type: 'queue', index: 0 };
    this.requestRender();
  }

  handleQueueKey(key) {
    const st = this.state;
    const ov = st.overlay;
    if (!ov || ov.type !== 'queue') return;
    const q = st.queued || [];
    const clamp = () => {
      ov.index = q.length ? Math.max(0, Math.min(q.length - 1, ov.index || 0)) : 0;
    };
    clamp();
    const k = key.name;
    const close = () => {
      st.overlay = null;
      this.requestRender();
    };
    if (k === 'escape') return close();
    if (k === 'ctrl-c') {
      close();
      this.abortRun();
      return;
    }
    if (k === 'up' || k === 'history-prev' || k === 'wheel-up' || (k === 'text' && key.text === 'k')) {
      if (q.length) ov.index = (ov.index - 1 + q.length) % q.length;
      this.requestRender();
      return;
    }
    if (k === 'down' || k === 'history-next' || k === 'wheel-down' || (k === 'text' && key.text === 'j')) {
      if (q.length) ov.index = (ov.index + 1) % q.length;
      this.requestRender();
      return;
    }
    if (k === 'pageup' || k === 'pagedown') {
      ov.index += k === 'pageup' ? -3 : 3;
      clamp();
      this.requestRender();
      return;
    }
    if (k === 'shift-up' || k === 'shift-down') {
      const dir = k === 'shift-up' ? -1 : 1;
      const target = ov.index + dir;
      if (target >= 0 && target < q.length) {
        const [item] = q.splice(ov.index, 1);
        q.splice(target, 0, item);
        ov.index = target;
      }
      this.requestRender();
      return;
    }
    if (k === 'backspace' || k === 'delete') {
      if (!q.length) return;
      q.splice(ov.index, 1);
      clamp();
      if (!q.length) {
        close();
        this.toast('Queue cleared.', 'info', 1800);
      } else {
        this.toast(`Removed queued message — ${q.length} left`, 'info', 1600);
        this.requestRender();
      }
      return;
    }
    if (k === 'enter') {
      if (!q.length) return close();
      const [text] = q.splice(ov.index, 1);
      st.overlay = null;
      const inp = st.input;
      inp.value = text;
      inp.cursor = text.length;
      inp.historyIndex = -1;
      inp.draft = '';
      st.slashIndex = 0;
      this.toast(st.running ? 'Editing queued message in the composer — Enter re-queues it' : 'Editing queued message in the composer — Enter sends it', 'info', 2800);
      this.requestRender();
      return;
    }
  }

  /** Start the next queued prompt (if any) once the current run finishes. */
  drainQueue() {
    const st = this.state;
    if (this.disposed || st.compacting) return;
    const next = st.queued?.shift();
    if (next) {
      if (st.overlay?.type === 'queue') {
        if (!st.queued.length) st.overlay = null;
        else st.overlay.index = Math.max(0, Math.min(st.queued.length - 1, st.overlay.index || 0));
      }
      this.toast('Running queued message…', 'info', 1400);
      this._runAsync(this.startAgentTurn(next));
    }
  }

  /** Desktop notification (OSC 777) or bell for long finished runs. */
  _maybeNotifyTurnComplete(startedAt) {
    try {
      const mode = this.config?.ui?.notify ?? 'auto';
      if (mode === 'off' || mode === false) return;
      const elapsed = startedAt ? Date.now() - startedAt : 0;
      if (elapsed < 10_000) return; // short turns already have your attention
      if (mode === 'bell') process.stdout.write('\x07');
      else process.stdout.write('\x1b]777;notify;Lemurix;Turn complete\x07');
    } catch {
      /* best effort */
    }
  }

  onAgentEvent(ev) {
    // Streaming deltas rewrite the frame under any mouse selection, but the
    // selection now tracks its anchor row (see _trackSelection) and copies
    // from its press-time snapshot, so it survives the stream untouched.
    if (this.disposed) return;
    const st = this.state;
    switch (ev.type) {
      case 'notice': {
        const level = ev.level === 'warn' ? 'warn' : ev.level === 'error' ? 'error' : 'info';
        st.items.push({ type: 'notice', level, text: ev.message || '' });
        this.requestRender();
        break;
      }
      case 'request_start': {
        const id = `s${++st.streamSeq}`;
        st.currentStreamId = id;
        st.activeSpec = ev.spec;
        st.items.push({
          type: 'assistant',
          id,
          text: '',
          reasoning: '',
          streaming: true,
          model: ev.spec,
          credentialId: ev.credentialId || null,
          keyLabel: ev.keyLabel || null,
          startedAt: Date.now(),
          phase: 'thinking',
          hasToolCalls: false,
          at: Date.now(),
        });
        this.requestRender();
        break;
      }
      case 'reasoning_delta': {
        const it = lastStreamItem(st);
        if (it) {
          it.reasoning = (it.reasoning || '') + (ev.delta || '');
          this.requestRender();
        }
        break;
      }
      case 'text_delta': {
        const it = lastStreamItem(st);
        if (it) {
          it.text = (it.text || '') + (ev.delta || '');
          it.phase = 'writing';
          this.requestRender();
        }
        break;
      }
      case 'request_reset': {
        const current = st.items.find((it) => it.type === 'assistant' && it.id === st.currentStreamId && it.streaming);
        if (current && ev.reason !== 'Cancelled' && (current.text || current.reasoning)) {
          // Never duplicate or hide partial output when a stream fails. The
          // turn can still be retried from the final user message.
          current.streaming = false;
          current.error = true;
        } else {
          st.items = st.items.filter((it) => !(it.type === 'assistant' && it.id === st.currentStreamId && it.streaming));
        }
        st.currentStreamId = null;
        st.activeSpec = null;
        this.requestRender();
        break;
      }
      case 'request_end': {
        const it = lastStreamItem(st);
        if (it) {
          it.durationMs = ev.durationMs;
          it.usage = ev.usage;
          it.routedModel = ev.resolvedModel || null;
          it.credentialId = ev.credentialId || it.credentialId || null;
          it.keyLabel = ev.keyLabel || it.keyLabel || null;
        }
        this.requestRender();
        break;
      }
      case 'assistant_done': {
        const msg = ev.message || {};
        let it = lastStreamItem(st);
        if (!it) {
          it = { type: 'assistant', id: `h${st.items.length}`, at: msg.at || Date.now() };
          st.items.push(it);
        }
        it.text = msg.content || '';
        it.reasoning = msg.reasoning || '';
        it.streaming = false;
        it.model = msg.model || it.model;
        it.routedModel = msg.routedModel || null;
        it.credentialId = msg.credentialId || it.credentialId || null;
        it.keyLabel = msg.keyLabel || it.keyLabel || null;
        it.durationMs = msg.durationMs || it.durationMs;
        it.usage = msg.usage || it.usage;
        it.hasToolCalls = Boolean(msg.tool_calls?.length);
        it.error = false;
        st.currentStreamId = null;
        if (msg.model) st.lastUsedSpec = msg.model;
        if (msg.usage) {
          st.context.tokens = Math.max(0, (msg.usage.promptTokens || 0) + (msg.usage.completionTokens || 0));
          this.updateContextLimit();
        }
        this.requestRender();
        break;
      }
      case 'tool_start': {
        st.items.push({
          type: 'tool',
          id: ev.id,
          callId: ev.id,
          name: ev.name || 'tool',
          args: ev.args || {},
          summary: ev.summary || '',
          status: 'running',
          startedAt: Date.now(),
          liveOutput: '',
          content: '',
          meta: {},
        });
        this.requestRender();
        break;
      }
      case 'tool_output': {
        const it = lastRunningTool(st, ev.id);
        if (it && it.status === 'running') {
          it.liveOutput = (it.liveOutput || '') + (ev.text || '');
          if (it.liveOutput.length > 24_000) it.liveOutput = it.liveOutput.slice(-24_000);
          this.requestRender();
        }
        break;
      }
      case 'tool_end': {
        let it = lastRunningTool(st, ev.id);
        if (!it) {
          it = { type: 'tool', id: ev.id, callId: ev.id, name: ev.name || 'tool', args: {}, summary: '', status: 'running', startedAt: Date.now(), liveOutput: '', content: '', meta: {} };
          st.items.push(it);
        }
        it.status = ev.denied ? 'denied' : ev.isError ? 'error' : 'ok';
        it.content = ev.content || '';
        it.meta = ev.meta || {};
        if (ev.name === 'todo' && Array.isArray(ev.meta?.todos)) {
          const todosItem = { type: 'todos', todos: ev.meta.todos };
          const tIdx = st.items.findIndex((i) => i.type === 'todos');
          if (tIdx >= 0) st.items[tIdx] = todosItem;
          else st.items.push(todosItem);
        }
        it.durationMs = ev.durationMs || 0;
        it.endedAt = Date.now();
        this.requestRender();
        break;
      }
      case 'error': {
        st.items.push({ type: 'notice', level: 'error', text: ev.message || 'Request failed.' });
        this.requestRender();
        break;
      }
      case 'done': {
        this._maybeNotifyTurnComplete(st.runStartedAt);
        st.running = false;
        st.runAbort = null;
        st.currentStreamId = null;
        st.activeSpec = null;
        // A cancelled or failed stream must never leave a spinner item behind.
        st.items = st.items.filter((it) => !(it.type === 'assistant' && it.streaming));
        this.requestRender();
        break;
      }
      default:
        break;
    }
  }

  // -------------------------------------------------------------------------
  // Compaction
  // -------------------------------------------------------------------------

  async compactConversation() {
    const st = this.state;
    if (st.running) {
      this.toast('Agent is busy — press Esc to cancel first.', 'warn', 2200);
      return;
    }
    if (st.compacting) return;
    const msgs = this.session?.messages || [];
    if (msgs.length < 2) {
      this.toast('Nothing to compact yet.', 'info', 2200);
      return;
    }
    const ac = new AbortController();
    st.compactAbort = ac;
    st.compacting = { startedAt: Date.now() };
    this.requestRender();
    let oldLen = msgs.length;
    try {
      const cat = await this.ensureCatalog();
      if (ac.signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      const resolved = await resolveCandidates(this.config, { spec: st.modelSpec, catalog: cat, signal: ac.signal });
      const cand = resolved.candidates[0];
      if (!cand) throw new Error('No provider is available to summarize the conversation.');
      const transcript = transcriptForSummary(msgs);
      const prompt = [
        {
          role: 'system',
          content:
            'You are a precise conversation summarizer for a coding agent. Summarize the conversation so the agent can continue the work seamlessly in a fresh context. Preserve: the user goals and preferences, decisions made, files read or changed (with paths), commands run and their outcomes, errors and how they were resolved, current state, and pending next steps. Use concise bullet points grouped under short headings. Do not invent anything; if something is unknown, omit it. Output only the summary.',
        },
        { role: 'user', content: `Summarize this conversation:\n\n${transcript}` },
      ];
      let summary = '';
      await streamChat({
        provider: cand.provider,
        credential: cand.credential,
        model: cand.model,
        messages: prompt,
        temperature: 0.1,
        signal: ac.signal,
        onEvent: (ev) => {
          if (ev.type === 'text') summary += ev.text;
        },
      });
      if (ac.signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (!summary.trim()) throw new Error('The model returned an empty summary.');
      if (this.disposed) return;
      this.session.summary = summary.trim();
      this.session.messages = [];
      this.session.compactedAt = Date.now();
      this.session.model = st.modelSpec;
      try {
        this.store.save(this.session);
      } catch {
        /* best effort */
      }
      st.items = [
        {
          type: 'notice',
          level: 'info',
          text: `Compacted ${oldLen} messages into a summary (${this.session.summary.length} chars). It is saved with this session and included in future prompts.`,
        },
      ];
      st.scroll = 0;
      st.activeSpec = null;
      st.context.tokens = Math.ceil(this.session.summary.length / 3.6) + 40;
      this.updateContextLimit();
      this.toast('Context compacted', 'success', 2600);
      this.loadSessions();
    } catch (err) {
      if (this.disposed) return;
      if (err?.name === 'AbortError' || err?.code === 'aborted' || ac.signal.aborted) this.toast('Compaction cancelled', 'info', 2200);
      else this.toast('Compaction failed: ' + truncate(err?.message || String(err), 90), 'error', 4200);
    } finally {
      st.compacting = null;
      st.compactAbort = null;
      this.requestRender();
    }
  }
}

export async function startTui({ parsed, ui = null, config, cwd }) {
  const app = new TuiApp({ parsed, ui, config, cwd });
  await app.run();
  return app;
}
