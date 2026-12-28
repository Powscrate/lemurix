import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODE_INFO } from '../permissions.js';
import { displayPath, shortPath } from '../paths.js';
import { redactSecrets } from '../util/redact.js';
import { applyAnsiBg, padAnsi, sanitizeTerminal, stringWidth, stripAnsi, truncateAnsi, wrapAnsi } from '../util/ansi.js';
import { formatDuration, formatTokens, parseModelSpec, relativeTime, truncate } from '../util/misc.js';
import { THEME, MODE_COLORS, providerColor, modelBadge, getGlyphs } from './theme.js';
import { copyVisibleLines, copySelectionText, normalizedSelection } from './copy.js';
import { renderMarkdown } from './markdown.js';
import { gradientText, gradientColorAt, renderLogo } from './logo.js';
import { renderBox } from './log.js';
import { TUI_COMMANDS, slashMenuMatches } from './commands.js';
import { activeMention, filterMentionFiles } from '../util/mentions.js';
import { layoutInput, windowRows } from './editor.js';

const DARK = THEME.bg;

export function spinnerGlyph(glyphs, now = Date.now()) {
  return glyphs.spinner[Math.floor(now / 130) % glyphs.spinner.length];
}

/** Pulsing accent color (amber breathing between accent and accentHi). */
export function pulseFg(theme, now = Date.now(), a = theme.accent, b = theme.accentHi, motion = true) {
  if (!motion) return a;
  const t = (Math.sin(now / 280) + 1) / 2;
  return gradientColorAt(t, [a, b]);
}

function motionOn(state) {
  return state?.config?.ui?.animations !== false;
}

/** A short display string with the amber spectrum sweeping through it.
 *  Used for live status lines ("Thinking…") so the eye catches motion
 *  without any extra glyphs. Stripped text is unchanged. */
export function shimmerText(text, P, now = Date.now(), motion = true, theme = null) {
  const str = String(text ?? '');
  if (P.level === 0 || !str) return str;
  if (!motion) return theme ? P.fg(theme.textDim, str) : str;
  const phase = (now / 1600) % 1;
  const total = Math.max(1, [...str].length);
  let out = '';
  let x = 0;
  for (const ch of str) {
    if (ch === ' ') out += ch;
    else out += P.style(ch, { fg: gradientColorAt((x / total + phase) % 1), bold: false });
    x += 1;
  }
  return out;
}

/** True when the transcript ends in a failed turn (error notice or errored
 *  assistant item) — the state where Enter-on-empty retries (/retry). */
export function lastTurnFailed(state) {
  const items = state?.items || [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!it) continue;
    if (it.type === 'notice' && it.level === 'error') return true;
    if (it.type === 'assistant') return Boolean(it.error);
    if (it.type === 'user') return false;
  }
  return false;
}

function fit(line, width) {
  const s = line ?? '';
  const w = stringWidth(s);
  if (w > width) return truncateAnsi(s, width);
  return s + ' '.repeat(Math.max(0, width - w));
}

function wrapStyled(styled, width) {
  return wrapAnsi(styled, Math.max(8, width));
}

// ===========================================================================
// Header / footer
// ===========================================================================

export function renderHeader(state, width, P, theme, glyphs) {
  const bg = theme.panel;
  const S = (text, spec = {}) => P.style(text, { bg, ...spec });
  const brandText = ` ${glyphs.brand} LEMURIX `;
  const brandW = stringWidth(brandText);
  const brand = P.style(brandText, { fg: DARK, bg: theme.accent, bold: true });
  const modeInfo = MODE_INFO[state.mode] || MODE_INFO.ask;
  const modeColor = MODE_COLORS[state.mode]?.bg || theme.accent;
  const modePill = P.style(` ${modeInfo.label} `, { fg: DARK, bg: modeColor, bold: true });
  const active = state.activeSpec || state.modelSpec || 'auto';
  const parsed = parseModelSpec(active);
  const mColor = parsed.provider ? providerColor(parsed.provider) : theme.accentHi;
  let ctxChip = '';
  if (state.context?.tokens) {
    const pct = Math.min(100, Math.max(0, Math.round((state.context.tokens / state.context.limit) * 100)));
    ctxChip = S(` ctx ${pct}% `, { fg: pct >= 85 ? theme.red : theme.textDim, bg: theme.panelAlt });
  }
  // A permanent tool-capability badge makes the catalog contract visible at a glance.
  const toolsChip = width >= 76 ? S(' TOOLS ', { fg: theme.teal, bg: theme.panelAlt, bold: true }) : '';
  const lockChip = state.config?.fallback === false ? S(' LOCK ', { fg: theme.yellow, bg: theme.panelAlt, bold: true }) : '';
  const ctxW = ctxChip ? stringWidth(ctxChip) + 1 : 0;
  const lockW = lockChip ? stringWidth(lockChip) + 1 : 0;
  const toolsW = toolsChip ? stringWidth(toolsChip) + 1 : 0;
  const modeW = stringWidth(modePill);
  const maxModelW = Math.max(8, width - brandW - modeW - ctxW - lockW - toolsW - 6);
  const modelText = truncate(active, Math.max(6, maxModelW - 4));
  const modelChip = S(` ${glyphs.brandAlt} ${modelText} `, { fg: mColor, bg: theme.panelAlt, bold: true });
  const right = modePill + S(' ') + modelChip + (toolsChip ? S(' ') + toolsChip : '') + (lockChip ? S(' ') + lockChip : '') + (ctxChip ? S(' ') + ctxChip : '') + S(' ');
  const rightW = stringWidth(right);
  const cwdLabel = sanitizeTerminal(displayPath(state.cwd));
  let cwdPart = '';
  let cwdW = 0;
  const roomForCwd = width - brandW - rightW;
  if (roomForCwd >= 10) {
    const text = truncate(cwdLabel, roomForCwd - 2);
    cwdPart = S(' ' + text, { fg: theme.textDim });
    cwdW = stringWidth(cwdPart);
  }
  // Git branch chip next to the path (only when it comfortably fits).
  let branchPart = '';
  const branch = state.gitBranch ? sanitizeTerminal(String(state.gitBranch)) : '';
  if (branch && roomForCwd >= 22 && cwdW + stringWidth(branch) + 4 <= roomForCwd) {
    const text = truncate(branch, Math.max(6, roomForCwd - cwdW - 5));
    branchPart = S(` ${glyphs.branchSep} `, { fg: theme.border }) + S(text, { fg: theme.teal });
    cwdW += stringWidth(branchPart);
  }
  const gap = Math.max(0, width - brandW - cwdW - rightW);
  return brand + cwdPart + branchPart + S(' '.repeat(gap)) + right;
}

export function renderFooter(state, width, P, theme, glyphs, now = Date.now()) {
  const key = (k) => P.fg(theme.textDim, k);
  const txt = (t) => P.fg(theme.textFaint, t);
  const dot = txt(' · ');
  // Toasts win over everything (including overlay hints) so picker actions
  // such as pin/unpin and "no favorites yet" give visible feedback.
  if (state.toast) {
    const tone = state.toast.tone || 'info';
    const color = tone === 'success' ? theme.green : tone === 'warn' ? theme.yellow : tone === 'error' ? theme.red : theme.accent;
    const icon = tone === 'warn' ? '!' : tone === 'error' ? glyphs.cross : tone === 'success' ? glyphs.check : glyphs.brand;
    const text = truncate(sanitizeTerminal(state.toast.text || ''), Math.max(10, width - 8));
    return fit('  ' + P.fg(color, icon) + ' ' + P.fg(tone === 'warn' || tone === 'error' ? theme.text : theme.textDim, text), width);
  }
  const ov = state.overlay;
  if (ov) {
    let left;
    if (ov.type === 'approval') {
      left = '  ' + key('←→') + txt(' choose') + dot + key('Enter') + txt(' confirm') + dot + key('1/2/3') + txt(' quick pick');
      if (ov._previewRows > ov._previewBudget) left += dot + key('PgUp/PgDn') + txt(' diff');
      left += dot + key('Esc') + txt(' deny');
    } else if (ov.type === 'model') left = '  ' + key('Tab/←→') + txt(' view') + dot + key('↑↓') + txt(' move') + dot + key('Enter') + txt(' select') + dot + key('Ctrl+T') + txt(' pin') + dot + key('Ctrl+Y') + txt(' copy') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'copy') left = '  ' + key('↑↓') + txt(' move') + dot + key('Shift+↑↓') + txt(' select') + dot + key('Ctrl+A') + txt(' all') + dot + key('Enter') + txt(' copy') + dot + key('type') + txt(' filter') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'login') left = ov.stage === 'pick' ? '  ' + key('↑↓') + txt(' move') + dot + key('Enter') + txt(' connect') + dot + key('Esc') + txt(' close') : '  ' + key('Enter') + txt(' verify & save') + dot + key('Esc') + txt(' back');
    else if (ov.type === 'help') left = '  ' + key('↑↓ / PgUp / PgDn') + txt(' scroll') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'health') left = '  ' + key('↑↓') + txt(' move') + dot + key('r') + txt(' refresh') + dot + key('x') + txt(' clear cooldowns') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'sessions') left = '  ' + key('↑↓') + txt(' move') + dot + key('type') + txt(' search') + dot + key('F2') + txt(' rename') + dot + key('Enter') + txt(' resume') + dot + key('Del') + txt(' delete') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'tasks') left = '  ' + key('↑↓') + txt(' move') + dot + key('x') + txt(' kill') + dot + key('o') + txt(' output') + dot + key('r') + txt(' refresh') + dot + key('c') + txt(' clear') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'context') left = '  ' + key('↑↓ / PgUp / PgDn') + txt(' scroll') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'queue') left = '  ' + key('↑↓') + txt(' select') + dot + key('Shift+↑↓') + txt(' reorder') + dot + key('Enter') + txt(' edit') + dot + key('⌫') + txt(' remove') + dot + key('Esc') + txt(' close · run continues');
    else left = '  ' + key('Esc') + txt(' close');
    return fit(left, width);
  }
  if (state.historySearch) {
    return fit('  ' + key('↑↓ / Ctrl+R') + txt(' cycle') + dot + key('Enter') + txt(' use prompt') + dot + key('Esc') + txt(' cancel'), width);
  }
  let right = '';
  const locked = state.config?.fallback === false;
  const lock = locked ? P.fg(theme.yellow, 'LOCK · ') : '';
  // Live OpenRouter free-request quota — the clearest early warning before a
  // provider starts returning 429s.
  const daily = state.openRouterLimits?.freeDaily;
  let quota = '';
  if (daily && daily.limit != null) {
    const remaining = daily.remaining != null ? daily.remaining : Math.max(0, daily.limit - daily.used);
    const color = remaining <= 0 ? theme.red : remaining <= 5 ? theme.yellow : theme.green;
    quota = P.fg(color, `OR ${daily.used}/${daily.limit}${remaining <= 0 ? ' LIMIT' : ' free'}`) + ' · ';
  }
  if (width >= 60) {
    const queued = state.queued?.length || 0;
    if (state.scroll > 0) {
      right = (locked ? P.fg(theme.yellow, 'LOCK · ') : '') + P.fg(theme.accent, `↑ ${state.scroll} lines · PgDn/End to follow `);
    } else if (state.running) {
      const elapsed = formatDuration(Math.max(0, now - (state.runStartedAt || now)));
      right = P.fg(theme.accent, `${glyphs.brand} ${elapsed}`) + (queued ? P.fg(theme.accentHi, ` · ${queued} queued`) : '') + (locked ? P.fg(theme.yellow, ' · LOCK') : '') + ' ';
    } else if (state.context?.tokens) {
      const pct = Math.min(100, Math.round((state.context.tokens / state.context.limit) * 100));
      const c = pct >= 85 ? theme.red : pct >= 65 ? theme.yellow : theme.textFaint;
      const barW = 8;
      const filled = Math.max(0, Math.min(barW, Math.round((pct / 100) * barW)));
      const bar = width >= 80 ? P.fg(c, '▰'.repeat(filled) + '▱'.repeat(barW - filled)) + P.fg(theme.textFaint, ' ') : '';
      right = quota + lock + bar + P.fg(c, `ctx ${pct}% · ${formatTokens(state.context.tokens)}/${formatTokens(state.context.limit)} `);
    } else if (state.readyCount !== undefined && state.readyCount !== null) {
      right = quota + (queued ? P.fg(theme.accentHi, `${queued} queued · `) : '') + lock + txt(`${state.readyCount} provider${state.readyCount === 1 ? '' : 's'} ready `);
    } else if (queued) {
      right = quota + lock + P.fg(theme.accentHi, `${queued} queued `);
    } else if (quota || locked) {
      right = quota + lock;
    }
  }
  if (stringWidth(right) + 30 > width) right = '';

  // Hints are ordered by importance and appended only while they fit beside
  // the right-hand status, so context/elapsed info is never pushed off-screen.
  const joinHints = (hints, budget) => {
    let out = '  ' + hints[0];
    for (let i = 1; i < hints.length; i++) {
      const next = out + dot + hints[i];
      if (stringWidth(next) > budget) break;
      out = next;
    }
    return out;
  };
  const budget = width - stringWidth(right) - 2;
  let left;
  if (state.compacting) left = '  ' + key('Esc') + txt(' cancel compaction');
  else if (state.running) {
    const runHints = [
      key('Esc') + txt(' cancel'),
      key('Enter') + txt(' queue next'),
      key('Ctrl+O') + txt(' tools'),
      key('PgUp/PgDn') + txt(' scroll'),
    ];
    if (state.queued?.length) runHints.splice(2, 0, key('Alt+Q') + txt(' manage queue'));
    left = joinHints(runHints, budget);
  } else if (state.scroll > 0) {
    left = joinHints([key('Esc/End') + txt(' jump to latest'), key('↑↓/PgUp') + txt(' scroll')], budget);
  } else {
    const lockLabel = state.config?.fallback === false ? ' unlock' : ' lock';
    const canRetry = lastTurnFailed(state) && !state.input?.value;
    const idleHints = [
      key('Enter') + txt(canRetry ? ' retry' : ' send'),
      key('/') + txt(' commands'),
      key('Ctrl+G') + txt(' models'),
      key('Shift+Tab') + txt(' mode'),
      key('↑↓/PgUp') + txt(' scroll'),
      key('Alt+Y') + txt(' copy'),
      key('Alt+L') + txt(lockLabel),
      key('Ctrl+R') + txt(' history'),
      key('Ctrl+C') + txt(' quit'),
    ];
    if (state.mode === 'plan') idleHints.unshift(P.fg(theme.yellow, 'PLAN · read-only — /plan or Shift+Tab exits'));
    left = joinHints(idleHints, budget);
  }
  const gap = Math.max(1, width - stringWidth(left) - stringWidth(right));
  return fit(left + ' '.repeat(gap) + right, width);
}

// ===========================================================================
// Transcript items
// ===========================================================================

function renderUserItem(item, W, P, theme, glyphs, state, sink) {
  const out = [];
  let text = sanitizeTerminal(item.text);
  if (state.config?.ui?.redactOutput) text = redactSecrets(text);
  if (typeof text === 'string' && text.startsWith('/')) {
    // Hidden prompts (e.g. /init) look like user turns; keep them as typed.
  }
  const bar = P.fg(theme.user, glyphs.bar);
  // Clicking the header loads this prompt back into the composer for
  // edit-and-resend (branching history at this message on send).
  const editable = Boolean(state && !state.running && !state.compacting);
  out.push(`  ${bar} ${P.fg(theme.user, 'You', { bold: true })}${editable ? P.fg(theme.textFaint, ' · click to edit') : ''}`);
  if (sink && editable) sink.user = { from: 0, to: 1 };
  for (const line of wrapAnsi(P.fg(theme.text, text), Math.max(10, W - 4))) {
    out.push(line ? `  ${bar} ${line}` : `  ${bar}`);
  }
  out.push('');
  return out;
}

function renderAssistantItem(item, W, P, theme, glyphs, state, now, sink) {
  const out = [];
  const streaming = Boolean(item.streaming);
  const spin = streaming ? P.fg(pulseFg(theme, now, theme.accent, theme.accentHi, motionOn(state)), spinnerGlyph(glyphs, now)) : P.fg(theme.accent, glyphs.brand);
  const baseModel = sanitizeTerminal(item.model || '');
  const sep = baseModel.indexOf('/');
  const baseModelId = sep === -1 ? baseModel : baseModel.slice(sep + 1);
  // Show "requested → upstream" only when a router answered through a different model.
  const routed = item.routedModel && item.routedModel !== item.model && item.routedModel !== baseModelId ? sanitizeTerminal(item.routedModel) : '';
  let meta = baseModel + (routed ? ` → ${routed}` : '');
  if (item.keyLabel) meta += ` · ${sanitizeTerminal(item.keyLabel)}`;
  if (item.side) meta += `${meta ? ' · ' : ''}side question`;
  if (!streaming && item.durationMs) meta += `${meta ? ' · ' : ''}${formatDuration(item.durationMs)}`;
  if (!streaming && item.usage) {
    const toks = item.usage.completionTokens || item.usage.totalTokens || 0;
    if (toks) meta += `${meta ? ' · ' : ''}${formatTokens(toks)} tok`;
  }
  const metaMax = Math.max(8, W - 12);
  const metaText = meta ? truncate(meta, metaMax) : '';
  const copyable = !streaming && Boolean(item.text && String(item.text).trim());
  out.push(`  ${spin} ${P.fg(theme.text, 'Lemurix', { bold: true })}${metaText ? '  ' + P.fg(theme.textFaint, metaText) : ''}${copyable ? P.fg(theme.textFaint, ' · click to copy') : ''}`);
  if (sink && copyable) sink.copy = { from: 0, to: 1 };

  const reasoning = sanitizeTerminal(item.reasoning || '');
  const shownReasoning = state.config?.ui?.redactOutput ? redactSecrets(reasoning) : reasoning;
  if (reasoning) {
    // Per-item expansion: item.expanded (set by clicking THIS block) wins
    // over the global default, which Ctrl+T / /think flips for all blocks.
    const expanded = item.expanded ?? state.showReasoning;
    if (expanded) {
      const from = out.length;
      out.push(`  ${P.fg(theme.purple, glyphs.think)} ${P.fg(theme.purple, 'Reasoning', { bold: true })}${streaming ? '' : P.fg(theme.textFaint, ' · click to collapse')}`);
      let lines = wrapAnsi(P.fg(theme.textDim, shownReasoning.trim()), Math.max(10, W - 6));
      const cap = streaming ? 10 : 28;
      if (lines.length > cap) lines = lines.slice(-cap);
      for (const l of lines) out.push(`  ${P.fg(theme.border, glyphs.v)} ${l}`);
      if (sink && !streaming) sink.reasoning = { from, to: out.length };
    } else if (streaming && !item.text) {
      const tail = shownReasoning.trim().split('\n').slice(-2);
      for (const l of tail) out.push(`  ${P.fg(theme.textFaint, truncate(l.trim(), Math.max(10, W - 4)))}`);
    } else if (!streaming) {
      // Collapsed thinking indicator — clicking these two rows expands
      // only this block (see the span recorded for the TUI click routing).
      const from = out.length;
      const lineCount = shownReasoning.trim().split('\n').length;
      out.push(`  ${P.fg(theme.purple, glyphs.think)} ${P.fg(theme.textFaint, 'Thought process')} ${P.fg(theme.textFaint, `· ${lineCount} line${lineCount === 1 ? '' : 's'}`)}`);
      out.push(`  ${P.fg(theme.textFaint, '· Click to expand ·')}`);
      if (sink) sink.reasoning = { from, to: out.length };
    }
  }

  let bodyText = sanitizeTerminal(item.text || '');
  if (state.config?.ui?.redactOutput) bodyText = redactSecrets(bodyText);
  const showBody = bodyText.length > 0 || (streaming && !item.hasToolCalls) || (!streaming && !item.hasToolCalls && !item.error);
  if (showBody) {
    if (streaming) {
      const md = bodyText ? renderMarkdown(bodyText, { width: W, P, theme, glyphs }) : [];
      if (md.length) md[md.length - 1] += P.fg(pulseFg(theme, now, theme.accent, theme.accentHi, motionOn(state)), P.level > 0 ? glyphs.cursor : '▏');
      out.push(...md);
    } else if (bodyText.trim()) {
      out.push(...renderMarkdown(bodyText, { width: W, P, theme, glyphs }));
    } else {
      out.push(`  ${P.fg(theme.textFaint, '(empty response)', { italic: true })}`);
    }
  }
  if (streaming && !bodyText && !reasoning) {
    const elapsed = formatDuration(Math.max(0, now - (item.startedAt || now)));
    const label = `Thinking with ${truncate(item.model || 'the model', Math.max(10, W - 34))}…`;
    out.push(`  ${P.fg(pulseFg(theme, now, theme.accent, theme.accentHi, motionOn(state)), spinnerGlyph(glyphs, now))} ${shimmerText(label, P, now, motionOn(state), theme)} ${P.fg(theme.textFaint, '· ' + elapsed)}`);
  } else if (streaming && !bodyText && reasoning) {
    out.push(`  ${P.fg(pulseFg(theme, now, theme.accent, theme.accentHi, motionOn(state)), spinnerGlyph(glyphs, now))} ${shimmerText('Thinking…', P, now, motionOn(state), theme)} ${P.fg(theme.textFaint, '· ' + formatDuration(Math.max(0, now - (item.startedAt || now))))}`);
  }
  out.push('');
  return out;
}

// OSC 8 hyperlinks: file paths in tool output become clickable in terminals
// that support them (iTerm2, VS Code, WezTerm…). The escape sequences are
// zero-width for stringWidth/wrapAnsi/slicing and stripped on copy, so they
// are safe to embed inside painted lines. A candidate path is linked only
// when it is the tool's own target (meta) or exists under the cwd, which
// keeps URLs, versions, and prose mentions from turning into bogus links.
const _pathLinkCache = new Map();
const PATH_TOKEN_RE = /(?<![\w./-])(\/?(?:[\w.@+-]+\/)*[\w.@+-]+\.[A-Za-z][A-Za-z0-9]{0,9})(:\d+(?::\d+)?)?/g;

function osc8Href(absPath) {
  try { return pathToFileURL(absPath).href; } catch { return null; }
}

const OSC8_CLOSE = '\x1b]8;;\x1b\\';

// `paint` maps a plain segment to its styled form. The OSC 8 sequences go
// OUTSIDE the painted segment because the painter strips inner ANSI codes.
function linkifyPaths(text, { cwd, known } = {}, paint = (seg) => seg) {
  if (!text) return text;
  if (!text.includes('.')) return paint(text);
  let out = '';
  let last = 0;
  for (const m of text.matchAll(PATH_TOKEN_RE)) {
    const p = m[1];
    if (p.includes('://') || p.startsWith('//')) continue;
    const norm = p.replace(/^\.\//, '');
    let link = Boolean(known && (known.has(p) || known.has(norm)));
    if (!link && cwd) {
      const key = cwd + '\0' + norm;
      link = _pathLinkCache.get(key);
      if (link === undefined) {
        try { link = fs.statSync(path.resolve(cwd, norm)).isFile(); } catch { link = false; }
        if (_pathLinkCache.size > 1000) _pathLinkCache.clear();
        _pathLinkCache.set(key, link);
      }
    }
    if (!link) continue;
    const href = osc8Href(path.isAbsolute(p) ? p : path.resolve(cwd || '.', norm));
    if (!href) continue;
    if (m.index > last) out += paint(text.slice(last, m.index));
    out += `\x1b]8;;${href}\x1b\\` + paint(m[0]) + OSC8_CLOSE;
    last = m.index + m[0].length;
  }
  out += paint(text.slice(last));
  return out;
}

function renderToolItem(item, W, P, theme, glyphs, state, now, sink) {
  const out = [];
  const running = item.status === 'running';
  const denied = item.status === 'denied';
  const error = item.status === 'error';
  let icon;
  let statusText;
  let statusW;
  if (running) {
    icon = P.fg(pulseFg(theme, now, theme.accent, theme.accentHi, motionOn(state)), spinnerGlyph(glyphs, now));
    statusText = P.fg(theme.accent, 'running') + P.fg(theme.textFaint, ' ' + formatDuration(Math.max(0, now - (item.startedAt || now))));
  } else if (denied) {
    icon = P.fg(theme.yellow, glyphs.cross);
    statusText = P.fg(theme.yellow, 'not allowed') + P.fg(theme.textFaint, ' ' + formatDuration(item.durationMs || 0));
  } else if (error) {
    icon = P.fg(theme.red, glyphs.cross);
    statusText = P.fg(theme.red, 'failed') + P.fg(theme.textFaint, ' ' + formatDuration(item.durationMs || 0));
  } else {
    icon = P.fg(theme.green, glyphs.check);
    statusText = P.fg(theme.textFaint, formatDuration(item.durationMs || 0));
  }
  statusW = stringWidth(statusText);
  const name = sanitizeTerminal(item.name || 'tool');
  let summary = sanitizeTerminal(item.summary || '');
  const meta0 = item.meta || {};
  const knownPaths = new Set();
  if (meta0.rel) knownPaths.add(meta0.rel);
  if (meta0.path) knownPaths.add(meta0.path);
  const linkOpts = { cwd: state.cwd, known: knownPaths };
  if (!running) {
    if (!error && !denied) {
      if ((meta0.kind === 'write' || meta0.kind === 'edit') && meta0.additions !== undefined) {
        summary += meta0.unchanged ? ' · unchanged' : ` · +${meta0.additions || 0} −${meta0.deletions || 0}`;
      } else if (meta0.kind === 'read' && meta0.lines) summary += ` · ${meta0.lines} line${meta0.lines === 1 ? '' : 's'}`;
      else if (meta0.kind === 'grep' && meta0.matches !== undefined) summary += ` · ${meta0.matches} match${meta0.matches === 1 ? '' : 'es'}`;
      else if (meta0.kind === 'glob' && meta0.count !== undefined) summary += ` · ${meta0.count} file${meta0.count === 1 ? '' : 's'}`;
      else if (meta0.kind === 'list' && meta0.entries !== undefined) summary += ` · ${meta0.entries} entries`;
    }
    if (meta0.kind === 'command' && meta0.exitCode !== undefined && meta0.exitCode !== null) {
      summary += ` · exit ${meta0.exitCode}`;
    }
  }
  const prefix = `  ${icon} ${P.fg(error ? theme.red : denied ? theme.yellow : theme.tool, name, { bold: true })}`;
  const prefixW = 4 + name.length;
  // Per-item expansion: item.expanded (clicking THIS tool) wins over the
  // global Ctrl+O default. Error/denied tools always show their output.
  const toggleable = !running && !error && !denied;
  const verbose = item.expanded ?? state.verboseTools;
  const toolContent = running
    ? ''
    : (meta0.kind === 'command' && item.liveOutput && !error && !denied ? item.liveOutput : sanitizeTerminal(item.content || ''));
  const shownContent = state.config?.ui?.redactOutput ? redactSecrets(toolContent) : toolContent;
  const hasMore = toggleable && shownContent.trim().split('\n').length > 1;
  const hint = hasMore && !verbose ? P.fg(theme.textFaint, ' · click to expand') : '';
  const room = Math.max(8, W - prefixW - statusW - 3 - stringWidth(hint));
  const sumText = summary ? truncate(summary, room) : '';
  const left = prefix + (sumText ? `  ${linkifyPaths(sumText, linkOpts, (seg) => P.fg(running || error || denied ? theme.text : theme.textDim, seg))}` : '') + hint;
  const leftW = prefixW + (sumText ? 2 + stringWidth(sumText) : 0) + stringWidth(hint);
  const gap = Math.max(1, W - leftW - statusW - 1);
  out.push(left + ' '.repeat(gap) + statusText);

  const meta = item.meta || {};
  if (running && item.name === 'run_command' && item.liveOutput) {
    const lines = sanitizeTerminal(item.liveOutput).split('\n').map((l) => l.trimEnd()).filter(Boolean);
    const last = lines[lines.length - 1];
    if (last) out.push('      ' + P.fg(theme.textFaint, truncate(last, Math.max(10, W - 8))));
  }

  const expand = !running && (verbose || error || denied);
  if (expand) {
    const content = shownContent;
    let lines = content.split('\n').map((l) => l.replace(/\s+$/, ''));
    while (lines.length && lines[0] === '') lines.shift();
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (!lines.length) lines = [running ? '' : meta.kind === 'command' ? '(no output)' : '(no details)'];
    const cap = verbose ? 26 : 10;
    let omitted = 0;
    if (lines.length > cap) {
      omitted = lines.length - cap;
      lines = lines.slice(0, cap);
    }
    const color = error ? theme.red : denied ? theme.yellow : theme.textDim;
    for (const line of lines) {
      if (line === '') {
        out.push('');
        continue;
      }
      const wrapped = wrapAnsi(linkifyPaths(line, linkOpts, (seg) => P.fg(color, seg)), Math.max(10, W - 8));
      for (const row of wrapped) out.push('      ' + row);
    }
    if (omitted) out.push('      ' + P.fg(theme.textFaint, `… ${omitted} more line${omitted === 1 ? '' : 's'} ${toggleable ? '(click to collapse · Ctrl+O toggles all)' : '(Ctrl+O toggles full output)'}`));
  }
  if (sink && toggleable) sink.tool = { from: 0, to: out.length };
  out.push('');
  return out;
}

function renderTodosItem(item, W, P, theme, glyphs) {
  const out = [];
  const todos = item.todos || [];
  const done = todos.filter((t) => t.status === 'completed').length;
  out.push(`  ${P.fg(theme.accent, glyphs.brand)} ${P.fg(theme.text, 'Tasks', { bold: true })}${P.fg(theme.textFaint, ` · ${done}/${todos.length} done`)}`);
  for (const t of todos) {
    const mark = t.status === 'completed'
      ? P.fg(theme.green, glyphs.check)
      : t.status === 'in_progress' ? P.fg(theme.accent, '❯') : P.fg(theme.textFaint, '○');
    const text = truncate(sanitizeTerminal(t.text), Math.max(10, W - 10));
    out.push(`    ${mark} ${P.fg(t.status === 'completed' ? theme.textFaint : theme.text, text)}`);
  }
  out.push('');
  return out;
}

function renderNoticeItem(item, W, P, theme, glyphs) {
  const out = [];
  const text = sanitizeTerminal(item.text || '');
  if (item.level === 'error') {
    const width = Math.min(W, 88);
    const box = renderBox({ glyphs }, wrapAnsi(P.fg(theme.text, text), Math.max(20, width - 6)), {
      width,
      title: 'Error',
      border: theme.red,
      P,
    });
    out.push(...box);
    out.push('');
  } else if (item.level === 'warn') {
    for (const row of wrapAnsi(text, Math.max(10, W - 5))) out.push(`  ${P.fg(theme.yellow, '!')} ${P.fg(theme.yellow, row)}`);
    out.push('');
  } else if (item.summary) {
    for (const row of wrapAnsi(text, Math.max(10, W - 5))) out.push(`  ${P.fg(theme.green, glyphs.check)} ${P.fg(theme.text, row)}`);
  } else {
    for (const row of wrapAnsi(text, Math.max(10, W - 5))) out.push(`  ${P.fg(theme.textFaint, glyphs.dot)} ${P.fg(theme.textDim, row)}`);
  }
  return out;
}

export function renderTranscript(state, W, { P, theme, glyphs, now = Date.now() }) {
  const out = [];
  // Absolute transcript-row spans of every clickable toggle block
  // (reasoning blocks and tool outputs), so a mouse click can be routed
  // to exactly the block under the cursor (see tui routing).
  const itemRows = [];
  const toggleSpans = [];
  state._itemRows = itemRows;
  state._toggleSpans = toggleSpans;
  const items = state.items || [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const base = out.length;
    itemRows.push(base);
    const sink = {};
    if (item.type === 'user') out.push(...renderUserItem(item, W, P, theme, glyphs, state, sink));
    else if (item.type === 'assistant') out.push(...renderAssistantItem(item, W, P, theme, glyphs, state, now, sink));
    else if (item.type === 'tool') out.push(...renderToolItem(item, W, P, theme, glyphs, state, now, sink));
    else if (item.type === 'todos') out.push(...renderTodosItem(item, W, P, theme, glyphs));
    else if (item.type === 'notice') out.push(...renderNoticeItem(item, W, P, theme, glyphs));
    if (sink.reasoning) toggleSpans.push({ index: idx, kind: 'reasoning', start: base + sink.reasoning.from, end: base + sink.reasoning.to });
    if (sink.tool) toggleSpans.push({ index: idx, kind: 'tool', start: base + sink.tool.from, end: base + sink.tool.to });
    if (sink.user) toggleSpans.push({ index: idx, kind: 'user', start: base + sink.user.from, end: base + sink.user.to });
    if (sink.copy) toggleSpans.push({ index: idx, kind: 'copy', start: base + sink.copy.from, end: base + sink.copy.to });
  }
  if (state.compacting) {
    const elapsed = formatDuration(Math.max(0, now - (state.compacting.startedAt || now)));
    out.push(`  ${P.fg(pulseFg(theme, now, theme.accent, theme.accentHi, motionOn(state)), spinnerGlyph(glyphs, now))} ${shimmerText('Compacting conversation…', P, now, motionOn(state), theme)} ${P.fg(theme.textFaint, '· ' + elapsed)}`);
    out.push('');
  }
  return out;
}

// ===========================================================================
// Home
// ===========================================================================

function homeChips(state, width, P, theme, glyphs, now = Date.now()) {
  const chips = state.chips || [];
  if (!chips.length) return [P.fg(theme.textFaint, 'Checking providers…')];
  const tokens = chips.map((c) => {
    if (c.state === 'connected') {
      if (state.catalogLoading && motionOn(state)) {
        const dot = P.style(glyphs.bullet, { fg: pulseFg(theme, now, providerColor(c.id), theme.white), bg: theme.panelHi, bold: true });
        return P.style(' ', { bg: theme.panelHi }) + dot + P.style(` ${c.name} `, { fg: providerColor(c.id), bg: theme.panelHi, bold: true });
      }
      return P.style(` ${glyphs.bullet} ${c.name} `, { fg: providerColor(c.id), bg: theme.panelHi, bold: true });
    }
    if (c.state === 'offline') return P.fg(theme.textFaint, glyphs.circle) + ' ' + P.fg(theme.textFaint, c.name);
    return P.fg(theme.textFaint, glyphs.circle) + ' ' + P.fg(theme.textDim, c.name);
  });
  const sep = '  ';
  const lines = [];
  let cur = '';
  let curW = 0;
  for (const t of tokens) {
    const tw = stringWidth(t);
    if (cur && curW + 2 + tw > width) {
      lines.push(cur);
      cur = t;
      curW = tw;
    } else {
      cur = cur ? cur + sep + t : t;
      curW = curW ? curW + 2 + tw : tw;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export const EXAMPLE_PROMPTS = [
  'explain this repo and list the key files',
  'fix the failing tests',
  'add tests for the most recent change',
];

export function renderHome(state, W, H, { P, theme, glyphs, now = Date.now() }) {
  const g = glyphs;
  const compact = H < 21 || W < 64;
  const blocks = [];
  // Entrance sheen: the amber spectrum sweeps across the wordmark once
  // (~1.1s), then settles into the static diagonal gradient.
  if (state._homeSince == null) state._homeSince = now;
  const homeAge = now - state._homeSince;
  const sweep = motionOn(state) && homeAge >= 0 && homeAge < 1100 ? -0.55 * (1 - homeAge / 1100) : 0;

  // Brand block
  if (!compact) {
    const logo = renderLogo(P, { ascii: state.ascii, offset: sweep });
    const logoW = Math.max(...logo.map((l) => stringWidth(l)));
    const pad = Math.max(0, Math.floor((W - logoW) / 2));
    blocks.push({ lines: logo.map((l) => ' '.repeat(pad) + l), priority: 10 });
  } else {
    const brand = P.style(` ${g.brand} LEMURIX `, { fg: DARK, bg: theme.accent, bold: true });
    blocks.push({ lines: [brand], priority: 10, center: true });
  }

  // Tagline + catalog contract
  blocks.push({ lines: [P.level > 0 ? gradientText('Every free model. One coding agent.', P, { span: 36, offset: Math.round(sweep * 36) }) : 'Every free model. One coding agent.'], priority: 8, center: true });
  if (W >= 60) {
    const contract = P.style(' TOOLS ONLY ', { fg: theme.teal, bg: theme.panelAlt, bold: true }) + ' ' + P.fg(theme.textFaint, '·') + ' ' + P.style(' FREE FIRST ', { fg: theme.accentHi, bg: theme.panelAlt, bold: true });
    blocks.push({ lines: [contract], priority: 6, center: true });
  }

  // Provider chips (can be dropped on very short terminals; the readiness
  // message below is kept because it tells the user what to do next).
  const chipLines = state.chips && state.chips.length ? homeChips(state, W - 4, P, theme, g, now) : [];
  if (chipLines.length) blocks.push({ lines: ['', ...chipLines], priority: 7, center: true });
  const ready = homeReadyLine(state, W, P, theme);
  if (ready.length) blocks.push({ lines: ready, priority: 9, center: true });

  // Quick start box
  if (state.chips && state.chips.length) {
    const boxW = Math.min(W, 72);
    const k = (s) => P.fg(theme.accent, s.padEnd(12));
    const d = (s) => P.fg(theme.textDim, s);
    const boxLines = [
      k('/login') + d('Connect a free provider (Kilo works without a key)'),
      k('/model') + d('Pick a tool-capable model or stay on auto'),
      k('/limits') + d('Check your live OpenRouter free quota'),
      k('Alt+L') + d('Lock the current model / unlock failover'),
      k('Shift+Tab') + d('Cycle Plan → Ask → Auto'),
      k('/help') + d('Every command and shortcut'),
    ];
    const box = renderBox({ glyphs: g }, boxLines, { width: boxW, title: 'Quick start', border: theme.border, P });
    blocks.push({ lines: ['', ...box], priority: 5, center: true });
  }

  // Recent sessions
  if (state.sessions && state.sessions.length) {
    const lines = ['', P.fg(theme.textFaint, 'Recent in this folder')];
    for (const s of state.sessions.slice(0, 3)) {
      const title = sanitizeTerminal(s.title || 'Untitled');
      lines.push(`${P.fg(theme.accent3, g.arrow)} ${P.fg(theme.text, truncate(title, Math.min(44, W - 22)))} ${P.fg(theme.textFaint, '· ' + relativeTime(s.updatedAt) + ' · ' + s.messageCount + ' msg')}`);
    }
    lines.push(P.fg(theme.textFaint, '/resume to open a saved session'));
    blocks.push({ lines, priority: 4, center: true, leftAlignAfterFirst: true });
  }

  // Example starters (first-run only; returning users see recent sessions above)
  if (!state.sessions?.length) {
    blocks.push({
      lines: [
        '',
        P.fg(theme.textFaint, 'Try one of these — Alt+1…3 inserts it into the composer'),
        ...EXAMPLE_PROMPTS.map((ex, i) => `${P.fg(theme.accentHi, String(i + 1), { bold: true })}  ${P.fg(theme.textDim, ex)}`),
      ],
      priority: 3,
      center: true,
    });
  }

  // Tip
  blocks.push({
    lines: ['', P.fg(theme.textFaint, 'Tip: describe the outcome you want — Lemurix reads, edits, runs tests and verifies.')],
    priority: 2,
    center: true,
  });

  // Fit to height: drop lowest-priority blocks first.
  let chosen = blocks.slice();
  const count = (bs) => bs.reduce((n, b) => n + b.lines.length, 0);
  while (count(chosen) > H) {
    let idx = -1;
    let lowest = Infinity;
    chosen.forEach((b, i) => {
      if (b.priority < lowest) {
        lowest = b.priority;
        idx = i;
      }
    });
    if (idx === -1) break;
    chosen.splice(idx, 1);
  }
  const out = [];
  for (const b of chosen) {
    for (let i = 0; i < b.lines.length; i++) {
      const line = b.lines[i];
      const shouldCenter = b.center && !(b.leftAlignAfterFirst && i > 1 && b.lines.length > 3 && b.lines[i] !== '');
      if (shouldCenter) {
        const w = stringWidth(line);
        out.push(w ? ' '.repeat(Math.max(0, Math.floor((W - w) / 2))) + line : '');
      } else if (b.leftAlignAfterFirst && line) {
        const w = stringWidth(line);
        const indent = Math.max(2, Math.floor((W - Math.min(W - 4, 62)) / 2));
        out.push(' '.repeat(w ? indent : 0) + line);
      } else out.push(line);
    }
  }
  if (count(chosen) < H) {
    const topPad = Math.min(Math.max(0, Math.floor((H - out.length) / 3)), 3);
    return [...Array(topPad).fill(''), ...out];
  }
  return out.slice(0, H);
}

function homeReadyLine(state, W, P, theme) {
  const ready = (state.chips || []).filter((c) => c.state === 'connected').length;
  if (state.catalogLoading && !state.chips.length) return [P.fg(theme.textFaint, 'Checking providers…')];
  if (!ready && state.catalogLoading && (state.chips || []).some((c) => c.state === 'offline')) {
    return ['', P.fg(theme.textFaint, 'Checking local providers…')];
  }
  if (!ready) {
    return [
      '',
      W < 72
        ? P.fg(theme.accent, 'No provider yet — type ') + P.fg(theme.accentHi, '/login', { bold: true }) + P.fg(theme.accent, ' to connect a free AI.')
        : P.fg(theme.accent, 'No provider connected yet — type ') + P.fg(theme.accentHi, '/login', { bold: true }) + P.fg(theme.accent, ' to connect your first free AI.'),
    ];
  }
  if (W < 76) return ['', P.fg(theme.textDim, `${ready} provider${ready === 1 ? '' : 's'} ready`) + P.fg(theme.textFaint, ' · failover on')];
  return ['', P.fg(theme.textDim, `${ready} provider${ready === 1 ? '' : 's'} ready`) + P.fg(theme.textFaint, ' · auto mode routes them with automatic failover')];
}

// ===========================================================================
// Composer + slash menu
// ===========================================================================

function topBorder(width, title, rightText, P, theme, glyphs, { borderColor = theme.accent, titleColor = theme.accentHi, rightColor = theme.textFaint, now = null } = {}) {
  const b = (s) => P.fg(borderColor, s);
  let titlePlain = String(title ?? '');
  let right = rightText || '';
  let rightW = right ? stringWidth(right) : 0;
  if (rightW && width - 8 - stringWidth(titlePlain) - rightW < 0) {
    right = '';
    rightW = 0;
  }
  // tl + h + ' ' + title + ' ' + fill + [' ' + right + ' ' + h | h] + tr = width
  const titleMax = width - 6 - (rightW ? rightW + 2 : 0);
  if (stringWidth(titlePlain) > titleMax) titlePlain = truncateAnsi(titlePlain, Math.max(0, titleMax));
  const fill = Math.max(0, rightW ? width - 8 - stringWidth(titlePlain) - rightW : width - 6 - stringWidth(titlePlain));
  // Energy flow: while the agent works, a bright pulse of light travels
  // along the composer's top edge — the border itself shows activity.
  let fillStr = b(glyphs.h.repeat(fill));
  if (now != null && fill > 6) {
    const win = 6;
    const pos = Math.floor(now / 45) % (fill + win * 2) - win;
    let seg = '';
    for (let k = 0; k < fill; k++) {
      const d = k - pos;
      if (d >= 0 && d < win) seg += P.style(glyphs.h, { fg: theme.accentHi, bold: true });
      else if (d >= -3 && d < win + 3) seg += P.fg(theme.accent, glyphs.h);
      else seg += b(glyphs.h);
    }
    fillStr = seg;
  }
  return (
    b(glyphs.tl) +
    b(glyphs.h) +
    ' ' +
    P.fg(titleColor, titlePlain, { bold: true }) +
    ' ' +
    fillStr +
    (rightW ? ' ' + right + ' ' + b(glyphs.h) : b(glyphs.h)) +
    b(glyphs.tr)
  );
}

function boxModal({ width, title, rightText = '', lines, P, theme, glyphs, borderColor = theme.accent, titleColor = theme.accentHi, rightColor = theme.textFaint }) {
  const innerW = Math.max(8, width - 4);
  const out = [];
  out.push(topBorder(width, title, rightText, P, theme, glyphs, { borderColor, titleColor, rightColor }));
  for (const line of lines) {
    out.push(P.fg(borderColor, glyphs.v) + ' ' + padAnsi(truncateAnsi(line ?? '', innerW), innerW) + ' ' + P.fg(borderColor, glyphs.v));
  }
  out.push(P.fg(borderColor, glyphs.bl + glyphs.h.repeat(Math.max(0, width - 2)) + glyphs.br));
  return out;
}

function renderSlashMenu(state, matches, W, P, theme, glyphs) {
  const menuW = Math.min(W, 88);
  const innerW = menuW - 4;
  const visibleCount = Math.min(7, matches.length);
  const sel = Math.max(0, Math.min(matches.length - 1, state.slashIndex || 0));
  const start = Math.max(0, Math.min(matches.length - visibleCount, sel - visibleCount + 1));
  const shown = matches.slice(start, start + visibleCount);
  const cmdW = Math.min(24, Math.max(...matches.map((c) => c.name.length + (c.args ? c.args.length + 1 : 0))) + 1);
  const lines = shown.map((c, i) => {
    const idx = start + i;
    const selected = idx === sel;
    const ptr = selected ? P.fg(theme.accent, glyphs.pointer) + ' ' : '  ';
    const usage = `/${c.name}${c.args ? ' ' + c.args : ''}`;
    const cmd = P.fg(selected ? theme.accentHi : theme.text, usage.padEnd(cmdW), { bold: selected });
    const descRoom = innerW - 2 - cmdW - 1;
    if (selected) {
      const cmdHi = P.style(usage.padEnd(cmdW), { fg: theme.accentHi, bg: theme.panelHi, bold: true });
      const descHi = P.style(truncate(c.desc, Math.max(4, descRoom)).padEnd(Math.max(4, descRoom)), { fg: theme.text, bg: theme.panelHi });
      return ptr + cmdHi + P.style(' ', { bg: theme.panelHi }) + descHi;
    }
    const desc = P.fg(theme.textFaint, truncate(c.desc, Math.max(4, descRoom)));
    return ptr + cmd + ' ' + desc;
  });
  const right = P.fg(theme.textFaint, `${sel + 1}/${matches.length}`);
  return boxModal({ width: menuW, title: 'Commands', rightText: right, lines, P, theme, glyphs, borderColor: theme.border, titleColor: theme.accentHi });
}

/** Active @file completion menu for the composer, or null. Shared by the
 *  renderer and the TUI key handler so both agree on matches/selection. */
export function computeMentionMenu(state) {
  if (!state || state.overlay || state.historySearch || state.compacting) return null;
  const mention = activeMention(state.input?.value || '', state.input?.cursor ?? 0);
  if (!mention || !Array.isArray(state.fileIndex)) return null;
  const matches = filterMentionFiles(state.fileIndex, mention.query);
  if (!matches.length) return null;
  const sel = Math.max(0, Math.min(matches.length - 1, state.mentionIndex || 0));
  return { mention, matches, sel };
}

function renderMentionMenu(state, menu, W, P, theme, glyphs) {
  const menuW = Math.min(W, 88);
  const innerW = menuW - 4;
  const visibleCount = Math.min(7, menu.matches.length);
  const sel = menu.sel;
  const start = Math.max(0, Math.min(menu.matches.length - visibleCount, sel - visibleCount + 1));
  const shown = menu.matches.slice(start, start + visibleCount);
  const lines = shown.map((file, i) => {
    const idx = start + i;
    const selected = idx === sel;
    const ptr = selected ? P.fg(theme.accent, glyphs.pointer) + ' ' : '  ';
    const slash = file.lastIndexOf('/');
    const dirPart = slash >= 0 ? file.slice(0, slash + 1) : '';
    const basePart = slash >= 0 ? file.slice(slash + 1) : file;
    const room = Math.max(6, innerW - 2);
    const display = file.length > room ? truncate(file, room) : file;
    if (selected) {
      return ptr + P.style(display.padEnd(room), { fg: theme.accentHi, bg: theme.panelHi, bold: true });
    }
    const styled = dirPart && display === file
      ? P.fg(theme.textFaint, dirPart) + P.fg(theme.text, basePart)
      : P.fg(theme.text, display);
    return ptr + styled;
  });
  const right = P.fg(theme.textFaint, `${sel + 1}/${menu.matches.length}`);
  return boxModal({ width: menuW, title: 'Files', rightText: right, lines, P, theme, glyphs, borderColor: theme.border, titleColor: theme.accentHi });
}

/**
 * Build the composer block (optional slash menu + input box).
 * Returns { lines: [...], height, layout, window }.
 */
export function computeComposer(state, contentW, P, theme, glyphs, now = Date.now()) {
  const disabled = Boolean(state.overlay) || Boolean(state.compacting);
  const matches = !disabled && !state.running ? slashMenuMatches(state.input.value, state.customCommands) : null;
  const menuLines = matches ? renderSlashMenu(state, matches, contentW, P, theme, glyphs) : [];
  const mentionMenu = computeMentionMenu(state);
  const mentionLines = mentionMenu ? renderMentionMenu(state, mentionMenu, contentW, P, theme, glyphs) : [];
  const layout = layoutInput(state.input.value, contentW - 6, state.input.cursor);
  const maxRows = 6;
  const win = windowRows(layout.rows, layout.cursorRow, maxRows);
  const modeColor = MODE_COLORS[state.mode]?.bg || theme.accent;
  const info = MODE_INFO[state.mode] || MODE_INFO.ask;
  const borderColor = disabled ? theme.border : modeColor;
  const b = (s) => P.fg(borderColor, s);
  const label = contentW >= 84 ? `${info.label} · TOOLS ONLY` : info.label;
  const queued = state.queued || [];
  const queueRight = queued.length ? P.fg(theme.accentHi, `${queued.length} queued: "${truncate(sanitizeTerminal(queued[0]), 30)}"`) : '';
  const pendingImgs = state.pendingImages?.length || 0;
  const imgRight = pendingImgs ? P.fg(theme.green, `${pendingImgs} pasted image${pendingImgs === 1 ? '' : 's'}`) : '';
  const topRight = [queueRight, imgRight].filter(Boolean).join('  ');
  const top = topBorder(contentW, label, topRight, P, theme, glyphs, { borderColor, titleColor: borderColor, now: (state.running || state.compacting) && motionOn(state) ? now : null });
  const textW = Math.max(6, contentW - 6);
  const innerW = Math.max(8, contentW - 4);
  const rows = [];
  // Rotate prompt suggestions every few seconds while the composer is empty.
  const promptIdeas = ['Ask Lemurix to build, fix, or explain…', ...EXAMPLE_PROMPTS];
  const idea = promptIdeas[Math.abs(Math.floor((now || Date.now()) / 7000)) % promptIdeas.length];
  let placeholder = `${idea}   / commands · Alt+L lock · Shift+Tab mode`;
  if (state.overlay?.type === 'approval') placeholder = 'Waiting for your approval above…';
  else if (state.overlay) placeholder = '';
  else if (state.historySearch) placeholder = 'Search prompt history… Esc cancels';
  else if (state.running) placeholder = queued.length ? 'Next message queued · Esc cancels run' : 'Agent is working — Enter queues your next message, Esc cancels';
  else if (state.compacting) placeholder = 'Compacting…';
  const empty = state.input.value.length === 0;
  const cursor = P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏');

  win.rows.forEach((row, ri) => {
    const rowIndex = win.start + ri;
    const isFirst = rowIndex === 0;
    const prefix = isFirst ? P.fg(disabled ? theme.textFaint : modeColor, glyphs.prompt) + ' ' : '  ';
    let styled = '';
    if (empty) {
      if (isFirst) styled = disabled ? P.fg(theme.textFaint, glyphs.prompt) + ' ' + P.fg(theme.textFaint, truncate(placeholder, Math.max(0, textW - 2))) : prefix + cursor + ' ' + P.fg(theme.textFaint, truncate(placeholder, Math.max(0, textW - 2)));
      else styled = '';
    } else if (!disabled && rowIndex === layout.cursorRow) {
      const off = Math.max(0, Math.min(row.text.length, state.input.cursor - row.start));
      const before = row.text.slice(0, off);
      const cp = row.text.codePointAt(off);
      const at = cp !== undefined ? String.fromCodePoint(cp) : '';
      const after = row.text.slice(off + at.length);
      const cur = at ? (P.level > 0 ? P.style(at, { inverse: true, fg: theme.text }) : P.fg(theme.accent, at) + P.fg(theme.accent, '▏')) : cursor;
      styled = prefix + P.fg(theme.text, before) + cur + P.fg(theme.text, after);
    } else {
      styled = prefix + P.fg(disabled ? theme.textDim : theme.text, row.text);
    }
    const visible = stringWidth(styled);
    const pad = Math.max(0, innerW - visible);
    rows.push(`${b(glyphs.v)} ${styled}${' '.repeat(pad)} ${b(glyphs.v)}`);
  });
  const bottom = b(glyphs.bl + glyphs.h.repeat(Math.max(0, contentW - 2)) + glyphs.br);
  const boxLines = [top, ...rows, bottom];
  const lines = [...menuLines, ...mentionLines, ...boxLines].map((l) => (stringWidth(l) > contentW ? truncateAnsi(l, contentW) : l));
  return { lines, height: lines.length, layout, window: win, boxLines, menuLines, matches };
}

/**
 * Reverse prompt history search (Ctrl+R in the composer). Rendered directly
 * above the composer so the user keeps visual context of the conversation.
 */
/** Visible-cell matches of a transcript find query over rendered lines. */
function computeFindMatches(lines, query) {
  const q = String(query || '').toLowerCase();
  if (!q) return [];
  const out = [];
  for (let row = 0; row < lines.length && out.length < 500; row++) {
    const plain = stripAnsi(lines[row] || '');
    const lower = plain.toLowerCase();
    let from = 0;
    while (out.length < 500) {
      const idx = lower.indexOf(q, from);
      if (idx < 0) break;
      out.push({ row, col: stringWidth(plain.slice(0, idx)), len: stringWidth(plain.slice(idx, idx + q.length)) });
      from = idx + Math.max(1, q.length);
    }
  }
  return out;
}

export function renderFindBar(state, width, P, theme, glyphs) {
  const ts = state.transcriptSearch;
  if (!ts) return [];
  const total = state._find?.matches?.length || 0;
  const idx = Math.max(0, Math.min(Math.max(0, total - 1), ts.index || 0));
  const q = sanitizeTerminal(ts.query || '');
  const left = P.fg(theme.accent, 'Find:', { bold: true }) + ' ' + P.fg(theme.text, q) + (P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏'));
  const count = q ? (total ? `${idx + 1}/${total}` : 'no matches') : '';
  const right = count ? P.fg(theme.textDim, count) : '';
  const gap = Math.max(1, width - stringWidth(left) - stringWidth(right));
  const line1 = '  ' + left + ' '.repeat(gap) + right;
  const line2 = '  ' + P.fg(theme.textFaint, 'Enter / Ctrl+N next · Ctrl+P prev · ↑↓ scroll · Esc close');
  return [line1, line2];
}

export function renderHistorySearch(state, width, P, theme, glyphs, maxHeight = 12) {
  const hs = state.historySearch;
  if (!hs) return [];
  const modalW = Math.max(48, Math.min(width - 4, 88));
  const innerW = modalW - 4;
  const matches = hs.matches || [];
  const maxList = Math.max(1, Math.min(6, maxHeight - 3));
  const sel = Math.max(0, Math.min(Math.max(0, matches.length - 1), hs.index || 0));
  const start = Math.max(0, Math.min(Math.max(0, matches.length - maxList), sel - maxList + 1));
  const shown = matches.slice(start, start + maxList);
  const lines = [];
  if (!shown.length) {
    lines.push(P.fg(theme.textFaint, truncate(`No prompts match "${sanitizeTerminal(hs.query || '')}"`, innerW)));
  }
  shown.forEach((text, i) => {
    const selected = start + i === sel;
    const one = truncate(sanitizeTerminal(String(text).replace(/\s+/g, ' ')), Math.max(10, innerW - 2));
    lines.push((selected ? P.fg(theme.accent, glyphs.pointer) + ' ' : '  ') + P.fg(selected ? theme.text : theme.textDim, one));
  });
  const right = P.fg(theme.accent, 'search: ' + sanitizeTerminal(hs.query || '')) + (P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏'));
  return boxModal({
    width: modalW,
    title: 'Prompt history',
    rightText: right,
    lines: [...lines, P.fg(theme.textFaint, '↑↓ / Ctrl+R cycle · Enter use · Esc cancel')],
    P,
    theme,
    glyphs,
    borderColor: theme.accent,
  });
}

// ===========================================================================
// Overlays
// ===========================================================================

export const PICKER_GROUP_HEADERS = {
  favorites: '★ Favorites',
  free_top: 'Top picks · one per provider',
  free_more: 'More free models',
  free_ready: 'Free · ready to use',
  free_locked: 'Free · connect a provider to use',
  other_connected: 'Connected · may need credits / plan',
  other_locked: 'Not connected · other models',
};

export const PICKER_TABS = [
  { id: 'ready', label: 'Ready' },
  { id: 'free', label: 'Free' },
  { id: 'favorites', label: '★' },
  { id: 'all', label: 'All' },
];

export function pickerEntryStatus(entry) {
  if (entry.kind === 'auto') return 'ready';
  if (entry.health?.status === 'limited') return 'busy';
  if (entry.health?.status === 'failed' || entry.health?.status === 'degraded') return 'busy';
  return entry.configured ? 'ready' : 'login';
}

/** Human-friendly model name for the picker (raw IDs live in the detail pane). */
export function pickerDisplayName(entry) {
  if (entry.kind === 'auto') return 'Auto · best free model';
  const raw = sanitizeTerminal(entry.model?.name || '');
  const cleaned = raw.replace(/\s*\(free\)\s*$/i, '').replace(/\s*·\s*free\s*$/i, '').trim();
  if (cleaned) return cleaned;
  const id = String(entry.model?.id || entry.spec || '').replace(/^models\//, '').replace(/:free$/, '');
  const base = id.split('/').pop().replace(/[-_]/g, ' ');
  return base.replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(\d+)b\b/gi, (m) => m.toUpperCase());
}

export function pickerProviderTag(provider) {
  if (!provider) return '';
  const id = provider.id || '';
  if (id === 'openrouter') return 'OR';
  return provider.shortName || provider.name || id;
}

function fuzzySubsequence(hay, needle) {
  let i = 0;
  for (const ch of hay) {
    if (ch === needle[i]) i++;
    if (i === needle.length) return true;
  }
  return false;
}

function pickerSearchScore(entry, tokens) {
  if (entry.kind === 'auto') {
    const hay = 'auto best available free tool model automatic failover ready';
    return tokens.every((t) => hay.includes(t)) ? 10 : -1;
  }
  const name = pickerDisplayName(entry).toLowerCase();
  const spec = String(entry.spec || '').toLowerCase();
  const modelId = String(entry.model?.id || '').toLowerCase();
  const prov = `${entry.provider?.name || ''} ${entry.provider?.id || ''}`.toLowerCase();
  const tags = (entry.model?.tags || []).join(' ').toLowerCase();
  const status = pickerEntryStatus(entry);
  const statusWords = status === 'busy' ? 'busy rate-limited failed limited' : status === 'login' ? 'login needs key connect unconfigured' : 'ready connected working';
  const hay = `${name} ${spec} ${modelId} ${prov} ${tags} ${statusWords} ${entry.free ? 'free' : ''} ${entry.favorite ? 'favorite pinned' : ''} tools tool calling`.toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (!hay.includes(t) && !fuzzySubsequence(name, t)) return -1;
    if (name === t || spec === t) score += 100;
    else if (name.startsWith(t)) score += 60;
    else if (name.split(/[^a-z0-9]+/).some((w) => w.startsWith(t))) score += 45;
    else if (name.includes(t)) score += 30;
    else if (prov.includes(t)) score += 15;
    else if (spec.includes(t)) score += 10;
    else score += 4;
  }
  // Useful ties go to what can actually be used right now.
  if (status === 'ready') score += 8;
  if (entry.favorite) score += 5;
  if (entry.model?.recommended) score += 4;
  if (entry.free) score += 2;
  return score;
}

export function pickerFilteredEntries(overlay) {
  let entries = overlay.entries || [];
  const tab = overlay.tab || (overlay.favoritesOnly ? 'favorites' : overlay.freeOnly ? 'free' : 'all');
  // Compat: legacy overlays may toggle freeOnly/favoritesOnly without updating tab.
  const freeOnly = overlay.freeOnly === true || tab === 'free';
  const favoritesOnly = overlay.favoritesOnly === true || tab === 'favorites';
  if (favoritesOnly && freeOnly) entries = entries.filter((e) => e.kind !== 'auto' && e.favorite && e.free);
  else if (favoritesOnly) entries = entries.filter((e) => e.kind !== 'auto' && e.favorite);
  else if (freeOnly) entries = entries.filter((e) => e.kind === 'auto' || e.free);
  else if (tab === 'ready') entries = entries.filter((e) => e.kind === 'auto' || pickerEntryStatus(e) === 'ready');
  const q = String(overlay.query || '').trim().toLowerCase();
  if (!q) return entries;
  const tokens = q.split(/\s+/).filter(Boolean);
  return entries
    .map((entry, order) => ({ entry, order, score: pickerSearchScore(entry, tokens) }))
    .filter((r) => r.score >= 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map((r) => r.entry);
}

export function buildPickerRows(overlay) {
  const filtered = pickerFilteredEntries(overlay);
  const rows = [];
  const tab = overlay.tab || (overlay.favoritesOnly ? 'favorites' : overlay.freeOnly ? 'free' : 'all');
  const showGroups = tab === 'all' || tab === 'free' || Boolean(overlay.query);
  let lastGroup = null;
  filtered.forEach((entry, idx) => {
    if (entry.kind === 'auto') {
      rows.push({ kind: 'entry', entry, entryIndex: idx });
      lastGroup = null;
      return;
    }
    const group = entry.group || (entry.free ? (entry.configured ? 'free_ready' : 'free_locked') : entry.configured ? 'other_connected' : 'other_locked');
    if (showGroups && group !== lastGroup) {
      rows.push({ kind: 'header', text: PICKER_GROUP_HEADERS[group] || (entry.configured ? 'Connected' : 'Not connected · Enter to set up') });
      lastGroup = group;
    }
    rows.push({ kind: 'entry', entry, entryIndex: idx });
  });
  const selectedRow = rows.findIndex((r) => r.kind === 'entry' && r.entryIndex === Math.max(0, Math.min(filtered.length - 1, overlay.index || 0)));
  return { rows, filtered, selectedRow, tab };
}

function pickerBadge(provider, model) {
  if (model?.free === true || provider.tier === 'local') {
    return { text: provider.tier === 'local' ? 'LOCAL·TOOLS' : 'FREE·TOOLS', color: provider.tier === 'local' ? THEME.blue : THEME.green };
  }
  const base = modelBadge(provider, model);
  return { text: base.text === 'FREE TIER' ? 'FREE·TOOLS' : 'TOOLS', color: base.color };
}

function pickerStatusPill(entry, theme, P) {
  const st = pickerEntryStatus(entry);
  if (entry.kind === 'auto') return P.style(' AUTO ', { fg: DARK, bg: theme.accent, bold: true });
  if (st === 'ready') return P.style(' READY ', { fg: DARK, bg: theme.green, bold: true });
  if (st === 'busy') return P.style(' BUSY ', { fg: DARK, bg: theme.yellow, bold: true });
  return P.style(' LOGIN ', { fg: theme.textDim, bg: theme.panelAlt, bold: true });
}

function renderModelOverlay(state, overlay, { width, height, P, theme, glyphs, now }) {
  const modalW = Math.max(56, Math.min(width - 2, 100));
  const innerW = modalW - 4;
  const { rows, filtered, selectedRow, tab } = buildPickerRows(overlay);
  const selEntry = filtered[Math.max(0, Math.min(filtered.length - 1, overlay.index || 0))] || null;

  // Tabs + counts
  const counts = {
    ready: (overlay.entries || []).filter((e) => e.kind === 'auto' || pickerEntryStatus(e) === 'ready').length,
    free: (overlay.entries || []).filter((e) => e.kind === 'auto' || e.free).length,
    favorites: (overlay.entries || []).filter((e) => e.kind !== 'auto' && e.favorite).length,
    all: (overlay.entries || []).length,
  };
  const tabLine = PICKER_TABS.map((t) => {
    const active = tab === t.id;
    const label = ` ${t.label} ${counts[t.id] ?? 0} `;
    return active
      ? P.style(label, { fg: DARK, bg: theme.accent, bold: true })
      : P.style(label, { fg: theme.textDim, bg: theme.panelAlt });
  }).join(' ');

  // Search line
  const q = String(overlay.query || '');
  const searchLabel = P.fg(theme.textFaint, '  ' + glyphs.pointer + ' ');
  const searchText = q
    ? P.fg(theme.text, sanitizeTerminal(q)) + (P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏'))
    : P.fg(theme.textFaint, 'Search a model, provider, or "ready"…') + (P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏'));
  const searchLine = searchLabel + searchText;

  const statusLines = [];
  if (overlay.refreshing) statusLines.push(`${P.fg(theme.accent, spinnerGlyph(glyphs, now))} ${P.fg(theme.textFaint, 'Refreshing live catalogs…')}`);
  if (overlay.error) statusLines.push(P.fg(theme.yellow, '! ' + truncate(sanitizeTerminal(overlay.error), innerW - 2)));

  // Detail pane for selected model
  const detail = [];
  if (selEntry) {
    const isAuto = selEntry.kind === 'auto';
    const name = pickerDisplayName(selEntry);
    const spec = isAuto ? 'auto' : selEntry.spec;
    const st = pickerEntryStatus(selEntry);
    const pColor = isAuto ? theme.accent : providerColor(selEntry.provider?.id);
    const pill = pickerStatusPill(selEntry, theme, P);
    const ctx = isAuto ? 'best available' : selEntry.model?.context ? formatTokens(selEntry.model.context) + ' ctx' : 'ctx unknown';
    const provName = isAuto ? 'Lemurix router' : (selEntry.provider?.name || selEntry.provider?.id || '');
    const notes = [];
    if (!isAuto && (state.modelSpec === selEntry.spec || state.activeSpec === selEntry.spec)) notes.push('current');
    if (!isAuto && !selEntry.configured) notes.push('needs key — Enter to connect');
    if (!isAuto && st === 'busy') notes.push(selEntry.health?.status === 'limited' ? 'rate-limited recently' : 'failed recently');
    if (!isAuto && selEntry.provider?.id === 'openrouter' && selEntry.model?.id === 'openrouter/free') notes.push('fallback router');
    else if (!isAuto && selEntry.model?.recommended && selEntry.configured) notes.push('recommended');
    if (!isAuto && selEntry.favorite) notes.push('★ favorite');
    detail.push(P.fg(pColor, name, { bold: true }) + '  ' + pill + '  ' + P.fg(theme.textFaint, ctx) + (selEntry.free ? '  ' + P.fg(theme.green, 'FREE') : ''));
    detail.push(P.fg(theme.textDim, truncate(`${provName}  ·  ${spec}`, innerW)));
    if (notes.length) detail.push(P.fg(st === 'busy' ? theme.yellow : st === 'login' ? theme.textDim : theme.teal, truncate(notes.join(' · '), innerW)));
  }
  const detailH = detail.length ? detail.length + 1 : 0; // + separator

  // Layout: tabs + search + sep + list + sep + detail + hint + status
  const overhead = 2 /*tabs+search*/ + 1 /*sep*/ + 1 /*sep before detail*/ + detailH + 1 /*hint*/ + statusLines.length;
  const maxList = Math.max(3, height - 4 - overhead);
  let shown = rows;
  let start = 0;
  if (rows.length > maxList) {
    start = Math.max(0, Math.min(rows.length - maxList, (selectedRow < 0 ? 0 : selectedRow) - maxList + 1));
    shown = rows.slice(start, start + maxList);
  }

  const listLines = [];
  if (!shown.length) {
    let empty = 'No models available yet. Connect a provider with /login or start Ollama.';
    const bothFilters = Boolean(overlay.freeOnly && overlay.favoritesOnly);
    if (overlay.query) empty = `No models match "${sanitizeTerminal(overlay.query)}"${(overlay.freeOnly || overlay.favoritesOnly) ? ' with the current filters' : ''}. Try another search or Tab to another view.`;
    else if (bothFilters) empty = 'No models match both filters (free + favorites). Switch view with Tab.';
    else if (tab === 'favorites') empty = 'No favorite models yet. Press Tab for All, then Ctrl+T on a model to pin it.';
    else if (tab === 'ready') empty = 'No ready providers yet. Press Tab for All or /login to connect one (Kilo works without a key).';
    else if (tab === 'free') empty = 'No free models match right now.';
    for (const line of wrapAnsi(P.fg(theme.textFaint, empty), innerW)) listLines.push(line);
  }

  for (const row of shown) {
    if (row.kind === 'header') {
      const label = ` ${row.text} `;
      const left = P.fg(theme.textFaint, '──');
      const rest = P.fg(theme.textFaint, glyphs.h.repeat(Math.max(0, innerW - stringWidth(label) - 2)));
      listLines.push(left + P.fg(theme.textDim, label, { bold: true }) + rest);
      continue;
    }
    const e = row.entry;
    const selected = row.entryIndex === Math.max(0, Math.min(filtered.length - 1, overlay.index || 0));
    const isAuto = e.kind === 'auto';
    const current = !isAuto && (state.modelSpec === e.spec || state.activeSpec === e.spec);
    const st = pickerEntryStatus(e);
    const configured = isAuto ? true : Boolean(e.configured);
    let gutter = '  ';
    if (selected) gutter = P.fg(theme.accent, glyphs.pointer) + ' ';
    else if (current) gutter = P.fg(theme.teal, glyphs.bullet) + ' ';
    else if (!isAuto && e.favorite) gutter = P.fg(theme.accentHi, '★') + ' ';
    else if (st === 'busy') gutter = P.fg(theme.yellow, '!') + ' ';

    const name = pickerDisplayName(e);
    const providerLabel = isAuto ? '' : pickerProviderTag(e.provider);
    const provColor = isAuto ? theme.accent : providerColor(e.provider?.id);
    const ctx = isAuto ? '' : e.model?.context ? formatTokens(e.model.context) : '';
    const statusText = isAuto ? '' : st === 'ready' ? 'ready' : st === 'busy' ? (e.health?.status === 'limited' ? 'rate-limited' : 'failed') : 'needs key';
    const statusColor = st === 'ready' ? theme.green : st === 'busy' ? theme.yellow : theme.textFaint;

    // Right-side compact meta: [provider] [ctx] [status]
    const rightParts = [];
    if (providerLabel) rightParts.push({ text: providerLabel, color: provColor, bold: false });
    if (ctx) rightParts.push({ text: ctx, color: theme.textFaint, bold: false });
    if (statusText) rightParts.push({ text: statusText, color: statusColor, bold: false });
    const rightPlain = rightParts.map((p) => p.text).join('  ');
    const rightW = stringWidth(rightPlain);
    const nameW = Math.max(10, innerW - 2 - rightW - 2);
    const nameStyled = selected
      ? P.style(truncate(name, nameW).padEnd(nameW), { fg: theme.accentHi, bg: theme.panelHi, bold: true })
      : P.fg(configured ? theme.text : theme.textDim, truncate(name, nameW).padEnd(nameW));
    const rightStyled = selected
      ? rightParts.map((part) => P.style(part.text, { fg: part.color, bg: theme.panelHi, bold: part.bold })).join(P.style('  ', { bg: theme.panelHi }))
      : rightParts.map((part) => P.fg(part.color, part.text, { bold: part.bold })).join(P.fg(theme.borderSoft, '  '));
    listLines.push(gutter + nameStyled + '  ' + rightStyled);
  }

  const actionHint = selEntry && selEntry.kind !== 'auto' && !selEntry.configured ? 'Enter connect' : 'Enter select';
  const hint = P.fg(theme.textFaint, truncate(`${filtered.length} shown · Tab view · ↑↓ move · ${actionHint} · Ctrl+T ★ · Ctrl+Y copy · Ctrl+R refresh · Esc`, innerW));
  const sep = P.fg(theme.borderSoft, glyphs.h.repeat(innerW));
  const lines = [tabLine, searchLine, sep, ...listLines, sep, ...detail, hint, ...statusLines];
  return boxModal({ width: modalW, title: 'Select model · tools only', rightText: P.fg(theme.textFaint, `${tab}`), lines, P, theme, glyphs, borderColor: theme.accent });
}

function renderLoginOverlay(state, overlay, { width, height, P, theme, glyphs, now }) {
  const modalW = Math.max(46, Math.min(width - 4, 78));
  const innerW = modalW - 4;
  const g = glyphs;
  const provider = overlay.provider;
  const tierOf = overlay.tierLabel || '';

  if (overlay.stage === 'pick') {
    const list = overlay.providers || [];
    const noteRows = wrapAnsi(P.fg(theme.textDim, 'Pick a provider to connect. Keys are stored only on this machine (~/.config/lemurix/auth.json, chmod 600).'), innerW);
    const maxList = Math.max(2, height - 5 - noteRows.length);
    const sel = Math.max(0, Math.min(list.length - 1, overlay.index || 0));
    let start = 0;
    if (list.length > maxList) start = Math.max(0, Math.min(list.length - maxList, sel - maxList + 1));
    const shown = list.slice(start, start + maxList);
    const lines = [...noteRows, ''];
    const nameW = Math.min(22, Math.max(12, ...list.map((p) => p.name.length)) + 1);
    shown.forEach((p, i) => {
      const idx = start + i;
      const selected = idx === sel;
      const dot = p.state === 'connected' ? P.fg(theme.green, g.bullet) : P.fg(theme.textFaint, g.circle);
      const ptr = selected ? P.fg(theme.accent, g.pointer) + ' ' : '  ';
      const name = selected
        ? P.style(p.name.padEnd(nameW), { fg: theme.accentHi, bg: theme.panelHi, bold: true })
        : P.fg(p.state === 'connected' ? theme.text : theme.textDim, p.name.padEnd(nameW));
      const tierText = truncate(p.state === 'connected' ? `connected · ${p.sourceLabel}` : p.tierLabel, Math.max(8, innerW - 2 - nameW - 3));
      const tier = selected
        ? P.style(tierText, { fg: p.state === 'connected' ? theme.green : theme.textDim, bg: theme.panelHi })
        : P.fg(p.state === 'connected' ? theme.green : theme.textFaint, tierText);
      lines.push(ptr + dot + ' ' + name + ' ' + tier);
    });
    lines.push('');
    lines.push(P.fg(theme.textFaint, '↑↓ move · Enter connect · Esc close'));
    const right = P.fg(theme.textFaint, `${sel + 1}/${list.length}`);
    return boxModal({ width: modalW, title: 'Connect a provider', rightText: right, lines, P, theme, glyphs, borderColor: theme.accent });
  }

  // key / account / checking
  const lines = [];
  const tierText = tierOf ? P.fg(theme.textFaint, tierOf) : '';
  const note = sanitizeTerminal(provider?.freeNote || '');
  if (note) {
    const noteRows = wrapAnsi(P.fg(theme.textDim, note), innerW);
    lines.push(...noteRows.slice(0, 4));
    if (noteRows.length > 4) lines[lines.length - 1] = P.fg(theme.textDim, truncate(noteRows[3] + '…', innerW));
  }
  if (provider?.keysUrl) lines.push(P.fg(theme.textFaint, 'Get a key: ') + P.fg(theme.blue, provider.keysUrl));
  if (overlay.stage === 'account' && provider?.needsAccountId) {
    lines.push(P.fg(theme.textFaint, `Find your Account ID in the Cloudflare dashboard (env ${provider.accountIdEnv || 'CLOUDFLARE_ACCOUNT_ID'}).`));
  }
  lines.push('');
  if (overlay.stage === 'key' && provider?.id === 'openrouter' && !overlay.busy) {
    lines.push(P.fg(theme.textDim, truncate('Browser sign-in: press Ctrl+O (or paste an API key below).', innerW)));
  }
  const maxInputW = Math.max(10, innerW - 6);
  const value = overlay.stage === 'account' ? overlay.inputs.accountId : overlay.inputs.key;
  const masked = overlay.stage === 'account' ? value : '•'.repeat(value.length);
  const shownVal = masked.length > maxInputW ? masked.slice(-maxInputW) : masked;
  const label = overlay.stage === 'account' ? 'Account ID' : 'API key';
  const optionalTag = overlay.stage === 'optkey' ? ' (optional)' : '';
  lines.push(P.fg(theme.textFaint, label + (overlay.stage === 'key' || overlay.stage === 'optkey' ? ' (hidden)' : '') + optionalTag));
  const cur = P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏');
  lines.push(P.fg(theme.accent, g.pointer) + ' ' + P.fg(theme.text, shownVal) + (overlay.busy ? '' : cur));
  if (overlay.busy) {
    const busyText = overlay.oauth ? 'Waiting for OpenRouter authorization in your browser…' : `Checking with ${provider?.name || 'provider'}…`;
    lines.push(`${P.fg(theme.accent, spinnerGlyph(glyphs, now))} ${P.fg(theme.textDim, busyText)}`);
  } else if (overlay.error) {
    for (const row of wrapAnsi(sanitizeTerminal(overlay.error), innerW - 2).slice(0, 4)) lines.push(P.fg(theme.red, `${g.cross} `) + P.fg(theme.red, row));
  } else {
    lines.push('');
  }
  let keyHint = 'Input hidden · Enter verify & save · Esc back';
  if (overlay.stage === 'optkey') keyHint = 'Input hidden · Enter verify & save · Enter on empty skips the key · Esc back';
  if (overlay.stage === 'account') keyHint = 'Enter verify & save · Esc back';
  else if (provider?.id === 'openrouter') keyHint = overlay.busy ? 'Esc cancel browser sign-in' : 'Ctrl+O browser sign-in · Enter verify & save · Esc back';
  lines.push(P.fg(theme.textFaint, keyHint));
  const right = tierText || P.fg(theme.textFaint, overlay.stage === 'account' ? 'step 2 of 2' : provider?.needsAccountId ? 'step 1 of 2' : '');
  return boxModal({ width: modalW, title: `Connect ${provider?.name || 'provider'}`, rightText: right, lines, P, theme, glyphs, borderColor: theme.accent });
}

function stylePreviewLine(E, theme, line) {
  const text = sanitizeTerminal(line.text);
  switch (line.type) {
    case 'add':
      return E.fg(theme.green, text);
    case 'del':
      return E.fg(theme.red, text);
    case 'ctx':
      return E.fg(theme.textDim, text);
    case 'info':
      return E.fg(theme.blue, text);
    case 'cmd':
      return E.fg(theme.accent, text, { bold: true });
    default:
      return E.fg(theme.text, text);
  }
}

function renderApprovalOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(46, Math.min(width - 4, 84));
  const innerW = modalW - 4;
  const g = glyphs;
  const req = overlay.request || {};
  const pv = req.preview || { title: req.tool || 'tool', target: '', lines: [], additions: 0, deletions: 0 };
  const risky = req.risk === 'risky';

  const headerRows = wrapAnsi(
    `${P.fg(risky ? theme.yellow : theme.accent, g.brand)} ${P.fg(theme.text, sanitizeTerminal(pv.title || 'Action'), { bold: true })}${pv.target ? '  ' + P.fg(theme.textDim, sanitizeTerminal(pv.target)) : ''}${pv.meta ? '  ' + P.fg(theme.textFaint, sanitizeTerminal(pv.meta)) : ''}`,
    innerW,
  );
  const previewRows = [];
  for (const line of pv.lines || []) {
    const styled = stylePreviewLine(P, theme, line);
    for (const row of wrapAnsi(styled, Math.max(8, innerW - 2))) previewRows.push('  ' + row);
  }
  if (pv.truncated) previewRows.push('  ' + P.fg(theme.textFaint, '… preview truncated'));

  const tailRows = [];
  if (req.warning) {
    const w = wrapAnsi(P.fg(theme.red, '! ', { bold: true }) + P.fg(theme.yellow, sanitizeTerminal(req.warning), { bold: true }), innerW);
    tailRows.push(...w);
  }
  if (req.reason) {
    tailRows.push(...wrapAnsi(P.fg(theme.textDim, sanitizeTerminal(req.reason)), innerW));
  }

  // Reserve space for buttons + hint + borders.
  const fixedRows = headerRows.length + 1 + (tailRows.length ? tailRows.length + 1 : 0) + 1 + 1;
  const previewBudget = Math.max(1, height - 2 - fixedRows);
  const maxPreviewScroll = Math.max(0, previewRows.length - previewBudget);
  // Expose layout metrics for keyboard scrolling (same pattern as state.maxScroll).
  overlay._previewRows = previewRows.length;
  overlay._previewBudget = previewBudget;
  overlay._maxPreviewScroll = maxPreviewScroll;
  const previewScroll = Math.max(0, Math.min(maxPreviewScroll, overlay.previewScroll || 0));
  const shownPreview = previewRows.slice(previewScroll, previewScroll + previewBudget);
  const remaining = previewRows.length - previewScroll - shownPreview.length;
  if (shownPreview.length === 1 && (previewScroll > 0 || remaining > 0)) {
    shownPreview[0] = '  ' + P.fg(theme.textFaint, `↑ ${previewScroll} · ↓ ${remaining} lines · PgUp/PgDn`);
  } else {
    if (previewScroll > 0 && shownPreview.length) {
      shownPreview[0] = '  ' + P.fg(theme.textFaint, `↑ ${previewScroll} line${previewScroll === 1 ? '' : 's'} above · PgUp`);
    }
    if (remaining > 0 && shownPreview.length) {
      shownPreview[shownPreview.length - 1] = '  ' + P.fg(theme.textFaint, `↓ ${remaining} more line${remaining === 1 ? '' : 's'} · PgDn`);
    }
  }

  const options = [{ key: 'once', label: 'Allow once', short: 'Once', color: theme.green }];
  if (req.allowSession !== false) options.push({ key: 'session', label: 'Allow this session', short: 'Session', color: theme.blue });
  options.push({ key: 'deny', label: 'Deny', short: 'Deny', color: theme.red });
  const sel = Math.max(0, Math.min(options.length - 1, overlay.selected || 0));
  const chip = (opt, i) => {
    if (i === sel) return P.style(` ${opt.label} `, { fg: DARK, bg: opt.color, bold: true });
    return P.style(` ${opt.label} `, { fg: theme.textDim, bg: theme.panelAlt });
  };
  let buttons = options.map(chip).join(' ');
  if (stringWidth(buttons) > innerW) {
    const shortChips = options.map((o, i) => (i === sel ? P.style(` ${o.short} `, { fg: DARK, bg: o.color, bold: true }) : P.style(` ${o.short} `, { fg: theme.textDim, bg: theme.panelAlt })));
    buttons = shortChips.join(' ');
    if (stringWidth(buttons) > innerW) buttons = options.map((o, i) => (i === sel ? P.fg(o.color, `${g.pointer} ${o.label}`, { bold: true }) : P.fg(theme.textDim, `  ${o.label}`))).join('\n');
  }
  const buttonLines = buttons.includes('\n') ? buttons.split('\n') : [buttons];
  const hint = P.fg(theme.textFaint, truncate('←→ choose · Enter confirm · 1/2/3 quick pick · Esc deny', innerW));

  const lines = [...headerRows, ...(shownPreview.length ? shownPreview : []), '', ...tailRows, ...(tailRows.length ? [''] : []), ...buttonLines, hint];
  const borderColor = risky ? theme.yellow : theme.accent;
  const rightText = risky ? P.fg(theme.red, ' RISKY ', { bold: true }) : '';
  return boxModal({ width: modalW, title: 'Permission needed', rightText, lines, P, theme, glyphs, borderColor, titleColor: risky ? theme.yellow : theme.accentHi });
}

function renderCopyOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(56, Math.min(width - 4, 110));
  const innerW = modalW - 4;
  const visible = copyVisibleLines(overlay);
  const max = Math.max(0, visible.length - 1);
  const idx = Math.max(0, Math.min(max, overlay.index || 0));
  const hasSel = overlay.anchor != null;
  const a = hasSel ? Math.max(0, Math.min(max, overlay.anchor)) : idx;
  const b = idx;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const maxList = Math.max(4, height - 7);
  let start = 0;
  if (visible.length > maxList) start = Math.max(0, Math.min(visible.length - maxList, idx - Math.floor(maxList / 2)));
  const shown = visible.slice(start, start + maxList);

  const lines = [];
  const q = String(overlay.query || '');
  const search = q
    ? P.fg(theme.textDim, 'Filter: ') + P.fg(theme.text, sanitizeTerminal(q)) + (P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏'))
    : P.fg(theme.textFaint, 'Type to filter text · ↑↓ move · Shift+↑↓ select · Ctrl+A all');
  lines.push(search);
  lines.push(P.fg(theme.borderSoft, glyphs.h.repeat(innerW)));
  if (!shown.length) {
    lines.push(P.fg(theme.textFaint, q ? `No lines match "${sanitizeTerminal(q)}".` : 'Nothing to copy yet.'));
  }
  for (let i = 0; i < shown.length; i++) {
    const row = shown[i];
    const selected = row.index >= lo && row.index <= hi && (hasSel || row.index === idx);
    const cursor = row.index === idx;
    const prefix = cursor ? P.fg(theme.accent, glyphs.pointer) + ' ' : '  ';
    const text = truncate(sanitizeTerminal(row.text), innerW - 2);
    if (selected && hasSel) {
      lines.push(prefix + P.style(text.padEnd(Math.max(0, innerW - 2)), { fg: theme.text, bg: theme.accentSoft, bold: cursor }));
    } else if (cursor) {
      lines.push(prefix + P.fg(theme.text, text, { bold: true }));
    } else {
      lines.push(prefix + P.fg(theme.textDim, text));
    }
  }
  const selCount = hasSel ? (hi - lo + 1) : 1;
  lines.push(P.fg(theme.borderSoft, glyphs.h.repeat(innerW)));
  lines.push(P.fg(theme.textFaint, truncate(`${selCount} line${selCount === 1 ? '' : 's'} selected · Enter/Alt+Y copy · Alt+C close · Esc cancel`, innerW)));
  const right = P.fg(theme.textFaint, `${Math.min(visible.length, idx + 1)}/${visible.length || 0}`);
  return boxModal({ width: modalW, title: 'Copy text', rightText: right, lines, P, theme, glyphs, borderColor: theme.accent });
}

// ===========================================================================
// Provider health dashboard
// ===========================================================================

function _releaseIn(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ${min % 60}m`;
  return `${Math.floor(hr / 24)}d ${hr % 24}h`;
}

function _healthAggregate(health, now) {
  const perProvider = new Map();
  const agg = (pid) => {
    if (!perProvider.has(pid)) {
      perProvider.set(pid, {
        cooldowns: new Map(), // spec -> soonest release timestamp
        degraded: [],
        okSpecs: 0,
        lastOkAt: 0,
        lastFailAt: 0,
        lastErrorCode: null,
        lastError: null,
      });
    }
    return perProvider.get(pid);
  };
  for (const [spec, entry] of Object.entries(health?.models || {})) {
    const a = agg(String(spec).split('/')[0]);
    const st = health.statuses?.[spec];
    if (st?.status === 'ok') a.okSpecs++;
    else if (st?.status === 'degraded') a.degraded.push({ spec, code: entry.lastErrorCode || 'error', at: entry.lastFailAt || 0 });
    if (entry.lastOkAt) a.lastOkAt = Math.max(a.lastOkAt, entry.lastOkAt);
    if (entry.lastFailAt && entry.lastFailAt >= a.lastFailAt) {
      a.lastFailAt = entry.lastFailAt;
      a.lastErrorCode = entry.lastErrorCode;
      a.lastError = entry.lastError;
    }
  }
  // Cooldowns may live on the model or on a single credential (spec::credId).
  for (const [key, until] of Object.entries(health?.cooldowns || {})) {
    if (typeof until !== 'number' || until <= now) continue;
    const spec = String(key).split('::')[0];
    const a = agg(String(spec).split('/')[0]);
    const prev = a.cooldowns.get(spec);
    if (!prev || until < prev) a.cooldowns.set(spec, until);
  }
  return perProvider;
}

/**
 * Structured rows for the provider health dashboard. Pure function of the
 * TUI state plus a healthSnapshot() — the renderer styles them and the key
 * handler uses the provider rows for selection/actions.
 */
export function buildHealthRows(state, health, { now = Date.now() } = {}) {
  const rows = [];
  const catalog = state.catalog || null;
  const providerById = new Map((catalog?.providers || []).map((p) => [p.id, p]));
  const chips = state.chips?.length ? state.chips
    : (catalog?.providers || []).map((p) => ({ id: p.id, name: p.shortName || p.name, state: 'unconfigured' }));
  const aggMap = _healthAggregate(health, now);
  const emptyAgg = { cooldowns: new Map(), degraded: [], okSpecs: 0, lastOkAt: 0, lastFailAt: 0, lastErrorCode: null, lastError: null };

  const entries = chips.map((chip) => {
    const p = providerById.get(chip.id) || {};
    const res = catalog?.byProvider?.[chip.id];
    const a = aggMap.get(chip.id) || emptyAgg;
    const models = res?.models?.length || 0;
    const free = (res?.models || []).filter((m) => m.free).length;
    let bucket;
    if (a.cooldowns.size) bucket = 'cooling';
    else if (chip.state === 'connected' && a.degraded.length) bucket = 'degraded';
    else if (chip.state === 'connected') bucket = 'ready';
    else if (chip.state === 'offline') bucket = 'offline';
    else bucket = 'unconfigured';
    return { chip, p, a, models, free, bucket };
  });

  const counts = {};
  for (const e of entries) counts[e.bucket] = (counts[e.bucket] || 0) + 1;
  rows.push({ kind: 'summary', counts, total: entries.length });

  const sections = [
    ['cooling', 'Cooling down'],
    ['degraded', 'Degraded'],
    ['ready', 'Ready'],
    ['offline', 'Offline'],
    ['unconfigured', 'Not configured'],
  ];
  for (const [bucket, title] of sections) {
    const inBucket = entries.filter((e) => e.bucket === bucket);
    if (!inBucket.length) continue;
    rows.push({ kind: 'section', title, bucket });
    for (const e of inBucket) {
      const { chip, p, a } = e;
      let meta = '';
      if (bucket === 'cooling') {
        const soonest = Math.min(...a.cooldowns.values());
        meta = `${a.cooldowns.size} cooling · next releases in ${_releaseIn(soonest - now)}`;
      } else if (bucket === 'degraded') {
        meta = `${a.degraded.length} degraded · last ${a.lastErrorCode || 'error'}${a.lastFailAt ? ' ' + relativeTime(a.lastFailAt, now) : ''}`;
      } else if (bucket === 'ready') {
        meta = `${e.models} models${e.free ? ` · ${e.free} free` : ''}${a.lastOkAt ? ` · ok ${relativeTime(a.lastOkAt, now)}` : ''}${a.okSpecs ? ` · ${a.okSpecs} healthy` : ''}`;
      } else if (bucket === 'offline') {
        meta = p.local ? truncate(p.startHint || 'start the local server', 52) : 'unreachable';
      } else {
        meta = p.tierLabel || '';
      }
      rows.push({ kind: 'provider', providerId: chip.id, bucket, name: chip.name || p.shortName || p.name || chip.id, meta });
      if (bucket === 'cooling') {
        const list = [...a.cooldowns.entries()].sort((x, y) => x[1] - y[1]);
        for (const [spec, until] of list.slice(0, 4)) {
          const code = health?.models?.[spec]?.lastErrorCode || 'rate_limited';
          rows.push({ kind: 'detail', providerId: chip.id, text: `${spec} · ${code} · releases in ${_releaseIn(until - now)}` });
        }
        if (list.length > 4) rows.push({ kind: 'detail', providerId: chip.id, text: `+${list.length - 4} more cooling` });
      } else if (bucket === 'degraded' && a.lastError) {
        rows.push({ kind: 'detail', providerId: chip.id, text: `last error: ${truncate(a.lastError, 72)}` });
      }
    }
  }
  return rows;
}

function renderThemeOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 92));
  const rows = overlay.rows || [];
  const sel = Math.max(0, Math.min(Math.max(0, rows.length - 1), overlay.index || 0));
  const lines = rows.map((r, i) => {
    const selected = i === sel;
    const marker = selected ? P.fg(theme.accent, '▸ ') : '  ';
    const dot = P.fg(r.accent, '●');
    const name = P.style(String(r.label).padEnd(18), selected ? { fg: theme.text, bold: true } : { fg: theme.textDim });
    const cur = r.id === overlay.current ? P.fg(theme.green, 'current') : '';
    return marker + dot + ' ' + name + ' ' + P.fg(theme.textFaint, r.desc) + (cur ? '  ' + cur : '');
  });
  const hint = P.fg(theme.textFaint, '↑↓ move · Enter apply · Esc close');
  return boxModal({ width: modalW, title: 'Theme', rightText: P.fg(theme.textFaint, rows.length ? `${sel + 1}/${rows.length}` : ''), lines: [...lines, '', hint], P, theme, glyphs, borderColor: theme.accent });
}

function renderUsageOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 92));
  const r = overlay.report || {};
  const lines = [];
  if (!r.requests && !(r.byModel || []).length) {
    lines.push('  ' + P.fg(theme.text, 'No usage recorded yet.', { bold: true }));
    lines.push('  ' + P.fg(theme.textDim, 'Run a prompt first — totals appear here as providers report them.'));
  } else {
    const row = (k, v) => '  ' + P.fg(theme.textDim, k.padEnd(16)) + P.fg(theme.text, v);
    lines.push(row('Requests', String(r.requests || 0)));
    lines.push(row('Tokens in', formatTokens(r.promptTokens || 0)));
    lines.push(row('Tokens out', formatTokens(r.completionTokens || 0)));
    lines.push(row('Total tokens', formatTokens(r.totalTokens || 0)));
    lines.push(row('User turns', String(r.userTurns || 0)));
    lines.push(row('Tool calls', String(r.toolCalls || 0)));
    if (r.durationMs) lines.push(row('Assistant time', formatDuration(r.durationMs)));
    if ((r.byModel || []).length > 1) {
      lines.push('');
      lines.push(P.fg(theme.accent, 'BY MODEL', { bold: true }));
      for (const m of r.byModel) {
        lines.push('  ' + P.fg(theme.text, truncate(m.model, 34).padEnd(36)) + P.fg(theme.textFaint, `${m.requests} req · ${formatTokens(m.totalTokens)} tok`));
      }
    }
  }
  const right = P.fg(theme.textFaint, r.totalTokens ? `${formatTokens(r.totalTokens)} tok` : '');
  const hint = P.fg(theme.textFaint, 'r refresh · Esc close');
  return boxModal({ width: modalW, title: 'Session usage', rightText: right, lines: [...lines, '', hint], P, theme, glyphs, borderColor: theme.accent });
}

function renderAuditOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 92));
  const rows = overlay.rows || [];
  const lines = [];
  if (!rows.length) {
    lines.push('  ' + P.fg(theme.text, 'No tool activity yet.', { bold: true }));
    lines.push('  ' + P.fg(theme.textDim, 'Approvals, denied tools, blocked commands and outside-workspace writes appear here.'));
  } else {
    const visible = Math.max(3, height - 6);
    const maxScroll = Math.max(0, rows.length - visible);
    const scroll = Math.max(0, Math.min(overlay.scroll || 0, maxScroll));
    const glyph = { denied: glyphs.cross, blocked: glyphs.cross, error: '!', outside: glyphs.brand, ran: glyphs.check };
    const color = { denied: theme.red, blocked: theme.red, error: theme.yellow, outside: theme.yellow, ran: theme.textDim };
    for (const r of rows.slice(scroll, scroll + visible)) {
      const raw = state.config?.ui?.redactOutput ? redactSecrets(r.text) : r.text;
      lines.push(`  ${P.fg(color[r.kind] || theme.textDim, glyph[r.kind] || glyphs.dot)} ${P.fg(theme.text, truncate(sanitizeTerminal(raw), modalW - 10))}`);
    }
    if (scroll + visible < rows.length) {
      lines.push('  ' + P.fg(theme.textFaint, `… ${rows.length - scroll - visible} more below · PgDn`));
    }
  }
  const counts = rows.reduce((m, r) => { m[r.kind] = (m[r.kind] || 0) + 1; return m; }, {});
  const bits = [];
  if (counts.denied) bits.push(`${counts.denied} denied`);
  if (counts.blocked) bits.push(`${counts.blocked} blocked`);
  if (counts.outside) bits.push(`${counts.outside} outside`);
  if (counts.error) bits.push(`${counts.error} failed`);
  const right = P.fg(theme.textFaint, bits.length ? bits.join(' · ') : `${rows.length} events`);
  const hint = P.fg(theme.textFaint, 'PgUp/PgDn scroll · r refresh · Esc close');
  return boxModal({ width: modalW, title: 'Session audit trail', rightText: right, lines: [...lines, '', hint], P, theme, glyphs, borderColor: theme.red });
}

function renderRewindOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 92));
  const innerW = modalW - 4;
  const rows = overlay.rows || [];
  const visible = Math.max(3, height - 4);
  const sel = Math.max(0, Math.min(Math.max(0, rows.length - 1), overlay.index || 0));
  let scroll = overlay.scroll || 0;
  if (rows.length) {
    if (sel < scroll) scroll = sel;
    else if (sel >= scroll + visible) scroll = sel - visible + 1;
  }
  scroll = Math.max(0, Math.min(Math.max(0, rows.length - visible), scroll));
  overlay.scroll = scroll;
  const lines = rows.length
    ? rows.slice(scroll, scroll + visible).map((r, k) => {
        const selected = scroll + k === sel;
        const marker = selected ? P.fg(theme.accent, '▸ ') : '  ';
        const when = P.fg(theme.textFaint, String(relativeTime(r.at)).padStart(9));
        const hash = P.fg(theme.textDim, String(r.hash || '').slice(0, 8));
        const prompt = P.style(truncate(sanitizeTerminal(r.prompt || '(no prompt)'), 44), selected ? { fg: theme.text, bold: true } : { fg: theme.textDim });
        const armed = selected && overlay.armed === r.hash;
        return truncateAnsi(marker + when + '  ' + hash + '  ' + prompt + (armed ? P.fg(theme.red, '  · Enter again to restore') : ''), innerW);
      })
    : [
        '  ' + P.fg(theme.text, 'No checkpoints yet.', { bold: true }),
        '  ' + P.fg(theme.textDim, 'In a git workspace, Lemurix snapshots tracked files before each turn.'),
        '  ' + P.fg(theme.textFaint, 'Untracked files are never touched by a restore.'),
      ];
  const right = P.fg(theme.textFaint, rows.length ? `${sel + 1}/${rows.length} checkpoints` : '0 checkpoints');
  const hint = wrapAnsi(P.fg(theme.textFaint, '↑↓ move · Enter restore (press twice) · Esc close'), innerW);
  return boxModal({ width: modalW, title: 'Rewind checkpoints', rightText: right, lines: [...lines, ...hint], P, theme, glyphs, borderColor: theme.accent });
}

const KEY_ERROR_REASONS = {
  auth_error: 'rejected',
  forbidden: 'forbidden',
  payment_required: 'needs credits',
  rate_limited: 'rate limited',
  tier_not_allowed: 'tier not allowed',
  server_error: 'server error',
  http_error: 'http error',
  network_error: 'unreachable',
  timeout: 'timed out',
  config_error: 'misconfigured',
  context_length: 'context limit',
};

function renderKeysOverlay(state, overlay, { width, height, P, theme, glyphs, now = Date.now() }) {
  const modalW = Math.max(48, Math.min(width - 4, 92));
  const innerW = modalW - 4;
  const rows = overlay.rows || [];
  const visible = Math.max(3, height - 4);
  const credIdx = [];
  rows.forEach((r, i) => { if (r.kind === 'cred') credIdx.push(i); });
  const selPos = Math.max(0, Math.min(Math.max(0, credIdx.length - 1), overlay.index || 0));
  const selRow = credIdx[selPos] ?? -1;
  let scroll = overlay.scroll || 0;
  if (selRow >= 0) {
    if (selRow < scroll) scroll = selRow;
    else if (selRow >= scroll + visible) scroll = selRow - visible + 1;
  }
  const maxScroll = Math.max(0, rows.length - visible);
  scroll = Math.max(0, Math.min(maxScroll, scroll));
  overlay.scroll = scroll;

  const fmt = (r, selected) => {
    if (r.kind === 'summary') return '  ' + P.fg(theme.textDim, r.text);
    if (r.kind === 'provider') {
      return P.fg(theme.accent, r.name, { bold: true }) + (r.meta ? P.fg(theme.textFaint, ` · ${r.meta}`) : '');
    }
    if (r.kind === 'cred') {
      const marker = selected ? P.fg(theme.accent, '▸ ') : '  ';
      const dot = P.fg(r.active ? theme.green : theme.textDim, r.active ? '●' : '○');
      const badge = r.active
        ? P.fg(theme.green, 'active')
        : r.source === 'env'
          ? P.fg(theme.textFaint, `env ${r.envVar || ''}`.trim())
          : P.fg(theme.textFaint, 'stored');
      const reason = r.lastErrorCode ? (KEY_ERROR_REASONS[r.lastErrorCode] || r.lastErrorCode) : '';
      const cool = r.coolingUntil > Date.now()
        ? P.fg(theme.yellow, ` · cooling${reason ? ` (${reason})` : ''} until ${new Date(r.coolingUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)
        : reason ? P.fg(theme.textFaint, ` · last error: ${reason}`) : '';
      const checking = overlay.validating === `${r.source}:${r.id}`
        ? ' ' + P.fg(theme.accent, spinnerGlyph(glyphs, now)) + P.fg(theme.textFaint, ' checking…')
        : '';
      const acct = r.accountId ? P.fg(theme.textFaint, ` · acct ${truncate(r.accountId, 18)}`) : '';
      const label = P.style(truncate(r.label || r.id || 'key', 26), selected ? { fg: theme.text, bold: true } : { fg: theme.textDim });
      return marker + dot + ' ' + label + '  ' + P.fg(theme.textFaint, r.maskedKey || '') + acct + '  ' + badge + cool + checking;
    }
    return '';
  };
  const lines = credIdx.length
    ? rows.slice(scroll, scroll + visible).map((r, k) => truncateAnsi(fmt(r, scroll + k === selRow), innerW))
    : [
        '  ' + P.fg(theme.text, 'No keys stored yet.', { bold: true }),
        '  ' + P.fg(theme.textDim, 'Press ' + P.fg(theme.accent, 'a') + P.fg(theme.textDim, ' to add your first API key, or run /login <provider>.')),
        '  ' + P.fg(theme.textFaint, 'Environment-variable keys are picked up automatically.'),
      ];
  const right = P.fg(theme.textFaint, credIdx.length ? `${selPos + 1}/${credIdx.length} keys` : '0 keys');
  const hint = wrapAnsi(P.fg(theme.textFaint, '↑↓ move · Enter validate · u make active · x remove key · a add key · r refresh · Esc close'), innerW);
  return boxModal({ width: modalW, title: 'Credentials & keys', rightText: right, lines: [...lines, ...hint], P, theme, glyphs, borderColor: theme.accent });
}

function renderHealthOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 92));
  const rows = overlay.rows || [];
  const visible = Math.max(3, height - 3);
  const providerRowIdx = [];
  rows.forEach((r, i) => { if (r.kind === 'provider') providerRowIdx.push(i); });
  const selPos = Math.max(0, Math.min(providerRowIdx.length - 1, overlay.index || 0));
  const selRow = providerRowIdx[selPos] ?? -1;
  let scroll = overlay.scroll || 0;
  if (selRow >= 0) {
    if (selRow < scroll) scroll = selRow;
    else if (selRow >= scroll + visible) scroll = selRow - visible + 1;
  }
  const maxScroll = Math.max(0, rows.length - visible);
  scroll = Math.max(0, Math.min(maxScroll, scroll));
  overlay.scroll = scroll;

  const dotColor = { ready: theme.green, cooling: theme.yellow, degraded: theme.red, offline: theme.textFaint, unconfigured: theme.textFaint };
  const fmt = (r, selected) => {
    if (r.kind === 'summary') {
      const c = r.counts;
      const seg = (n, label, color) => P.fg(color, `${n} ${label}`);
      const parts = [seg(c.ready || 0, 'ready', theme.green)];
      if (c.cooling) parts.push(seg(c.cooling, 'cooling down', theme.yellow));
      if (c.degraded) parts.push(seg(c.degraded, 'degraded', theme.red));
      if (c.offline) parts.push(seg(c.offline, 'offline', theme.textFaint));
      if (c.unconfigured) parts.push(seg(c.unconfigured, 'not configured', theme.textFaint));
      return '  ' + parts.join(P.fg(theme.textFaint, ' · '));
    }
    if (r.kind === 'section') return P.fg(theme.accent, r.title.toUpperCase(), { bold: true });
    if (r.kind === 'provider') {
      const marker = selected ? P.fg(theme.accent, '▸ ') : '  ';
      const dot = P.fg(dotColor[r.bucket] || theme.textFaint, r.bucket === 'unconfigured' ? '○' : '●');
      const name = P.fg(theme.text, r.name.padEnd(22), selected ? { bold: true } : undefined);
      return marker + dot + ' ' + name + (r.meta ? P.fg(theme.textDim, ' ' + r.meta) : '');
    }
    if (r.kind === 'detail') return '    ' + P.fg(theme.textDim, r.text);
    return '';
  };
  const lines = rows.length
    ? rows.slice(scroll, scroll + visible).map((r, k) => fmt(r, scroll + k === selRow))
    : ['  No provider data yet — catalog still loading.'];
  const right = P.fg(theme.textFaint, providerRowIdx.length ? `${selPos + 1}/${providerRowIdx.length} providers` : '');
  const hint = P.fg(theme.textFaint, '↑↓ move · r refresh · x clear cooldowns · Esc close');
  return boxModal({ width: modalW, title: 'Provider health', rightText: right, lines: [...lines, hint], P, theme, glyphs, borderColor: theme.accent });
}

function renderHelpOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 88));
  const innerW = modalW - 4;
  const g = glyphs;
  const rows = [];
  const push = (line) => rows.push(...wrapAnsi(line, innerW));
  const sec = (s) => {
    if (rows.length) rows.push('');
    rows.push(P.fg(theme.accent, s, { bold: true }));
  };
  const row = (k, d) => push('  ' + P.fg(theme.text, k.padEnd(20)) + P.fg(theme.textDim, d));

  sec('Keyboard');
  row('Enter', 'Send message · while running, queues your next prompt (up to 3)');
  row('Ctrl+J / Alt+Enter', 'Insert a new line');
  row('Shift+Tab', 'Cycle mode: Plan → Ask → Auto');
  row('Ctrl+G / Alt+M', 'Open the model picker');
  row('Alt+L', 'Lock/unlock model (no automatic fallback)');
  row('Alt+S', 'Browse and search saved sessions');
  row('Alt+C', 'Open copy viewer (select/copy any transcript text)');
  row('Alt+H', 'Provider health dashboard — cooldowns, degraded models, offline locals');
  row('Alt+Y', 'Copy the last assistant answer');
  row('Alt+1…3', 'Insert an example prompt from the home screen into the composer');
  row('Alt+Q', 'Manage queued messages while the agent runs (↑↓ select, Shift+↑↓ reorder, Enter edit, ⌫ remove)');
  row('Mouse drag', 'Select transcript text with the mouse — release copies it (Shift+drag bypasses to your terminal’s own selection)');
  row('@path', 'Attach workspace files with @path (Tab completes) — text inlines on send; png/jpg/gif/webp attach as vision images');
  row('F1', 'Open this help screen');
  row('Ctrl+R', 'Search prompt history (reverse-i-search)');
  row('Ctrl+F', 'Find text in the transcript — Enter next, Ctrl+P prev, Esc close');
  row('Ctrl+X', 'Edit the current prompt in your $EDITOR (or type /edit)');
  row('Esc', 'Cancel a run · close overlay · clear input · jump to latest');
  row('Ctrl+C', 'Cancel a run, or press twice to quit');
  row('↑ / ↓ · wheel', 'Scroll the transcript (↑/↓ when the prompt is empty; wheel anywhere)');
  row('PgUp / PgDn', 'Scroll the transcript or an approval diff');
  row('Home / End', 'Jump to top / latest (when the prompt is empty)');
  row('Ctrl+P / Ctrl+N', 'Browse prompt history from anywhere in the prompt');
  row('Ctrl+O', 'Expand or collapse tool output');
  row('Ctrl+T', 'Expand or collapse model reasoning');
  row('Ctrl+L', 'Redraw the screen');

  sec('Slash commands');
  const cW = Math.min(24, Math.max(...TUI_COMMANDS.map((c) => c.name.length + (c.args ? c.args.length + 1 : 0))) + 1);
  for (const c of TUI_COMMANDS) {
    push('  ' + P.fg(theme.accent, `/${c.name}${c.args ? ' ' + c.args : ''}`.padEnd(cW)) + ' ' + P.fg(theme.textDim, c.desc));
  }

  sec('Permission modes');
  push(`  ${P.fg(theme.blue, 'PLAN', { bold: true })}   Read-only: explore and plan. Files and commands are blocked.`);
  push(`  ${P.fg(theme.accent, 'ASK', { bold: true })}    Reads run freely. Every edit and command asks first.`);
  push(`  ${P.fg(theme.green, 'AUTO', { bold: true })}   Edits and normal commands run automatically. Risky commands still ask.`);

  sec('How Lemurix works');
  push(`  ${g.bulletList} Auto model tries each connected provider's recommended model in autoOrder and fails over on rate limits, auth errors, 402s, outages or missing models.`);
  push(`  ${g.bulletList} Risky commands (sudo, rm -r, force-push, curl | sh, publishing, ...) always require approval, even in Auto mode. Catastrophic commands are blocked outright.`);
  push(`  ${g.bulletList} Reading files outside this folder or credential-like files (.env, private keys, auth.json) requires approval.`);
  push(`  ${g.bulletList} Project instructions are loaded from LEMURIX.md, AGENTS.md or .lemurix/instructions.md and sent with every prompt.`);
  push(`  ${g.bulletList} Sessions are saved locally under ~/.local/share/lemurix/sessions. Resume with /resume or \`lemurix --resume\`.`);
  push(`  ${g.bulletList} Reduced motion: \`lemurix config set ui.animations false\` freezes the spinner/shimmer/energy border for a static display.`);
  push(`  ${g.bulletList} After a failed turn, press Enter on an empty composer (or /retry) to resend the last prompt.`);

  const visible = Math.max(3, height - 3);
  const maxScroll = Math.max(0, rows.length - visible);
  const scroll = Math.max(0, Math.min(maxScroll, overlay.scroll || 0));
  const shown = rows.slice(scroll, scroll + visible);
  const right = P.fg(theme.textFaint, `${scroll + 1}-${scroll + shown.length} of ${rows.length}`);
  const hint = P.fg(theme.textFaint, '↑↓ / PgUp / PgDn scroll · Esc close');
  return boxModal({ width: modalW, title: 'Help', rightText: right, lines: [...shown, hint], P, theme, glyphs, borderColor: theme.accent });
}

export function filteredSessions(overlay) {
  const list = overlay.list || [];
  const q = String(overlay.query || '').trim().toLowerCase();
  if (!q) return list;
  return list.filter((s) => `${s.title || ''} ${s.model || ''} ${s.id || ''} ${s.messageCount || 0}`.toLowerCase().includes(q));
}

function renderDiffOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 100));
  const innerW = modalW - 4;
  const rows = [];
  const diffLines = Array.isArray(overlay.lines) ? overlay.lines : [];
  const untracked = Array.isArray(overlay.untracked) ? overlay.untracked : [];
  if (overlay.freshRepo && (diffLines.length || overlay.summary)) {
    rows.push(P.fg(theme.yellow, 'Fresh repository (no commits yet) — showing staged changes.'));
    rows.push('');
  }
  if (overlay.summary) rows.push(P.fg(theme.textDim, overlay.summary));
  const colorDiff = (line) => {
    const clean = sanitizeTerminal(line);
    if (clean.startsWith('diff --git')) return P.fg(theme.accent, clean, { bold: true });
    if (clean.startsWith('@@')) return P.fg(theme.accent, clean);
    if (clean.startsWith('+++') || clean.startsWith('---')) return P.fg(theme.text, clean, { bold: true });
    if (clean.startsWith('+')) return P.fg(theme.green, clean);
    if (clean.startsWith('-')) return P.fg(theme.red, clean);
    if (clean.startsWith('\\ No newline')) return P.fg(theme.textFaint, clean);
    return P.fg(theme.textDim, clean);
  };
  for (const line of diffLines) rows.push(truncate(colorDiff(line), innerW));
  if (overlay.truncated) rows.push(P.fg(theme.yellow, '… diff truncated at 6000 lines — narrow it down with git directly for the rest.'));
  if (untracked.length) {
    if (rows.length) rows.push('');
    rows.push(P.fg(theme.accent, `Untracked files (${untracked.length}) — not in the diff:`));
    for (const name of untracked) rows.push(P.fg(theme.textDim, '? ' + truncate(sanitizeTerminal(name), innerW - 2)));
  }
  if (!rows.length) {
    rows.push(P.fg(theme.green, 'Working tree is clean — no uncommitted changes.'));
    rows.push(P.fg(theme.textFaint, 'Staged and unstaged tracked changes would appear here, plus untracked file names.'));
  }
  const visible = Math.max(3, height - 3);
  const maxScroll = Math.max(0, rows.length - visible);
  const scroll = Math.max(0, Math.min(maxScroll, overlay.scroll || 0));
  const shown = rows.slice(scroll, scroll + visible);
  const right = P.fg(theme.textFaint, rows.length > 1 ? `${scroll + 1}-${scroll + shown.length} of ${rows.length}` : '');
  const hint = P.fg(theme.textFaint, '↑↓ / PgUp / PgDn scroll · Home/End jump · Esc / q close');
  return boxModal({ width: modalW, title: overlay.title || 'Working-tree changes', rightText: right, lines: [...shown, hint], P, theme, glyphs, borderColor: theme.accent });
}

function renderContextOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 92));
  const innerW = modalW - 4;
  const r = overlay.report || {};
  const limit = Math.max(1, Number(r.limit) || 1);
  const used = Math.max(0, Number(r.used) || 0);
  const pct = Math.min(100, Math.round((used / limit) * 100));
  const barColor = pct >= 85 ? theme.red : pct >= 65 ? theme.yellow : theme.accent;
  const barW = Math.min(44, Math.max(12, innerW - 18));
  const filled = Math.max(0, Math.min(barW, Math.round((pct / 100) * barW)));
  const rows = [];
  rows.push(P.style('▰'.repeat(filled), { fg: barColor }) + P.fg(theme.textFaint, '▱'.repeat(barW - filled)) + '  ' + P.fg(theme.text, `${pct}% · ${formatTokens(used)} / ${formatTokens(limit)}`));
  rows.push('');
  const segRows = Array.isArray(r.segments) ? r.segments : [];
  const labelW = Math.min(30, Math.max(...segRows.map((x) => String(x.label).length), 12));
  const tokW = 10;
  const miniW = Math.max(6, innerW - labelW - tokW - 4);
  for (const seg of segRows) {
    const tokens = Math.max(0, Number(seg.tokens) || 0);
    const f = Math.max(0, Math.min(miniW, Math.round((tokens / limit) * miniW)));
    const bar = P.style('▰'.repeat(f), { fg: seg.color || theme.accent }) + P.fg(theme.textFaint, '▱'.repeat(miniW - f));
    rows.push(`  ${P.fg(theme.text, String(seg.label).padEnd(labelW))} ${bar} ${P.fg(theme.textDim, formatTokens(tokens).padStart(tokW))}`);
  }
  const m = r.messages || {};
  rows.push('');
  rows.push(P.fg(theme.accent, 'CONVERSATION', { bold: true }));
  const imgNote = m.images ? ` · ${m.images} image${m.images === 1 ? '' : 's'}` : '';
  rows.push(P.fg(theme.textDim, `  ${m.count || 0} messages · ${m.user || 0} user · ${m.assistant || 0} assistant · ${m.tool || 0} tool results${imgNote}`));
  if (r.summaryTokens) rows.push(P.fg(theme.textDim, `  Compacted summary: ~${formatTokens(r.summaryTokens)} tokens (${r.summaryTokens >= 4000 ? 'consider /compact again soon' : 'older turns summarized'})`));
  rows.push('');
  rows.push(P.fg(theme.accent, 'PROJECT MEMORY', { bold: true }));
  const mem = Array.isArray(r.memory) ? r.memory : [];
  if (!mem.length) rows.push(P.fg(theme.textFaint, '  No instruction files found.'));
  for (const f of mem) {
    const mark = f.exists ? (f.active ? P.fg(theme.green, '●') : P.fg(theme.textDim, '○')) : P.fg(theme.textFaint, '○');
    const suffix = f.exists ? ` (${formatTokens(Math.ceil(f.bytes / 4))} tok loaded${f.active ? ' · active' : ''})` : ' (not found)';
    rows.push(`  ${mark} ${P.fg(f.exists ? theme.text : theme.textFaint, f.rel)}${P.fg(theme.textFaint, suffix)}`);
  }
  rows.push('');
  rows.push(P.fg(theme.textFaint, 'Estimate only — providers count tokens exactly. /compact reclaims space; /remember <note> adds to memory.'));
  const visible = Math.max(3, height - 3);
  const maxScroll = Math.max(0, rows.length - visible);
  const scroll = Math.max(0, Math.min(maxScroll, overlay.scroll || 0));
  const shown = rows.slice(scroll, scroll + visible);
  const right = P.fg(theme.textFaint, rows.length > visible ? `${scroll + 1}-${scroll + shown.length} of ${rows.length}` : '');
  const hint = P.fg(theme.textFaint, '↑↓ / PgUp / PgDn scroll · Esc / q close');
  return boxModal({ width: modalW, title: 'Context window', rightText: right, lines: [...shown, hint], P, theme, glyphs, borderColor: theme.accent });
}

function renderTasksOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(48, Math.min(width - 4, 96));
  const innerW = modalW - 4;
  const tasks = Array.isArray(overlay.tasks) ? overlay.tasks : [];
  const running = tasks.filter((t) => t.status === 'running').length;
  const lines = [];
  if (!tasks.length) {
    lines.push(P.fg(theme.textFaint, 'No background tasks yet.'));
    lines.push(P.fg(theme.textFaint, 'The agent starts them with run_background — dev servers, watchers, long test suites.'));
  } else {
    const sel = Math.max(0, Math.min(tasks.length - 1, overlay.index || 0));
    const cmdW = Math.max(10, innerW - 26);
    tasks.forEach((t, i) => {
      const selected = i === sel;
      const ptr = P.fg(theme.accent, glyphs.pointer) + ' ';
      const statusColor = t.status === 'running' ? theme.accent : t.status === 'done' ? theme.green : t.status === 'killed' ? theme.textFaint : theme.red;
      const glyph = t.status === 'running' ? '●' : t.status === 'done' ? '✓' : t.status === 'killed' ? '■' : '✗';
      const head = `#${t.id} ${t.status}${t.exitCode !== null && t.exitCode !== undefined ? ` (${t.exitCode})` : ''}`;
      const elapsed = formatDuration(Math.max(0, (t.endedAt || Date.now()) - t.startedAt));
      const cmd = truncate(String(t.command || '').replace(/\s+/g, ' '), cmdW);
      const rowText = `${head.padEnd(20)} ${elapsed.padStart(7)}  ${cmd}`;
      lines.push(selected
        ? ptr + P.style(`${glyph} ${rowText}`.padEnd(innerW - 2), { fg: theme.accentHi, bg: theme.panelHi, bold: true })
        : `  ${P.fg(statusColor, glyph)} ${P.fg(theme.text, rowText)}`);
      if (selected) {
        lines.push('    ' + P.fg(theme.textFaint, `cwd ${t.cwd || ''} · started ${relativeTime(t.startedAt)} · o = output, x = kill`));
      }
    });
  }
  lines.push('');
  const right = P.fg(theme.textFaint, tasks.length ? `${running} running · ${tasks.length} total` : '');
  const hint = P.fg(theme.textFaint, '↑↓ move · x kill · o output · r refresh · c clear finished · Esc close');
  return boxModal({ width: modalW, title: 'Background tasks', rightText: right, lines: [...lines, hint], P, theme, glyphs, borderColor: theme.accent });
}

function renderSessionsOverlay(state, overlay, { width, height, P, theme, glyphs }) {
  const modalW = Math.max(46, Math.min(width - 4, 86));
  const innerW = modalW - 4;
  const list = filteredSessions(overlay);
  const lines = [];
  if (!list.length) {
    lines.push(P.fg(theme.textFaint, overlay.query ? `No sessions match "${sanitizeTerminal(overlay.query)}".` : 'No saved sessions in this folder yet.'));
  } else {
    const g = glyphs;
    const maxList = Math.max(3, height - 4);
    const sel = Math.max(0, Math.min(list.length - 1, overlay.index || 0));
    let start = 0;
    if (list.length > maxList) start = Math.max(0, Math.min(list.length - maxList, sel - maxList + 1));
    const shown = list.slice(start, start + maxList);
    const whenW = 9;
    const msgW = 7;
    const modelW = Math.min(24, Math.max(...list.map((s) => String(s.model || '').length)) + 1);
    const titleW = Math.max(12, innerW - 2 - 2 - whenW - 2 - msgW - 2 - modelW - 2);
    shown.forEach((s, i) => {
      const idx = start + i;
      const selected = idx === sel;
      const ptr = selected ? P.fg(theme.accent, g.pointer) + ' ' : '  ';
      const rowBg = selected ? { bg: theme.panelHi } : {};
      let title;
      if (overlay.rename && overlay.rename.id === s.id) {
        const rn = overlay.rename;
        const v = String(rn.value || '');
        const cur = Math.max(0, Math.min(v.length, rn.cursor || 0));
        const winW = Math.max(4, titleW - 1);
        const from = v.length > winW ? Math.max(0, Math.min(cur, v.length - winW)) : 0;
        const view = v.slice(from, from + winW);
        const at = Math.max(0, Math.min(view.length, cur - from));
        const block = P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏');
        const cell = P.style(view.slice(0, at), { fg: theme.accentHi, ...rowBg, bold: true }) + block + P.style(view.slice(at + 1), { fg: theme.accentHi, ...rowBg, bold: true });
        title = cell + ' '.repeat(Math.max(0, titleW - stripAnsi(cell).length));
      } else if (overlay.confirmDelete === s.id) {
        const armedText = ' · Del again to delete';
        title = P.style(truncate(sanitizeTerminal(s.title || 'Untitled'), Math.max(6, titleW - armedText.length)).padEnd(Math.max(6, titleW - armedText.length)), { fg: theme.red, ...rowBg, bold: true })
          + P.style(armedText, { fg: theme.red, ...rowBg });
      } else {
        title = P.style(truncate(sanitizeTerminal(s.title || 'Untitled'), titleW).padEnd(titleW), { fg: selected ? theme.accentHi : theme.text, ...rowBg, bold: selected });
      }
      const metaFg = selected ? theme.textDim : theme.textFaint;
      const when = P.style(relativeTime(s.updatedAt).padStart(whenW), { fg: metaFg, ...rowBg });
      const msgs = P.style(`${s.messageCount} msg`.padEnd(msgW), { fg: metaFg, ...rowBg });
      const model = P.style(truncate(s.model || 'auto', modelW), { fg: metaFg, ...rowBg });
      lines.push(`${ptr}${title}  ${when}  ${msgs}  ${model}`);
    });
  }
  lines.push('');
  if (overlay.rename) {
    lines.push(P.fg(theme.accent, 'Renaming — Enter save · Esc cancel · ←/→ move · Ctrl+U clear'));
  } else {
    lines.push(P.fg(theme.textFaint, '↑↓ move · type to search · F2 rename · Enter resume · Del delete · Esc close'));
  }
  const searchRight = overlay.rename
    ? P.fg(theme.accent, 'editing title…')
    : overlay.query
    ? P.fg(theme.accent, `search: ${sanitizeTerminal(overlay.query)}`) + (P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏'))
    : P.fg(theme.textFaint, 'type to search') + (P.level > 0 ? P.style(' ', { inverse: true }) : '');
  const right = list.length ? `${Math.min(list.length, (overlay.index || 0) + 1)}/${list.length}  ` + searchRight : searchRight;
  return boxModal({ width: modalW, title: 'Resume a session', rightText: right, lines, P, theme, glyphs, borderColor: theme.accent });
}

function renderQueueOverlay(state, overlay, { width, P, theme, glyphs }) {
  const modalW = Math.max(46, Math.min(width - 4, 84));
  const innerW = modalW - 4;
  const q = state.queued || [];
  const sel = q.length ? Math.max(0, Math.min(q.length - 1, overlay.index || 0)) : 0;
  const lines = [];
  if (!q.length) {
    lines.push(P.fg(theme.textFaint, 'Queue is empty.'));
  } else {
    q.forEach((text, i) => {
      const selected = i === sel;
      const ptr = selected ? P.fg(theme.accent, glyphs.pointer) + ' ' : '  ';
      const num = `${i + 1}.`;
      const body = truncate(sanitizeTerminal(String(text)).replace(/\s+/g, ' '), Math.max(8, innerW - 5));
      if (selected) {
        lines.push(ptr + P.style(num.padEnd(3), { fg: theme.accentHi, bg: theme.panelHi, bold: true }) + P.style(body.padEnd(Math.max(0, innerW - 5)), { fg: theme.text, bg: theme.panelHi, bold: true }));
      } else {
        lines.push(ptr + P.fg(theme.textFaint, num.padEnd(3)) + P.fg(theme.textDim, body));
      }
    });
  }
  lines.push('');
  lines.push(P.fg(theme.textFaint, truncate('↑↓ select · Shift+↑↓ reorder · Enter edit · ⌫ remove · Esc close (run continues)', innerW)));
  const right = q.length ? P.fg(theme.textFaint, `${sel + 1}/${q.length}`) : '';
  return boxModal({ width: modalW, title: 'Queued messages', rightText: right, lines, P, theme, glyphs, borderColor: theme.accent });
}

export function renderOverlay(state, overlay, opts) {
  switch (overlay.type) {
    case 'model':
      return renderModelOverlay(state, overlay, opts);
    case 'login':
      return renderLoginOverlay(state, overlay, opts);
    case 'approval':
      return renderApprovalOverlay(state, overlay, opts);
    case 'help':
      return renderHelpOverlay(state, overlay, opts);
    case 'health':
      return renderHealthOverlay(state, overlay, opts);
    case 'keys':
      return renderKeysOverlay(state, overlay, opts);
    case 'rewind':
      return renderRewindOverlay(state, overlay, opts);
    case 'theme':
      return renderThemeOverlay(state, overlay, opts);
    case 'usage':
      return renderUsageOverlay(state, overlay, opts);
    case 'audit':
      return renderAuditOverlay(state, overlay, opts);
    case 'sessions':
      return renderSessionsOverlay(state, overlay, opts);
    case 'diff':
      return renderDiffOverlay(state, overlay, opts);
    case 'context':
      return renderContextOverlay(state, overlay, opts);
    case 'tasks':
      return renderTasksOverlay(state, overlay, opts);
    case 'copy':
      return renderCopyOverlay(state, overlay, opts);
    case 'queue':
      return renderQueueOverlay(state, overlay, opts);
    default:
      return [];
  }
}

// ===========================================================================
// Frame
// ===========================================================================

/** Render the complete TUI frame as a string of exactly `height` lines of width cells. */
export function renderFrame(state, { width, height, P, theme = THEME, glyphs = getGlyphs(state.config), now = Date.now() }) {
  if (width < 44 || height < 12) {
    const msg = width < 44 ? 'Terminal too narrow (min 44 cols)' : 'Terminal too short (min 12 rows)';
    const lines = ['', `  ${glyphs.brand} LEMURIX`, '', '  ' + msg, '', '  Resize the window or press Ctrl+C twice to quit.'];
    while (lines.length < height) lines.push('');
    return lines.slice(0, height).map((l) => fit(l, width)).join('\r\n');
  }
  const header = renderHeader(state, width, P, theme, glyphs);
  const contentW = Math.max(28, Math.min(width - 4, 112));
  const marginL = Math.max(2, Math.floor((width - contentW) / 2));
  const composer = computeComposer(state, contentW, P, theme, glyphs, now);
  const historyLines = state.historySearch ? renderHistorySearch(state, contentW, P, theme, glyphs, height - composer.height - 3) : [];
  const findLines = state.transcriptSearch ? renderFindBar(state, contentW, P, theme, glyphs) : [];
  const bodyH = Math.max(1, height - 1 - 1 - composer.height - historyLines.length - findLines.length);

  // Base body.
  let base = [];
  let viewStart = 0;
  let findMatches = [];
  state.maxScroll = 0;
  const hasItems = (state.items && state.items.length > 0) || state.compacting;
  if (hasItems) state._homeSince = null;
  if (!hasItems) {
    if (!state.overlay) {
      const homeLines = renderHome(state, contentW, bodyH, { P, theme, glyphs, now });
      base = homeLines.map((l) => (l ? ' '.repeat(marginL) + l : ''));
    }
  } else {
    const all = renderTranscript(state, contentW, { P, theme, glyphs, now });
    viewStart = 0;
    let start;
    const maxScroll = Math.max(0, all.length - bodyH);
    state.maxScroll = maxScroll;
    state.scroll = Math.max(0, Math.min(maxScroll, state.scroll || 0));
    if (all.length <= bodyH) start = 0;
    else start = Math.max(0, all.length - bodyH - state.scroll);
    viewStart = start;
    // Layout metrics are stashed unconditionally (not just during find):
    // the mouse-click reasoning hit-test needs viewStart/bodyH/total.
    findMatches = state.transcriptSearch?.query ? computeFindMatches(all, state.transcriptSearch.query) : [];
    state._find = { matches: findMatches, bodyH, viewStart: start, total: all.length, maxScroll };
    const visible = all.slice(start, start + bodyH);
    base = visible.map((l) => (l ? ' '.repeat(marginL) + l : ''));
  }
  // Normalize base body to exact body height and full width.
  const body = [];
  for (let i = 0; i < bodyH; i++) body.push(fit(base[i] || '', width));
  // Right-edge scrollbar when the transcript has scrollback.
  if (state.maxScroll > 0 && width >= 46) {
    const thumbH = Math.max(1, Math.min(bodyH, Math.round((bodyH / (bodyH + state.maxScroll)) * bodyH)));
    const thumbTop = Math.round((state.scroll / state.maxScroll) * (bodyH - thumbH));
    for (let i = 0; i < bodyH; i++) {
      const active = i >= thumbTop && i < thumbTop + thumbH;
      const glyph = P.fg(active ? theme.accent : theme.borderSoft, active ? glyphs.scrollThumb : glyphs.scrollTrack);
      body[i] = fit(truncateAnsi(body[i], width - 1) + glyph, width);
    }
  }

  let overlayLines = [];
  if (state.overlay) {
    overlayLines = renderOverlay(state, state.overlay, { width, height: bodyH, P, theme, glyphs, now });
    if (overlayLines.length) {
      const mw = Math.max(...overlayLines.map((l) => stringWidth(l)));
      const mh = overlayLines.length;
      const top = Math.max(0, Math.floor((bodyH - mh) / 2));
      const left = Math.max(0, Math.floor((width - mw) / 2));
      for (let i = 0; i < overlayLines.length && top + i < bodyH; i++) {
        body[top + i] = fit(' '.repeat(left) + overlayLines[i], width);
      }
    }
  }

  // Compute footer after overlays so layout metrics (e.g. approval diff
  // scrollability) are available on the very first frame.
  const footer = renderFooter(state, width, P, theme, glyphs, now);
  const histLines = historyLines.map((l) => fit((l ? ' '.repeat(marginL) + l : ''), width));
  const compLines = composer.lines.map((l) => fit((l ? ' '.repeat(marginL) + l : ''), width));
  const lines = [];
  lines.push(fit(header, width));
  lines.push(...body);
  lines.push(...histLines);
  const findBarLines = findLines.map((l) => fit((l ? ' '.repeat(marginL) + l : ''), width));
  lines.push(...findBarLines);
  lines.push(...compLines);
  lines.push(fit(footer, width));
  // Guarantee exact height.
  while (lines.length < height) lines.push(' '.repeat(width));
  const finalLines = lines.slice(0, height);
  // Older toasts (the newest owns the footer) float at the top-right so a
  // burst of feedback stays readable without shifting the layout.
  const olderToasts = (state.toasts || []).filter((t) => t.until > now).slice(-3, -1);
  olderToasts.forEach((t, i) => {
    const tone = t.tone || 'info';
    const color = tone === 'success' ? theme.green : tone === 'warn' ? theme.yellow : tone === 'error' ? theme.red : theme.accent;
    const icon = tone === 'warn' ? '!' : tone === 'error' ? glyphs.cross : tone === 'success' ? glyphs.check : glyphs.brand;
    const painted = ' ' + P.fg(color, `${icon} ${truncate(sanitizeTerminal(t.text || ''), 34)}`) + ' ';
    const w = stringWidth(painted);
    const row = 1 + i;
    if (row < finalLines.length && width > w + 6) {
      finalLines[row] = fit(truncateAnsi(finalLines[row], width - w - 1) + painted, width);
    }
  });
  // Transcript find highlights (absolute frame rows; selection wins overlaps).
  if (state.transcriptSearch?.query && findMatches.length && !state.overlay) {
    const current = Math.max(0, Math.min(findMatches.length - 1, state.transcriptSearch.index || 0));
    const softSeq = P.bg(theme.accentSoft, '');
    const hotSeq = P.bg(theme.accent, '');
    const paint = (match, seq) => {
      const y = 1 + (match.row - viewStart);
      if (y < 1 || y >= 1 + bodyH || y >= finalLines.length) return;
      finalLines[y] = applyAnsiBg(finalLines[y], marginL + match.col, marginL + match.col + match.len, seq);
    };
    if (softSeq) findMatches.forEach((match, i) => { if (i !== current) paint(match, softSeq); });
    if (hotSeq) paint(findMatches[current], hotSeq);
  }
  // Mouse text selection highlight (rows are absolute frame rows).
  if (state.selection) {
    const sel = normalizedSelection(state.selection.anchor, state.selection.head);
    const bgSeq = P.bg(theme.accentSoft, '');
    if (bgSeq) {
      for (let y = sel.y0; y <= sel.y1 && y < finalLines.length; y++) {
        const from = y === sel.y0 ? sel.x0 : 0;
        const to = y === sel.y1 ? sel.x1 + 1 : width;
        finalLines[y] = applyAnsiBg(finalLines[y], from, to, bgSeq);
      }
    }
  }
  return finalLines.join('\r\n');
}

export { fit, wrapStyled, shortPath, getGlyphs };
