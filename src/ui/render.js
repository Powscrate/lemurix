import { MODE_INFO } from '../permissions.js';
import { displayPath, shortPath } from '../paths.js';
import { padAnsi, sanitizeTerminal, stringWidth, truncateAnsi, wrapAnsi } from '../util/ansi.js';
import { formatDuration, formatTokens, parseModelSpec, relativeTime, truncate } from '../util/misc.js';
import { THEME, MODE_COLORS, providerColor, modelBadge, getGlyphs } from './theme.js';
import { renderMarkdown } from './markdown.js';
import { gradientText, renderLogo } from './logo.js';
import { renderBox } from './log.js';
import { TUI_COMMANDS, slashMenuMatches } from './commands.js';
import { layoutInput, windowRows } from './editor.js';

const DARK = THEME.bg;

export function spinnerGlyph(glyphs, now = Date.now()) {
  return glyphs.spinner[Math.floor(now / 90) % glyphs.spinner.length];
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
  const ctxW = ctxChip ? stringWidth(ctxChip) + 1 : 0;
  const modeW = stringWidth(modePill);
  const maxModelW = Math.max(8, width - brandW - modeW - ctxW - 6);
  const modelText = truncate(active, Math.max(6, maxModelW - 4));
  const modelChip = S(` ${glyphs.brandAlt} ${modelText} `, { fg: mColor, bg: theme.panelAlt, bold: true });
  const right = modePill + S(' ') + modelChip + (ctxChip ? S(' ') + ctxChip : '') + S(' ');
  const rightW = stringWidth(right);
  const branch = state.gitBranch ? ` ${glyphs.branchSep} ${sanitizeTerminal(state.gitBranch)}` : '';
  const cwdLabel = sanitizeTerminal(displayPath(state.cwd)) + branch;
  let cwdPart = '';
  let cwdW = 0;
  const roomForCwd = width - brandW - rightW;
  if (roomForCwd >= 10) {
    const text = truncate(cwdLabel, roomForCwd - 2);
    cwdPart = S(' ' + text, { fg: theme.textDim });
    cwdW = stringWidth(cwdPart);
  }
  const gap = Math.max(0, width - brandW - cwdW - rightW);
  return brand + cwdPart + S(' '.repeat(gap)) + right;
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
    } else if (ov.type === 'model') left = '  ' + key('↑↓') + txt(' move') + dot + key('Enter') + txt(' select') + dot + key('Ctrl+F') + txt(' free') + dot + key('Ctrl+B') + txt(' ★ filter') + dot + key('Ctrl+T') + txt(' pin') + dot + key('Ctrl+R') + txt(' refresh') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'login') left = ov.stage === 'pick' ? '  ' + key('↑↓') + txt(' move') + dot + key('Enter') + txt(' connect') + dot + key('Esc') + txt(' close') : '  ' + key('Enter') + txt(' verify & save') + dot + key('Esc') + txt(' back');
    else if (ov.type === 'help') left = '  ' + key('↑↓ / PgUp / PgDn') + txt(' scroll') + dot + key('Esc') + txt(' close');
    else if (ov.type === 'sessions') left = '  ' + key('↑↓') + txt(' move') + dot + key('type') + txt(' search') + dot + key('Enter') + txt(' resume') + dot + key('Esc') + txt(' close');
    else left = '  ' + key('Esc') + txt(' close');
    return fit(left, width);
  }
  if (state.historySearch) {
    return fit('  ' + key('↑↓ / Ctrl+R') + txt(' cycle') + dot + key('Enter') + txt(' use prompt') + dot + key('Esc') + txt(' cancel'), width);
  }
  let right = '';
  if (width >= 60) {
    const queued = state.queued?.length || 0;
    if (state.scroll > 0) {
      right = P.fg(theme.accent, `↑ ${state.scroll} lines · PgDn/End to follow `);
    } else if (state.running) {
      const elapsed = formatDuration(Math.max(0, now - (state.runStartedAt || now)));
      right = P.fg(theme.accent, `${glyphs.brand} ${elapsed}`) + (queued ? P.fg(theme.accentHi, ` · ${queued} queued`) : '') + ' ';
    } else if (state.context?.tokens) {
      const pct = Math.min(100, Math.round((state.context.tokens / state.context.limit) * 100));
      const c = pct >= 85 ? theme.red : pct >= 65 ? theme.yellow : theme.textFaint;
      right = P.fg(c, `ctx ${pct}% · ${formatTokens(state.context.tokens)}/${formatTokens(state.context.limit)} `);
    } else if (state.readyCount !== undefined && state.readyCount !== null) {
      right = (queued ? P.fg(theme.accentHi, `${queued} queued · `) : '') + txt(`${state.readyCount} provider${state.readyCount === 1 ? '' : 's'} ready `);
    } else if (queued) {
      right = P.fg(theme.accentHi, `${queued} queued `);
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
    left = joinHints([
      key('Esc') + txt(' cancel'),
      key('Enter') + txt(' queue next'),
      key('Ctrl+O') + txt(' tools'),
      key('PgUp/PgDn') + txt(' scroll'),
    ], budget);
  } else if (state.scroll > 0) {
    left = joinHints([key('Esc/End') + txt(' jump to latest'), key('↑↓/PgUp') + txt(' scroll')], budget);
  } else {
    left = joinHints([
      key('Enter') + txt(' send'),
      key('/') + txt(' commands'),
      key('Shift+Tab') + txt(' mode'),
      key('↑↓/PgUp') + txt(' scroll'),
      key('Ctrl+R') + txt(' history'),
      key('Ctrl+G') + txt(' models'),
      key('Ctrl+J') + txt(' newline'),
    ], budget);
  }
  const gap = Math.max(1, width - stringWidth(left) - stringWidth(right));
  return fit(left + ' '.repeat(gap) + right, width);
}

// ===========================================================================
// Transcript items
// ===========================================================================

function renderUserItem(item, W, P, theme, glyphs) {
  const out = [];
  let text = sanitizeTerminal(item.text);
  if (typeof text === 'string' && text.startsWith('/')) {
    // Hidden prompts (e.g. /init) look like user turns; keep them as typed.
  }
  const bar = P.fg(theme.user, glyphs.bar);
  out.push(`  ${bar} ${P.fg(theme.user, 'You', { bold: true })}`);
  for (const line of wrapAnsi(P.fg(theme.text, text), Math.max(10, W - 4))) {
    out.push(line ? `  ${bar} ${line}` : `  ${bar}`);
  }
  out.push('');
  return out;
}

function renderAssistantItem(item, W, P, theme, glyphs, state, now) {
  const out = [];
  const streaming = Boolean(item.streaming);
  const spin = streaming ? P.fg(theme.accent, spinnerGlyph(glyphs, now)) : P.fg(theme.accent, glyphs.brand);
  const baseModel = sanitizeTerminal(item.model || '');
  const sep = baseModel.indexOf('/');
  const baseModelId = sep === -1 ? baseModel : baseModel.slice(sep + 1);
  // Show "requested → upstream" only when a router answered through a different model.
  const routed = item.routedModel && item.routedModel !== item.model && item.routedModel !== baseModelId ? sanitizeTerminal(item.routedModel) : '';
  let meta = baseModel + (routed ? ` → ${routed}` : '');
  if (!streaming && item.durationMs) meta += `${meta ? ' · ' : ''}${formatDuration(item.durationMs)}`;
  if (!streaming && item.usage) {
    const toks = item.usage.completionTokens || item.usage.totalTokens || 0;
    if (toks) meta += `${meta ? ' · ' : ''}${formatTokens(toks)} tok`;
  }
  const metaMax = Math.max(8, W - 12);
  const metaText = meta ? truncate(meta, metaMax) : '';
  out.push(`  ${spin} ${P.fg(theme.text, 'Lemurix', { bold: true })}${metaText ? '  ' + P.fg(theme.textFaint, metaText) : ''}`);

  const reasoning = sanitizeTerminal(item.reasoning || '');
  if (reasoning) {
    if (state.showReasoning) {
      out.push(`  ${P.fg(theme.purple, glyphs.think)} ${P.fg(theme.purple, 'Reasoning', { bold: true })}`);
      let lines = wrapAnsi(P.fg(theme.textDim, reasoning.trim()), Math.max(10, W - 6));
      const cap = streaming ? 10 : 28;
      if (lines.length > cap) lines = lines.slice(-cap);
      for (const l of lines) out.push(`  ${P.fg(theme.border, glyphs.v)} ${l}`);
    } else if (streaming && !item.text) {
      const tail = reasoning.trim().split('\n').slice(-2);
      for (const l of tail) out.push(`  ${P.fg(theme.textFaint, truncate(l.trim(), Math.max(10, W - 4)))}`);
    } else if (!streaming) {
      out.push(`  ${P.fg(theme.purple, glyphs.think)} ${P.fg(theme.textFaint, 'Thought process')} ${P.fg(theme.textFaint, '· Ctrl+T to expand')}`);
    }
  }

  let bodyText = sanitizeTerminal(item.text || '');
  const showBody = bodyText.length > 0 || (streaming && !item.hasToolCalls) || (!streaming && !item.hasToolCalls && !item.error);
  if (showBody) {
    if (streaming) {
      const md = bodyText ? renderMarkdown(bodyText, { width: W, P, theme, glyphs }) : [];
      if (md.length) md[md.length - 1] += P.fg(theme.accent, P.level > 0 ? glyphs.cursor : '▏');
      else md.push(P.fg(theme.accent, glyphs.cursor));
      out.push(...md);
    } else if (bodyText.trim()) {
      out.push(...renderMarkdown(bodyText, { width: W, P, theme, glyphs }));
    } else {
      out.push(`  ${P.fg(theme.textFaint, '(empty response)', { italic: true })}`);
    }
  }
  if (streaming && !bodyText && !reasoning) {
    const elapsed = formatDuration(Math.max(0, now - (item.startedAt || now)));
    out.push(`  ${P.fg(theme.accent, spinnerGlyph(glyphs, now))} ${P.fg(theme.textDim, `Thinking with ${truncate(item.model || 'the model', Math.max(10, W - 34))}…`)} ${P.fg(theme.textFaint, '· ' + elapsed)}`);
  } else if (streaming && !bodyText && reasoning) {
    out.push(`  ${P.fg(theme.accent, spinnerGlyph(glyphs, now))} ${P.fg(theme.textDim, 'Thinking…')} ${P.fg(theme.textFaint, '· ' + formatDuration(Math.max(0, now - (item.startedAt || now))))}`);
  }
  out.push('');
  return out;
}

function renderToolItem(item, W, P, theme, glyphs, state, now) {
  const out = [];
  const running = item.status === 'running';
  const denied = item.status === 'denied';
  const error = item.status === 'error';
  let icon;
  let statusText;
  let statusW;
  if (running) {
    icon = P.fg(theme.accent, spinnerGlyph(glyphs, now));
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
  const room = Math.max(8, W - prefixW - statusW - 3);
  const sumText = summary ? truncate(summary, room) : '';
  const left = prefix + (sumText ? `  ${P.fg(running || error || denied ? theme.text : theme.textDim, sumText)}` : '');
  const leftW = prefixW + (sumText ? 2 + stringWidth(sumText) : 0);
  const gap = Math.max(1, W - leftW - statusW - 1);
  out.push(left + ' '.repeat(gap) + statusText);

  const meta = item.meta || {};
  if (running && item.name === 'run_command' && item.liveOutput) {
    const lines = sanitizeTerminal(item.liveOutput).split('\n').map((l) => l.trimEnd()).filter(Boolean);
    const last = lines[lines.length - 1];
    if (last) out.push('      ' + P.fg(theme.textFaint, truncate(last, Math.max(10, W - 8))));
  }

  const expand = !running && (state.verboseTools || error || denied);
  if (expand) {
    let content = '';
    if (meta.kind === 'command' && item.liveOutput && !error && !denied) content = item.liveOutput;
    else content = sanitizeTerminal(item.content || '');
    let lines = content.split('\n').map((l) => l.replace(/\s+$/, ''));
    while (lines.length && lines[0] === '') lines.shift();
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (!lines.length) lines = [running ? '' : meta.kind === 'command' ? '(no output)' : '(no details)'];
    const cap = state.verboseTools ? 26 : 10;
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
      const wrapped = wrapAnsi(P.fg(color, line), Math.max(10, W - 8));
      for (const row of wrapped) out.push('      ' + row);
    }
    if (omitted) out.push('      ' + P.fg(theme.textFaint, `… ${omitted} more line${omitted === 1 ? '' : 's'} (Ctrl+O toggles full output)`));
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
  } else {
    for (const row of wrapAnsi(text, Math.max(10, W - 5))) out.push(`  ${P.fg(theme.textFaint, glyphs.dot)} ${P.fg(theme.textDim, row)}`);
  }
  return out;
}

export function renderTranscript(state, W, { P, theme, glyphs, now = Date.now() }) {
  const out = [];
  for (const item of state.items || []) {
    if (item.type === 'user') out.push(...renderUserItem(item, W, P, theme, glyphs));
    else if (item.type === 'assistant') out.push(...renderAssistantItem(item, W, P, theme, glyphs, state, now));
    else if (item.type === 'tool') out.push(...renderToolItem(item, W, P, theme, glyphs, state, now));
    else if (item.type === 'notice') out.push(...renderNoticeItem(item, W, P, theme, glyphs));
  }
  if (state.compacting) {
    const elapsed = formatDuration(Math.max(0, now - (state.compacting.startedAt || now)));
    out.push(`  ${P.fg(theme.accent, spinnerGlyph(glyphs, now))} ${P.fg(theme.textDim, 'Compacting conversation…')} ${P.fg(theme.textFaint, '· ' + elapsed)}`);
    out.push('');
  }
  return out;
}

// ===========================================================================
// Home
// ===========================================================================

function homeChips(state, width, P, theme, glyphs) {
  const chips = state.chips || [];
  if (!chips.length) return [P.fg(theme.textFaint, 'Checking providers…')];
  const tokens = chips.map((c) => {
    if (c.state === 'connected') return P.fg(theme.green, glyphs.bullet) + ' ' + P.fg(providerColor(c.id), c.name, { bold: true });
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

export function renderHome(state, W, H, { P, theme, glyphs }) {
  const g = glyphs;
  const compact = H < 21 || W < 64;
  const blocks = [];

  // Brand block
  if (!compact) {
    const logo = renderLogo(P, { ascii: state.ascii });
    const logoW = Math.max(...logo.map((l) => stringWidth(l)));
    const pad = Math.max(0, Math.floor((W - logoW) / 2));
    blocks.push({ lines: logo.map((l) => ' '.repeat(pad) + l), priority: 10 });
  } else {
    const brand = P.style(` ${g.brand} LEMURIX `, { fg: DARK, bg: theme.accent, bold: true });
    blocks.push({ lines: [brand], priority: 10, center: true });
  }

  // Tagline
  blocks.push({ lines: [P.level > 0 ? gradientText('Every free model. One coding agent.', P, { span: 36 }) : 'Every free model. One coding agent.'], priority: 8, center: true });

  // Provider chips (can be dropped on very short terminals; the readiness
  // message below is kept because it tells the user what to do next).
  const chipLines = state.chips && state.chips.length ? homeChips(state, W - 4, P, theme, g) : [];
  if (chipLines.length) blocks.push({ lines: ['', ...chipLines], priority: 7, center: true });
  const ready = homeReadyLine(state, W, P, theme);
  if (ready.length) blocks.push({ lines: ready, priority: 9, center: true });

  // Quick start box
  if (state.chips && state.chips.length) {
    const boxW = Math.min(W, 72);
    const k = (s) => P.fg(theme.accent, s.padEnd(12));
    const d = (s) => P.fg(theme.textDim, s);
    const boxLines = [
      k('/login') + d('Connect OpenRouter, Groq, Gemini, Mistral & more'),
      k('/model') + d('Pick a model or stay on auto'),
      k('Shift+Tab') + d('Cycle Plan → Ask → Auto'),
      k('/help') + d('Every command and shortcut'),
      k('/init') + d('Generate LEMURIX.md for this repository'),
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

function topBorder(width, title, rightText, P, theme, glyphs, { borderColor = theme.accent, titleColor = theme.accentHi, rightColor = theme.textFaint } = {}) {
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
  const fill = rightW ? width - 8 - stringWidth(titlePlain) - rightW : width - 6 - stringWidth(titlePlain);
  return (
    b(glyphs.tl) +
    b(glyphs.h) +
    ' ' +
    P.fg(titleColor, titlePlain, { bold: true }) +
    ' ' +
    b(glyphs.h.repeat(Math.max(0, fill))) +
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
    const desc = P.fg(selected ? theme.textDim : theme.textFaint, truncate(c.desc, Math.max(4, descRoom)));
    return ptr + cmd + ' ' + desc;
  });
  const right = P.fg(theme.textFaint, `${sel + 1}/${matches.length}`);
  return boxModal({ width: menuW, title: 'Commands', rightText: right, lines, P, theme, glyphs, borderColor: theme.border, titleColor: theme.accentHi });
}

/**
 * Build the composer block (optional slash menu + input box).
 * Returns { lines: [...], height, layout, window }.
 */
export function computeComposer(state, contentW, P, theme, glyphs) {
  const disabled = Boolean(state.overlay) || Boolean(state.compacting);
  const matches = !disabled && !state.running ? slashMenuMatches(state.input.value) : null;
  const menuLines = matches ? renderSlashMenu(state, matches, contentW, P, theme, glyphs) : [];
  const layout = layoutInput(state.input.value, contentW - 6, state.input.cursor);
  const maxRows = 6;
  const win = windowRows(layout.rows, layout.cursorRow, maxRows);
  const modeColor = MODE_COLORS[state.mode]?.bg || theme.accent;
  const info = MODE_INFO[state.mode] || MODE_INFO.ask;
  const borderColor = disabled ? theme.border : modeColor;
  const b = (s) => P.fg(borderColor, s);
  const label = info.label;
  const queued = state.queued || [];
  const queueRight = queued.length ? P.fg(theme.accentHi, `${queued.length} queued: "${truncate(sanitizeTerminal(queued[0]), 30)}"`) : '';
  const top = topBorder(contentW, label, queueRight, P, theme, glyphs, { borderColor, titleColor: borderColor });
  const textW = Math.max(6, contentW - 6);
  const innerW = Math.max(8, contentW - 4);
  const rows = [];
  let placeholder = 'Ask Lemurix to build, fix, or explain…   / commands · Shift+Tab mode';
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
  const lines = [...menuLines, ...boxLines].map((l) => (stringWidth(l) > contentW ? truncateAnsi(l, contentW) : l));
  return { lines, height: lines.length, layout, window: win, boxLines, menuLines, matches };
}

/**
 * Reverse prompt history search (Ctrl+R in the composer). Rendered directly
 * above the composer so the user keeps visual context of the conversation.
 */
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
  free_top: 'Free · top pick from each provider',
  free_more: 'More free models',
  free_ready: 'Free · ready to use',
  free_locked: 'Free · connect a provider to use',
  other_connected: 'Connected · may need credits / plan',
  other_locked: 'Not connected · other models',
};

export function pickerFilteredEntries(overlay) {
  let entries = overlay.entries || [];
  // Filter toggles (Ctrl+F free-only, Ctrl+B favorites-only) combine with search.
  if (overlay.favoritesOnly && overlay.freeOnly) entries = entries.filter((e) => e.kind !== 'auto' && e.favorite && e.free);
  else if (overlay.favoritesOnly) entries = entries.filter((e) => e.kind !== 'auto' && e.favorite);
  else if (overlay.freeOnly) entries = entries.filter((e) => e.kind === 'auto' || e.free);
  const q = String(overlay.query || '').trim().toLowerCase();
  if (!q) return entries;
  const tokens = q.split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    if (e.kind === 'auto') return tokens.every((t) => 'auto best available free model automatic failover'.includes(t));
    const healthWords = e.health?.status === 'limited' ? 'limited rate-limited recently' : e.health?.status === 'failed' || e.health?.status === 'degraded' ? 'failed unavailable recently' : e.health?.status === 'ok' ? 'ready working' : '';
    const hay = `${e.spec} ${e.provider?.name || ''} ${e.provider?.id || ''} ${e.model?.name || ''} ${(e.model?.tags || []).join(' ')} ${e.free ? 'free' : ''} ${e.favorite ? 'favorite pinned' : ''} ${healthWords} ${e.configured ? 'connected' : 'needs key not connected'}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

export function buildPickerRows(overlay) {
  const filtered = pickerFilteredEntries(overlay);
  const rows = [];
  let lastGroup = null;
  filtered.forEach((entry, idx) => {
    if (entry.kind === 'auto') {
      rows.push({ kind: 'entry', entry, entryIndex: idx });
      lastGroup = null;
      return;
    }
    // Entries built by TuiApp carry a group; fall back to free/configured
    // flags for hand-built entries (tests, future callers).
    const group = entry.group || (entry.free ? (entry.configured ? 'free_ready' : 'free_locked') : entry.configured ? 'other_connected' : 'other_locked');
    if (group !== lastGroup) {
      rows.push({ kind: 'header', text: PICKER_GROUP_HEADERS[group] || (entry.configured ? 'Connected' : 'Not connected · Enter to set up') });
      lastGroup = group;
    }
    rows.push({ kind: 'entry', entry, entryIndex: idx });
  });
  const selectedRow = rows.findIndex((r) => r.kind === 'entry' && r.entryIndex === Math.max(0, Math.min(filtered.length - 1, overlay.index || 0)));
  return { rows, filtered, selectedRow };
}

function renderModelOverlay(state, overlay, { width, height, P, theme, glyphs, now }) {
  const modalW = Math.max(48, Math.min(width - 4, 94));
  const innerW = modalW - 4;
  const { rows, filtered, selectedRow } = buildPickerRows(overlay);
  const statusLines = [];
  if (overlay.refreshing) statusLines.push(`${P.fg(theme.accent, spinnerGlyph(glyphs, now))} ${P.fg(theme.textFaint, 'Refreshing live catalogs…')}`);
  if (overlay.error) statusLines.push(P.fg(theme.yellow, '! ' + truncate(sanitizeTerminal(overlay.error), innerW - 2)));
  // Keep room for one hint line + optional status lines.
  const maxList = Math.max(3, height - 3 - statusLines.length);
  let shown = rows;
  let start = 0;
  if (rows.length > maxList) {
    start = Math.max(0, Math.min(rows.length - maxList, (selectedRow < 0 ? 0 : selectedRow) - maxList + 1));
    shown = rows.slice(start, start + maxList);
  }
  const listLines = [];
  if (!shown.length) {
    const filterActive = Boolean(overlay.freeOnly || overlay.favoritesOnly);
    let empty = 'No models available yet. Connect a provider with /login or start Ollama.';
    if (overlay.query) empty = `No models match "${sanitizeTerminal(overlay.query)}"${filterActive ? ' with the current filters' : ''}.`;
    else if (overlay.freeOnly && overlay.favoritesOnly) empty = 'No models match both filters (free + favorites). Press Ctrl+F or Ctrl+B to relax them.';
    else if (overlay.favoritesOnly) empty = 'No favorite models yet — press Ctrl+B to leave favorites, then Ctrl+T on a model to pin it.';
    else if (overlay.freeOnly) empty = 'No free models match the current filters.';
    listLines.push(P.fg(theme.textFaint, truncate(empty, innerW)));
  }
  for (const row of shown) {
    if (row.kind === 'header') {
      const label = `── ${row.text} `;
      listLines.push(P.fg(theme.textFaint, (label + glyphs.h.repeat(Math.max(0, innerW - label.length))).slice(0, innerW)));
      continue;
    }
    const e = row.entry;
    const selected = row.entryIndex === Math.max(0, Math.min(filtered.length - 1, overlay.index || 0));
    const isAuto = e.kind === 'auto';
    const healthStatus = e.health?.status || 'unknown';
    const limited = healthStatus === 'limited';
    const failed = healthStatus === 'failed' || healthStatus === 'degraded';
    // Gutter: selection pointer > favorite star > health warning.
    let gutter = ' ';
    if (selected) gutter = P.fg(theme.accent, glyphs.pointer);
    else if (!isAuto && e.favorite) gutter = P.fg(theme.accentHi, '★');
    else if (limited || failed) gutter = P.fg(theme.yellow, '!');
    const ptr = gutter + ' ';
    const spec = isAuto ? 'auto' : e.spec;
    const badge = isAuto ? { text: 'AUTO', color: theme.accent } : modelBadge(e.provider, e.model);
    const ctx = isAuto ? 'best' : e.model?.context ? formatTokens(e.model.context) : '—';
    const configured = isAuto ? true : Boolean(e.configured);
    let desc = isAuto ? 'best available free model · automatic failover' : sanitizeTerminal(e.model?.name || '');
    // Prepend status notes so they survive truncation; order: needs key, health, rank.
    if (!isAuto) {
      const notes = [];
      if (!configured) notes.push('needs key');
      if (limited) notes.push('rate-limited recently');
      else if (failed) notes.push('failed recently');
      if (e.provider?.id === 'openrouter' && e.model?.id === 'openrouter/free') notes.push('fallback router');
      else if (e.model?.recommended && configured) notes.push('recommended');
      if (notes.length) desc = notes.join(' · ') + ' · ' + desc;
    }
    const showCtx = innerW >= 68;
    const badgeW = 9;
    const ctxW = 7;
    const specW = Math.max(16, Math.min(44, Math.floor(innerW * 0.46)));
    const fixed = 2 + specW + 2 + badgeW + 2 + (showCtx ? ctxW + 2 : 0);
    const descW = Math.max(0, innerW - fixed);
    const specStyled = P.fg(selected ? theme.accentHi : configured ? theme.text : theme.textDim, truncate(spec, specW).padEnd(specW), { bold: selected });
    const badgeStyled = P.fg(configured || selected ? badge.color : theme.textFaint, badge.text.padEnd(badgeW));
    const ctxStyled = showCtx ? P.fg(theme.textFaint, ctx.padStart(ctxW)) + '  ' : '';
    const descStyled = descW >= 10 ? P.fg(selected ? theme.text : limited || failed ? theme.yellow : configured ? theme.textDim : theme.textFaint, truncate(desc, descW)) : '';
    listLines.push(ptr + specStyled + '  ' + badgeStyled + '  ' + ctxStyled + descStyled);
  }
  const selEntry = filtered[Math.max(0, Math.min(filtered.length - 1, overlay.index || 0))];
  const actionHint = selEntry && selEntry.kind !== 'auto' && !selEntry.configured ? 'Enter connect' : 'Enter select';
  const hintText = `${filtered.length} model${filtered.length === 1 ? '' : 's'} · ↑↓ · ${actionHint} · Ctrl+F free · Ctrl+B ★ · Ctrl+T pin · Ctrl+R · Esc`;
  const hint = P.fg(theme.textFaint, truncate(hintText, innerW));
  const filterBits = [];
  if (overlay.freeOnly) filterBits.push('free');
  if (overlay.favoritesOnly) filterBits.push('★ only');
  const filterPrefix = filterBits.length ? `[${filterBits.join(' + ')}] ` : '';
  const searchText = overlay.query ? 'search: ' + sanitizeTerminal(overlay.query) : 'type to search';
  const right = (overlay.query || filterBits.length ? P.fg(theme.accent, filterPrefix + searchText) : P.fg(theme.textFaint, searchText)) + (P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏'));
  const lines = [...listLines, hint, ...statusLines];
  return boxModal({ width: modalW, title: 'Models', rightText: right, lines, P, theme, glyphs, borderColor: theme.accent });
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
      const name = P.fg(selected ? theme.accentHi : p.state === 'connected' ? theme.text : theme.textDim, p.name.padEnd(nameW), { bold: selected });
      const tier = P.fg(p.state === 'connected' ? theme.green : theme.textFaint, truncate(p.state === 'connected' ? `connected · ${p.sourceLabel}` : p.tierLabel, Math.max(8, innerW - 2 - nameW - 3)));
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
  lines.push(P.fg(theme.textFaint, label + (overlay.stage === 'key' ? ' (hidden)' : '')));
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
  row('Alt+S', 'Browse and search saved sessions');
  row('F1', 'Open this help screen');
  row('Ctrl+R', 'Search prompt history (reverse-i-search)');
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
      const title = P.fg(selected ? theme.accentHi : theme.text, truncate(sanitizeTerminal(s.title || 'Untitled'), titleW).padEnd(titleW), { bold: selected });
      const when = P.fg(theme.textFaint, relativeTime(s.updatedAt).padStart(whenW));
      const msgs = P.fg(theme.textFaint, `${s.messageCount} msg`.padEnd(msgW));
      const model = P.fg(theme.textFaint, truncate(s.model || 'auto', modelW));
      lines.push(`${ptr}${title}  ${when}  ${msgs}  ${model}`);
    });
  }
  lines.push('');
  lines.push(P.fg(theme.textFaint, '↑↓ move · type to search · Enter resume · Esc close'));
  const searchRight = overlay.query
    ? P.fg(theme.accent, `search: ${sanitizeTerminal(overlay.query)}`) + (P.level > 0 ? P.style(' ', { inverse: true }) : P.fg(theme.accent, '▏'))
    : P.fg(theme.textFaint, 'type to search') + (P.level > 0 ? P.style(' ', { inverse: true }) : '');
  const right = list.length ? `${Math.min(list.length, (overlay.index || 0) + 1)}/${list.length}  ` + searchRight : searchRight;
  return boxModal({ width: modalW, title: 'Resume a session', rightText: right, lines, P, theme, glyphs, borderColor: theme.accent });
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
    case 'sessions':
      return renderSessionsOverlay(state, overlay, opts);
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
  const composer = computeComposer(state, contentW, P, theme, glyphs);
  const historyLines = state.historySearch ? renderHistorySearch(state, contentW, P, theme, glyphs, height - composer.height - 3) : [];
  const bodyH = Math.max(1, height - 1 - 1 - composer.height - historyLines.length);

  // Base body.
  let base = [];
  state.maxScroll = 0;
  const hasItems = (state.items && state.items.length > 0) || state.compacting;
  if (!hasItems) {
    if (!state.overlay) {
      const homeLines = renderHome(state, contentW, bodyH, { P, theme, glyphs });
      base = homeLines.map((l) => (l ? ' '.repeat(marginL) + l : ''));
    }
  } else {
    const all = renderTranscript(state, contentW, { P, theme, glyphs, now });
    let start;
    const maxScroll = Math.max(0, all.length - bodyH);
    state.maxScroll = maxScroll;
    state.scroll = Math.max(0, Math.min(maxScroll, state.scroll || 0));
    if (all.length <= bodyH) start = 0;
    else start = Math.max(0, all.length - bodyH - state.scroll);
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
  lines.push(...compLines);
  lines.push(fit(footer, width));
  // Guarantee exact height.
  while (lines.length < height) lines.push(' '.repeat(width));
  return lines.slice(0, height).join('\r\n');
}

export { fit, wrapStyled, shortPath, getGlyphs };
