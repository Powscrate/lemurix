import { GRADIENT } from './theme.js';
import { hexToRgb } from '../util/ansi.js';

// 5x6 pixel letters, one column of spacing between letters. Seven letters fit
// in 41 columns, so the wordmark still fits comfortably on an 80-col terminal.
const PIXEL_FONT = {
  L: ['█    ', '█    ', '█    ', '█    ', '█    ', '█████'],
  E: ['█████', '█    ', '████ ', '█    ', '█    ', '█████'],
  M: ['█   █', '██ ██', '█ █ █', '█   █', '█   █', '█   █'],
  U: ['█   █', '█   █', '█   █', '█   █', '█   █', ' ███ '],
  R: ['████ ', '█   █', '█   █', '████ ', '█  █ ', '█   █'],
  I: ['█████', '  █  ', '  █  ', '  █  ', '  █  ', '█████'],
  X: ['█   █', '█   █', ' █ █ ', '  █  ', ' █ █ ', '█   █'],
};

function buildWordmark(word) {
  const rows = Math.max(...[...word].map((ch) => PIXEL_FONT[ch]?.length || 0));
  const lines = [];
  for (let r = 0; r < rows; r++) {
    lines.push('  ' + [...word].map((ch) => PIXEL_FONT[ch]?.[r] || '     ').join(' '));
  }
  return lines;
}

export const LOGO_LINES = buildWordmark('LEMURIX');

export const LOGO_ASCII = [
  '  +---------------------------------------+',
  '  |   L E M U R I X   ·   free AI agent   |',
  '  +---------------------------------------+',
];

export const LOGO_WIDTH = Math.max(...LOGO_LINES.map((l) => [...l].length));

function lerp(a, b, t) {
  return Math.round(a + (b - a) * t);
}

export function gradientColorAt(t, palette = GRADIENT) {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (palette.length - 1);
  const idx = Math.min(palette.length - 2, Math.floor(scaled));
  const local = scaled - idx;
  const a = hexToRgb(palette[idx]);
  const b = hexToRgb(palette[idx + 1]);
  return [lerp(a[0], b[0], local), lerp(a[1], b[1], local), lerp(a[2], b[2], local)];
}

/** Color a single-line string across the brand gradient. */
export function gradientText(text, P, { bold = true, palette = GRADIENT, offset = 0, span = null } = {}) {
  const str = String(text ?? '');
  if (P.level === 0) return str;
  const total = Math.max(1, span ?? [...str].length);
  let out = '';
  let x = 0;
  for (const ch of str) {
    const rgb = gradientColorAt(((x + offset) / total) % 1, palette);
    if (ch === ' ' || ch === '\n') out += ch;
    else out += P.style(ch, { fg: rgb, bold });
    x += 1;
  }
  return out;
}

/** Return the big "LEMURIX" wordmark as ANSI lines. `offset` shifts the
 *  amber spectrum across the letters (used for the entrance sheen sweep). */
export function renderLogo(P, { ascii = false, palette = GRADIENT, offset = 0 } = {}) {
  if (ascii) {
    return LOGO_ASCII.map((line) => gradientText(line, P, { bold: true, palette, span: LOGO_WIDTH, offset }));
  }
  const maxW = LOGO_WIDTH;
  return LOGO_LINES.map((line, row) => {
    let out = '';
    let x = 0;
    for (const ch of line) {
      if (ch === ' ' || ch === '\u00a0') out += ch;
      else {
        // Diagonal gradient: shifts slightly per row, wraps softly.
        const t = ((x / maxW) * 0.85 + (row / LOGO_LINES.length) * 0.25 + offset) % 1;
        const rgb = gradientColorAt(t, palette);
        out += P.style(ch, { fg: rgb, bold: true });
      }
      x += 1;
    }
    return out;
  });
}
