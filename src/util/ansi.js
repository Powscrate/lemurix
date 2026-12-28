// Small ANSI toolkit: truecolor / 256-color / 16-color painters, visible-width
// measurement that understands wide characters, and an ANSI-aware word wrapper.

const ESC_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
// eslint-disable-next-line no-control-regex
const ESC_SPLIT_RE = /(\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_]))/g;

export function stripAnsi(s) {
  return String(s).replace(ESC_RE, '');
}

/** Remove terminal control sequences from untrusted text (model output, files, commands). */
export function sanitizeTerminal(s) {
  return String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function isZeroWidth(cp) {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x0483 && cp <= 0x0489) ||
    (cp >= 0x0591 && cp <= 0x05bd) ||
    (cp >= 0x0610 && cp <= 0x061a) ||
    (cp >= 0x064b && cp <= 0x065f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0x200e ||
    cp === 0x200f ||
    cp === 0x2060 ||
    cp === 0xfeff
  );
}

function isWide(cp) {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x303e) ||
      (cp >= 0x3040 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f000 && cp <= 0x1f0ff) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

export function charWidth(cp) {
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (isZeroWidth(cp)) return 0;
  return isWide(cp) ? 2 : 1;
}

/** Visible width of a string (ANSI escapes count as zero). */
export function stringWidth(s) {
  let w = 0;
  for (const ch of stripAnsi(s)) w += charWidth(ch.codePointAt(0));
  return w;
}

/** Truncate an ANSI-styled string to a visible width without breaking escapes. */
export function truncateAnsi(s, maxWidth, ellipsis = '…') {
  if (maxWidth <= 0) return '';
  if (stringWidth(s) <= maxWidth) return s;
  const ellW = stringWidth(ellipsis);
  const limit = Math.max(0, maxWidth - ellW);
  let out = '';
  let w = 0;
  let hadStyle = false;
  for (const part of String(s).split(ESC_SPLIT_RE)) {
    if (!part) continue;
    if (part.startsWith('\x1b')) {
      out += part;
      hadStyle = true;
      continue;
    }
    for (const ch of part) {
      const cw = charWidth(ch.codePointAt(0));
      if (w + cw > limit) {
        if (hadStyle) out += '\x1b[0m';
        return out + ellipsis;
      }
      out += ch;
      w += cw;
    }
  }
  if (hadStyle) out += '\x1b[0m';
  return out + ellipsis;
}

/**
 * Plain-text slice of an ANSI-styled line by visible columns [start, end).
 * Used to extract mouse-selected text from rendered frames.
 */
export function sliceAnsiText(s, start, end) {
  const from = Math.max(0, Math.floor(start) || 0);
  const to = end === Infinity ? Infinity : Math.max(from, Math.floor(end) || 0);
  let out = '';
  let col = 0;
  for (const part of String(s).split(ESC_SPLIT_RE)) {
    if (!part || part.startsWith('\x1b')) continue;
    for (const ch of part) {
      const cw = charWidth(ch.codePointAt(0));
      const cellStart = col;
      col += cw;
      if (cw === 0) continue;
      if (cellStart + cw > from && cellStart < to) out += ch;
    }
  }
  return out;
}

/**
 * Apply a background escape to visible columns [start, end) of an
 * ANSI-styled line, restoring the previously active background afterwards.
 * Used for mouse-selection highlighting in rendered frames.
 */
export function applyAnsiBg(s, start, end, bgSeq) {
  if (!bgSeq || !(end > start)) return s;
  const from = Math.max(0, Math.floor(start) || 0);
  const to = Math.floor(end) || 0;
  let out = '';
  let col = 0;
  let inRange = false;
  let activeBg = '';
  const track = (seq) => {
    if (/^\x1b\[0?m$/.test(seq) || /(^|;)0m$/.test(seq) && seq.startsWith('\x1b[0')) activeBg = '';
    if (/\x1b\[49m$/.test(seq)) activeBg = '';
    if (/\x1b\[48;/.test(seq)) activeBg = seq;
    if (seq === '\x1b[0m') activeBg = '';
  };
  for (const part of String(s).split(ESC_SPLIT_RE)) {
    if (!part) continue;
    if (part.startsWith('\x1b')) {
      out += part;
      track(part);
      continue;
    }
    for (const ch of part) {
      const cw = charWidth(ch.codePointAt(0));
      const cellIn = cw > 0 && col + cw > from && col < to;
      if (cellIn && !inRange) {
        out += bgSeq;
        inRange = true;
      } else if (!cellIn && inRange) {
        out += '\x1b[49m' + activeBg;
        inRange = false;
      }
      out += ch;
      col += cw;
    }
  }
  if (inRange) out += '\x1b[49m' + activeBg;
  return out;
}

export function padAnsi(s, width, align = 'left', fill = ' ') {
  const w = stringWidth(s);
  if (w >= width) return s;
  const pad = width - w;
  if (align === 'right') return fill.repeat(pad) + s;
  if (align === 'center') {
    const left = Math.floor(pad / 2);
    return fill.repeat(left) + s + fill.repeat(pad - left);
  }
  return s + fill.repeat(pad);
}

/**
 * Wrap an ANSI-styled string to a visible width. Preserves SGR styles across
 * line breaks and prefers breaking at spaces; long words are hard-broken.
 */
export function wrapAnsi(text, width, { hard = true } = {}) {
  if (width <= 0) return [String(text)];
  const out = [];
  for (const rawPara of String(text ?? '').replace(/\t/g, '    ').split('\n')) {
    wrapParagraph(rawPara, width, out, hard);
  }
  return out.length ? out : [''];
}

function wrapParagraph(str, width, out, hard) {
  if (str === '') {
    out.push('');
    return;
  }
  // Tokenize into SGR sequences and visible characters.
  const tokens = [];
  for (const part of str.split(ESC_SPLIT_RE)) {
    if (!part) continue;
    if (part.startsWith('\x1b')) {
      tokens.push({ sgr: part });
    } else {
      for (const ch of part) {
        const cp = ch.codePointAt(0);
        tokens.push({ ch, w: charWidth(cp), space: ch === ' ' });
      }
    }
  }

  let i = 0;
  let active = '';
  let guard = 0;
  while (i < tokens.length && guard++ < 1_000_000) {
    // Start a new visual line. Skip leading spaces (but consume SGR).
    let lineStartActive = active;
    let line = [];
    let lineWidth = 0;
    let lastSpaceIdx = -1; // index in `line`
    let j = i;

    while (j < tokens.length) {
      const tok = tokens[j];
      if (tok.sgr) {
        line.push(tok);
        j++;
        continue;
      }
      if (tok.w === 0) {
        line.push(tok);
        j++;
        continue;
      }
      if (lineWidth + tok.w > width && lineWidth > 0) break;
      if (lineWidth === 0 && tok.space) {
        // Drop leading spaces on wrapped lines.
        j++;
        continue;
      }
      line.push(tok);
      lineWidth += tok.w;
      if (tok.space) lastSpaceIdx = line.length - 1;
      j++;
    }

    if (j >= tokens.length) {
      // Last chunk: emit whatever is left.
      out.push(finalizeLine(line, lineStartActive, activeFrom(lineStartActive, line)));
      active = activeFrom(lineStartActive, line);
      i = tokens.length;
      break;
    }

    const nextIsSpace = Boolean(tokens[j] && tokens[j].space && !tokens[j].sgr);
    if (nextIsSpace) {
      // The line is full and the next token is a space: end the line cleanly
      // and drop the overflowing space instead of breaking earlier words.
      const endActive = activeFrom(lineStartActive, line);
      out.push(finalizeLine(trimTrailingSpaces(line), lineStartActive, endActive));
      active = endActive;
      i = j + 1;
      continue;
    }

    if (lastSpaceIdx >= 0) {
      // Break at the last space that fit on this line.
      const before = line.slice(0, lastSpaceIdx);
      const rest = line.slice(lastSpaceIdx + 1);
      const endActive = activeFrom(lineStartActive, before);
      out.push(finalizeLine(trimTrailingSpaces(before), lineStartActive, endActive));
      active = activeFrom(endActive, rest);
      // Continue from the tokens in `rest` (their SGR state included).
      // We re-inject them at the front of the remaining stream.
      tokens.splice(0, j, ...rest);
      i = 0;
      continue;
    }

    if (!hard && lineWidth === 0) {
      // Cannot make progress; emit one token.
      const tok = tokens[j];
      out.push(finalizeLine([tok], lineStartActive, activeFrom(lineStartActive, [tok])));
      active = activeFrom(lineStartActive, [tok]);
      i = j + 1;
      continue;
    }

    const endActive = activeFrom(lineStartActive, line);
    out.push(finalizeLine(trimTrailingSpaces(line), lineStartActive, endActive));
    active = endActive;
    i = j;
  }
}

function activeFrom(startActive, tokens) {
  let a = startActive;
  for (const t of tokens) {
    if (!t.sgr) continue;
    if (t.sgr === '\x1b[0m' || t.sgr === '\x1b[m') a = '';
    else a += t.sgr;
  }
  return a;
}

function trimTrailingSpaces(tokens) {
  let end = tokens.length;
  while (end > 0 && tokens[end - 1].space) end--;
  return tokens.slice(0, end);
}

function finalizeLine(tokens, startActive, endActive) {
  let body = '';
  for (const t of tokens) body += t.sgr || t.ch;
  const open = startActive || '';
  const close = endActive && endActive !== '\x1b[0m' ? '\x1b[0m' : '';
  return open + body + close;
}

// ---------------------------------------------------------------------------
// Painter
// ---------------------------------------------------------------------------

const BASIC = [
  [0, 0, 0, 30],
  [205, 49, 49, 31],
  [13, 188, 121, 32],
  [229, 229, 16, 33],
  [36, 114, 200, 34],
  [188, 63, 188, 35],
  [17, 168, 205, 36],
  [229, 229, 229, 37],
  [102, 102, 102, 90],
  [241, 76, 76, 91],
  [35, 209, 139, 92],
  [245, 245, 67, 93],
  [59, 142, 234, 94],
  [214, 112, 214, 95],
  [41, 184, 219, 96],
  [255, 255, 255, 97],
];

export function hexToRgb(hex) {
  if (Array.isArray(hex)) return hex;
  let h = String(hex || '').replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return [255, 255, 255];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbTo256([r, g, b]) {
  // Prefer the grayscale ramp when the color is nearly neutral.
  if (Math.abs(r - g) < 8 && Math.abs(g - b) < 8) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    const gray = Math.round(((r - 8) / 247) * 24) + 232;
    return gray;
  }
  const q = (v) => Math.round((v / 255) * 5);
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

function rgbToBasic([r, g, b], bg) {
  let best = BASIC[0];
  let bestD = Infinity;
  for (const c of BASIC) {
    const d = (c[0] - r) ** 2 * 0.3 + (c[1] - g) ** 2 * 0.59 + (c[2] - b) ** 2 * 0.11;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best[3] + (bg ? 10 : 0);
}

export function detectColorLevel(stream = process.stdout, env = process.env) {
  if (env.NO_COLOR !== undefined) return 0;
  if (env.FORCE_COLOR === '0') return 0;
  if (env.FORCE_COLOR === '3') return 3;
  if (env.FORCE_COLOR === '2') return 2;
  if (env.FORCE_COLOR === '1') return 1;
  const term = env.TERM || '';
  const truecolor = /truecolor|24bit/i.test(env.COLORTERM || '');
  const isTty = Boolean(stream?.isTTY);
  if (!isTty && env.FORCE_COLOR === undefined) return 0;
  if (term === 'dumb') return 0;
  if (truecolor) return 3;
  if (/256color/i.test(term)) return 2;
  return 1;
}

export function createPainter(level = 3) {
  const lvl = Number(level) || 0;

  function sgrFor(hex, bg = false) {
    if (lvl >= 3) {
      const [r, g, b] = hexToRgb(hex);
      return `${bg ? 48 : 38};2;${r};${g};${b}`;
    }
    if (lvl === 2) return `${bg ? 48 : 38};5;${rgbTo256(hexToRgb(hex))}`;
    if (lvl === 1) return String(rgbToBasic(hexToRgb(hex), bg));
    return '';
  }

  function style(text, spec = {}) {
    const str = text === undefined || text === null ? '' : String(text);
    if (lvl === 0 || !spec) return lvl === 0 ? stripAnsi(str) : str;
    const codes = [];
    if (spec.bold) codes.push('1');
    if (spec.dim) codes.push('2');
    if (spec.italic) codes.push('3');
    if (spec.underline) codes.push('4');
    if (spec.inverse) codes.push('7');
    if (spec.strike) codes.push('9');
    if (spec.fg) codes.push(sgrFor(spec.fg, false));
    if (spec.bg) codes.push(sgrFor(spec.bg, true));
    const valid = codes.filter(Boolean);
    if (!valid.length) return str;
    return `\x1b[${valid.join(';')}m${str}\x1b[0m`;
  }

  return {
    level: lvl,
    style,
    fg: (hex, text, mods = {}) => style(text, { ...mods, fg: hex }),
    bg: (hex, text, mods = {}) => style(text, { ...mods, bg: hex }),
    bold: (text) => style(text, { bold: true }),
    dim: (text) => style(text, { dim: true }),
    strip: stripAnsi,
    width: stringWidth,
    truncate: truncateAnsi,
    pad: padAnsi,
    wrap: wrapAnsi,
  };
}

/** Remove all SGR/escape sequences so text is safe for non-ANSI output. */
export function plain(s) {
  return stripAnsi(s);
}
