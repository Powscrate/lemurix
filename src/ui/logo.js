import { GRADIENT } from './theme.js';
import { hexToRgb } from '../util/ansi.js';

export const LOGO_LINES = [
  '  ███████╗██╗   ██╗███████╗███████╗',
  '  ██╔════╝██║   ██║██╔════╝██╔════╝',
  '  █████╗  ██║   ██║███████╗█████╗  ',
  '  ██╔══╝  ██║   ██║╚════██║██╔══╝  ',
  '  ██║     ╚██████╔╝███████║███████╗',
  '  ╚═╝      ╚═════╝ ╚══════╝╚══════╝',
];

export const LOGO_ASCII = [
  '  +------+ +------+ +------+ +------+',
  '  |  F   | |  U   | |  S   | |  E   |',
  '  +------+ +------+ +------+ +------+',
  '     FUSE CODE - every free model, one agent',
];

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
    const rgb = gradientColorAt((x + offset) / total, palette);
    if (ch === ' ' || ch === '\n') out += ch;
    else out += P.style(ch, { fg: rgb, bold });
    x += 1;
  }
  return out;
}

/** Return the big "FUSE" wordmark as ANSI lines. */
export function renderLogo(P, { ascii = false, palette = GRADIENT } = {}) {
  if (ascii) {
    return LOGO_ASCII.map((line, row) => (row === 3 ? gradientText(line, P, { bold: true, palette }) : gradientText(line, P, { bold: true, palette })));
  }
  const maxW = Math.max(...LOGO_LINES.map((l) => [...l].length));
  return LOGO_LINES.map((line, row) => {
    let out = '';
    let x = 0;
    for (const ch of line) {
      if (ch === ' ') out += ch;
      else {
        // Diagonal gradient: shifts slightly per row, wraps softly.
        const t = ((x / maxW) * 0.85 + (row / LOGO_LINES.length) * 0.25) % 1;
        const rgb = gradientColorAt(t, palette);
        out += P.style(ch, { fg: rgb, bold: true });
      }
      x += 1;
    }
    return out;
  });
}

export const LOGO_WIDTH = 38;
