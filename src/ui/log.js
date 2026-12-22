import { createPainter, detectColorLevel, padAnsi, stringWidth, wrapAnsi } from '../util/ansi.js';
import { THEME, getGlyphs } from './theme.js';
import { renderLogo, gradientText } from './logo.js';

/** Console UI helper for non-TUI commands and one-shot runs. */
export function createLogUi({ stdout = process.stdout, stderr = process.stderr, color = null, ascii = false } = {}) {
  const outLevel = color === false ? 0 : color === true ? 3 : detectColorLevel(stdout);
  const errLevel = color === false ? 0 : color === true ? 3 : detectColorLevel(stderr);
  const P = createPainter(outLevel);
  const E = createPainter(errLevel);
  const glyphs = getGlyphs({ ui: { ascii } });
  return {
    P,
    E,
    outLevel,
    errLevel,
    glyphs,
    stdout,
    stderr,
    theme: THEME,
    out: (s = '') => stdout.write(s + '\n'),
    err: (s = '') => stderr.write(s + '\n'),
    logo: () => renderLogo(P, { ascii }),
    gradient: (text, opts) => gradientText(text, P, opts),
    width: () => Math.max(60, Math.min(stdout.columns || 100, 120)),
  };
}

export function wraps(text, width) {
  return wrapAnsi(String(text ?? ''), width);
}

/** Rounded box around already-styled or plain lines. `lines` are strings. */
export function renderBox(ui, lines, { width = null, title = null, border = THEME.accent, P = ui.P, padding = 1, maxWidth = null } = {}) {
  const content = lines.flatMap((l) => (typeof l === 'string' ? l.split('\n') : [String(l)]));
  const natural = Math.max(stringWidth(title || '') + 4, ...content.map((l) => stringWidth(l))) + padding * 2 + 2;
  let w = width || natural;
  if (maxWidth) w = Math.min(w, maxWidth);
  const inner = w - 2 - padding * 2;
  const g = ui.glyphs;
  const out = [];
  const b = (s) => P.fg(border, s);
  if (title) {
    const t = P.fg(border, g.h.repeat(2)) + ' ' + P.fg(THEME.accentHi, title) + ' ' + P.fg(border, g.h.repeat(Math.max(0, w - 2 - 2 - 1 - stringWidth(title) - 1)));
    out.push(b(g.tl) + t + b(g.tr));
  } else {
    out.push(b(g.tl + g.h.repeat(Math.max(0, w - 2)) + g.tr));
  }
  for (const line of content) {
    const wrapped = wrapAnsi(line, Math.max(10, inner));
    for (const row of wrapped) {
      out.push(b(g.v) + ' '.repeat(padding) + padAnsi(row, inner, 'left') + ' '.repeat(padding) + b(g.v));
    }
  }
  out.push(b(g.bl + g.h.repeat(Math.max(0, w - 2)) + g.br));
  return out;
}

/** Format a simple two/three-column table with ANSI-aware padding. */
export function renderColumns(rows, { gap = 2, widths = null } = {}) {
  if (!rows.length) return [];
  const cols = Math.max(...rows.map((r) => r.length));
  const w = widths || Array.from({ length: cols }, (_, c) => Math.max(...rows.map((r) => stringWidth(r[c] ?? ''))));
  return rows.map((r) => {
    const parts = [];
    for (let c = 0; c < cols; c++) {
      const cell = r[c] ?? '';
      parts.push(c === cols - 1 ? cell : padAnsi(cell, w[c], 'left'));
    }
    return parts.join(' '.repeat(gap)).replace(/\s+$/, '');
  });
}

export function mark(ui, ok, text, P = ui.P) {
  const sym = ok ? ui.glyphs.check : ui.glyphs.cross;
  return P.fg(ok ? THEME.green : THEME.red, sym) + ' ' + text;
}
