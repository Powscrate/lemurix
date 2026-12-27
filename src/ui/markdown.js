import { THEME, GLYPHS } from './theme.js';
import { highlightCodeLine } from './highlight.js';
import { padAnsi, sanitizeTerminal, stringWidth, truncateAnsi, wrapAnsi } from '../util/ansi.js';

function styleKey(s) {
  return [s.bold ? 1 : 0, s.italic ? 1 : 0, s.strike ? 1 : 0, s.code ? 1 : 0, s.link ? 1 : 0, s.dim ? 1 : 0, s.fg || '', s.headingLevel || 0].join('|');
}

/** Parse inline markdown into styled segments (no ANSI yet). */
export function parseInline(text, base = {}) {
  const out = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      out.push({ text: buf, style: base });
      buf = '';
    }
  };
  const src = String(text ?? '');
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}\[\]()#+\-.!~>|]/.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (src[i + ticks] === '`') ticks++;
      const marker = '`'.repeat(ticks);
      const close = src.indexOf(marker, i + ticks);
      if (close !== -1) {
        flush();
        out.push({ text: src.slice(i + ticks, close).replace(/^ (.+) $/, '$1'), style: { ...base, code: true } });
        i = close + ticks;
        continue;
      }
      buf += ch;
      i++;
      continue;
    }
    if (ch === '*' || ch === '_') {
      const double = src[i + 1] === ch;
      const marker = double ? ch + ch : ch;
      const next = src[i + marker.length] || '';
      const prev = i > 0 ? src[i - 1] : ' ';
      const intrawordUnderscore = ch === '_' && /\w/.test(prev) && /\w/.test(next);
      if (!intrawordUnderscore && next && !/\s/.test(next)) {
        let search = i + marker.length;
        let close = -1;
        while ((close = src.indexOf(marker, search)) !== -1) {
          if (src[close - 1] !== '\\' && close > i + marker.length) {
            if (!double && src[close + 1] === ch) {
              search = close + 1;
              continue;
            }
            if (!double && ch === '_' && /\w/.test(src[close + 1] || '')) {
              search = close + 1;
              continue;
            }
            break;
          }
          search = close + marker.length;
        }
        if (close !== -1) {
          flush();
          const inner = src.slice(i + marker.length, close);
          out.push(...parseInline(inner, { ...base, ...(double ? { bold: true } : { italic: true }) }));
          i = close + marker.length;
          continue;
        }
      }
      buf += ch;
      i++;
      continue;
    }
    if (ch === '~' && src[i + 1] === '~') {
      const close = src.indexOf('~~', i + 2);
      if (close !== -1 && close > i + 2) {
        flush();
        out.push(...parseInline(src.slice(i + 2, close), { ...base, strike: true }));
        i = close + 2;
        continue;
      }
    }
    if (ch === '[' || (ch === '!' && src[i + 1] === '[')) {
      const start = ch === '!' ? i + 1 : i;
      const m = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/.exec(src.slice(start));
      if (m) {
        flush();
        if (ch === '!') {
          out.push({ text: `[image: ${m[1]}]`, style: { ...base, fg: base.fg, italic: true } });
          i = start + m[0].length;
          continue;
        }
        out.push(...parseInline(m[1], { ...base, link: true }));
        const url = m[2];
        if (url !== m[1] && !url.startsWith('#')) out.push({ text: ` (${url})`, style: { ...base, dim: true, link: false } });
        i = start + m[0].length;
        continue;
      }
    }
    if (ch === '<') {
      const m = /^<(https?:\/\/[^>\s]+)>/.exec(src.slice(i));
      if (m) {
        flush();
        out.push({ text: m[1], style: { ...base, link: true } });
        i += m[0].length;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  // Merge adjacent segments with identical styles.
  const merged = [];
  for (const seg of out) {
    if (!seg.text) continue;
    const last = merged[merged.length - 1];
    if (last && styleKey(last.style) === styleKey(seg.style)) last.text += seg.text;
    else merged.push({ text: seg.text, style: seg.style });
  }
  return merged;
}

function styleSpec(style, theme) {
  const spec = {
    bold: style.bold,
    italic: style.italic,
    strike: style.strike,
    dim: style.dim,
  };
  if (style.code) {
    spec.fg = style.fg || theme.mdCode;
    spec.bg = theme.mdCodeBg;
    spec.bold = false;
    spec.italic = false;
  } else if (style.link) {
    spec.fg = theme.mdLink;
    spec.underline = true;
  } else {
    spec.fg = style.fg || theme.text;
  }
  return spec;
}

/** Convert inline markdown to an ANSI-styled string. */
export function renderInline(text, { P, theme = THEME, base = {} } = {}) {
  const segs = parseInline(text, base);
  let out = '';
  for (const seg of segs) {
    // Keep links visible even on NO_COLOR terminals.
    if (seg.style.link && P.level === 0) out += seg.text;
    else out += P.style(seg.text, styleSpec(seg.style, theme));
  }
  void GLYPHS;
  return out;
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Render Markdown to an array of ANSI-styled lines (no trailing reset issues).
 */
// Safety caps: a TUI transcript never needs more than this from one message,
// and a bug or pathological output must never be able to exhaust memory.
const MAX_MARKDOWN_LINES = 2500;
const MAX_MARKDOWN_CHARS = 200_000;

export function renderMarkdown(text, { width = 80, P, theme = THEME, glyphs = GLYPHS } = {}) {
  const W = Math.max(24, width || 80);
  const out = [];
  let src = sanitizeTerminal(text);
  let inputTruncated = false;
  if (src.length > MAX_MARKDOWN_CHARS) {
    src = src.slice(0, MAX_MARKDOWN_CHARS);
    inputTruncated = true;
  }
  const lines = src.split('\n');
  let i = 0;
  let outputTruncated = false;

  const pushBlank = () => {
    if (out.length && out[out.length - 1] !== '') out.push('');
  };
  const trimTrailingBlank = () => {
    while (out.length && out[out.length - 1] === '') out.pop();
  };
  const emitWrapped = (styled, firstPrefix, restPrefix = firstPrefix) => {
    const fw = stringWidth(firstPrefix);
    const rw = stringWidth(restPrefix);
    const avail = Math.max(12, W - Math.max(fw, rw));
    const wrapped = wrapAnsi(styled, avail);
    for (let idx = 0; idx < wrapped.length; idx++) {
      if (out.length >= MAX_MARKDOWN_LINES) {
        outputTruncated = true;
        break;
      }
      const row = wrapped[idx];
      const prefix = idx === 0 ? firstPrefix : restPrefix;
      out.push((row ? prefix + row : prefix.replace(/\s+$/, '')).replace(/\s+$/, (m) => (row ? m : '')));
    }
  };

  const renderCodeBlock = (lang, codeLines) => {
    if (out.length >= MAX_MARKDOWN_LINES) {
      outputTruncated = true;
      return;
    }
    const label = (lang || 'code').trim().slice(0, 24);
    const labelText = P.fg(theme.codeLang, label);
    const labelW = stringWidth(labelText);
    const dashCount = Math.max(0, W - 6 - labelW);
    const top = `  ${P.fg(theme.codeBorder, glyphs.tl + glyphs.h)} ${labelText} ${P.fg(theme.codeBorder, glyphs.h.repeat(dashCount))}`.trimEnd();
    out.push(top);
    const innerW = Math.max(10, W - 4);
    for (const raw of codeLines) {
      if (out.length >= MAX_MARKDOWN_LINES) {
        outputTruncated = true;
        return;
      }
      const highlighted = highlightCodeLine(raw, lang, P, theme);
      const wrapped = highlighted ? wrapAnsi(highlighted, innerW) : [''];
      for (const row of wrapped) {
        if (out.length >= MAX_MARKDOWN_LINES) {
          outputTruncated = true;
          return;
        }
        out.push(`  ${P.fg(theme.codeBorder, glyphs.v)}${row ? ' ' + row : ''}`);
      }
    }
    out.push(`  ${P.fg(theme.codeBorder, glyphs.bl + glyphs.h)}`);
  };

  const tryTable = (start) => {
    if (start + 1 >= lines.length) return null;
    const headLine = lines[start];
    const sepLine = lines[start + 1];
    if (!headLine.includes('|') || !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(sepLine)) return null;
    const header = splitTableRow(headLine);
    const sep = splitTableRow(sepLine);
    if (header.length < 2 || sep.length !== header.length) return null;
    const aligns = sep.map((c) => {
      const l = c.startsWith(':');
      const r = c.endsWith(':');
      return l && r ? 'center' : r ? 'right' : 'left';
    });
    const rows = [];
    let j = start + 2;
    while (j < lines.length && lines[j].trim() && lines[j].includes('|')) {
      rows.push(splitTableRow(lines[j]));
      j++;
    }
    const cols = header.length;
    const avail = W - 2 - 3 * (cols - 1);
    const widths = header.map((h, c) => Math.max(stringWidth(h), ...rows.map((r) => stringWidth(r[c] || '')), 3));
    // Shrink the widest columns until the table fits.
    let guard = 0;
    while (widths.reduce((a, b) => a + b, 0) > avail && guard++ < 2000) {
      let idx = 0;
      for (let k = 1; k < cols; k++) if (widths[k] > widths[idx]) idx = k;
      if (widths[idx] <= 4) break;
      widths[idx]--;
    }
    const cell = (text, c, headerStyle = false) => {
      const styled = renderInline(text || '', { P, theme, base: { fg: headerStyle ? theme.accentHi : theme.text, bold: headerStyle } });
      return padAnsi(truncateAnsi(styled, widths[c], '…'), widths[c], aligns[c]);
    };
    if (out.length + 2 >= MAX_MARKDOWN_LINES) {
      outputTruncated = true;
      return j;
    }
    out.push('  ' + header.map((h, c) => cell(h, c, true)).join(P.fg(theme.border, ' │ ')));
    out.push('  ' + widths.map((w) => P.fg(theme.border, glyphs.h.repeat(w))).join(P.fg(theme.border, '─┼─')));
    for (const r of rows) {
      if (out.length >= MAX_MARKDOWN_LINES) {
        outputTruncated = true;
        break;
      }
      out.push('  ' + widths.map((_, c) => cell(r[c] || '', c)).join(P.fg(theme.border, ' │ ')));
    }
    return j;
  };

  while (i < lines.length) {
    if (out.length >= MAX_MARKDOWN_LINES) {
      outputTruncated = true;
      break;
    }
    const line = lines[i];

    // Fenced code block
    const fence = /^\s*(```+|~~~+)\s*([\w.+#-]*)\s*$/.exec(line);
    if (fence) {
      trimTrailingBlank();
      if (out.length) pushBlank();
      const markerChar = fence[1][0];
      const markerLen = fence[1].length;
      const lang = fence[2] || '';
      const code = [];
      i++;
      while (i < lines.length) {
        const close = new RegExp(`^\\s*${markerChar === '`' ? '`' : '~'}{${markerLen},}\\s*$`).test(lines[i]);
        if (close) {
          i++;
          break;
        }
        code.push(lines[i]);
        i++;
      }
      renderCodeBlock(lang, code);
      pushBlank();
      continue;
    }

    if (!line.trim()) {
      pushBlank();
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      pushBlank();
      out.push('  ' + P.fg(theme.border, glyphs.h.repeat(Math.min(Math.max(10, W - 4), 48))));
      pushBlank();
      i++;
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      trimTrailingBlank();
      if (out.length) pushBlank();
      const level = heading[1].length;
      const fg = level === 1 ? theme.accentHi : level === 2 ? theme.text : level === 3 ? theme.accent3 : theme.textDim;
      const text = renderInline(heading[2], { P, theme, base: { fg, bold: true } });
      const wrapped = wrapAnsi(text, W);
      wrapped.forEach((row, idx) => {
        if (idx === 0 && level <= 2) out.push(P.fg(fg, idx === 0 ? '▌ ' : '  ') + row);
        else out.push('  ' + row);
      });
      pushBlank();
      i++;
      continue;
    }

    // Table
    const tableEnd = tryTable(i);
    if (tableEnd !== null) {
      pushBlank();
      i = tableEnd;
      pushBlank();
      continue;
    }

    // Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      pushBlank();
      const quoteLines = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      const styled = renderInline(quoteLines.join(' '), { P, theme, base: { fg: theme.mdQuote } });
      const bar = `  ${P.fg(theme.mdQuote, glyphs.v)} `;
      emitWrapped(styled, bar, bar);
      pushBlank();
      continue;
    }

    // Lists
    const list = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (list) {
      const level = Math.min(3, Math.floor(list[1].replace(/\t/g, '  ').length / 2));
      let marker = list[2];
      let content = list[3];
      let glyph = glyphs.bulletList;
      if (/^[-*+]$/.test(marker)) {
        const task = /^\[([ xX])\]\s+(.*)$/.exec(content);
        if (task) {
          glyph = task[1].toLowerCase() === 'x' ? glyphs.checkboxOn : glyphs.checkboxOff;
          content = task[2];
        } else glyph = glyphs.bulletList;
        marker = glyph;
      }
      const prefixPlain = '  '.repeat(level + 1);
      const markerStyled = P.fg(level === 0 ? theme.mdBullet : theme.accent3, marker);
      const firstPrefix = `${prefixPlain}${markerStyled} `;
      const restPrefix = ' '.repeat(stringWidth(firstPrefix));
      const styled = renderInline(content, { P, theme, base: { fg: theme.text } });
      emitWrapped(styled, firstPrefix, restPrefix);
      i++;
      continue;
    }

    // Paragraph: gather lines until a block boundary.
    const para = [];
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) break;
      if (/^\s*(```+|~~~+)/.test(l) || /^#{1,6}\s+/.test(l) || /^\s{0,3}>\s?/.test(l)) break;
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(l)) break;
      if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(l)) break;
      para.push(l);
      i++;
    }
    if (para.length === 0) {
      // Safety: the current line tripped a paragraph boundary check but was not
      // consumed by an earlier block branch. This happens naturally while a
      // heading such as "## " is still streaming (not a valid heading yet), or
      // for an unusual fence line. Render it literally and ALWAYS advance so
      // the outer loop can never spin forever emitting blank lines.
      para.push(lines[i]);
      i++;
    }
    let joined = '';
    for (let k = 0; k < para.length; k++) {
      const l = para[k];
      if (k > 0) joined += para[k - 1].endsWith('  ') || para[k - 1].endsWith('\\') ? '\n' : ' ';
      joined += l.replace(/\s+$/, '');
    }
    const styled = renderInline(joined.replace(/\\\n/g, '\n'), { P, theme, base: { fg: theme.text } });
    emitWrapped(styled, '', '');
    // If the paragraph ended due to a block boundary, add spacing before the next block.
    if (i < lines.length && lines[i] && lines[i].trim()) pushBlank();
  }

  if (outputTruncated || inputTruncated) {
    trimTrailingBlank();
    if (out.length >= MAX_MARKDOWN_LINES) out.length = MAX_MARKDOWN_LINES - 1;
    out.push(P.fg(theme.textFaint, '… response truncated in view'));
  }
  trimTrailingBlank();
  return out;
}

export { MAX_MARKDOWN_LINES, MAX_MARKDOWN_CHARS };
