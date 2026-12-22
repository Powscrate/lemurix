import { charWidth, stringWidth } from '../util/ansi.js';

/**
 * Lay out a (possibly multi-line) input value into visual rows of a fixed
 * visible width, with offsets back into the original string.
 * Returns { rows: [{text,start,end,newline}], cursorRow, cursorCol }.
 */
export function layoutInput(value, innerWidth, cursor = String(value ?? '').length) {
  const W = Math.max(4, innerWidth);
  const v = String(value ?? '');
  const rows = [];
  let paraStart = 0;
  for (;;) {
    const nl = v.indexOf('\n', paraStart);
    const paraEnd = nl === -1 ? v.length : nl;
    const para = v.slice(paraStart, paraEnd);
    if (!para) {
      rows.push({ text: '', start: paraStart, end: paraStart, newline: nl !== -1 });
    } else {
      let text = '';
      let start = paraStart;
      let col = 0;
      for (let i = 0; i < para.length; ) {
        const cp = para.codePointAt(i);
        const ch = String.fromCodePoint(cp);
        const cw = charWidth(cp);
        if (col + cw > W && text) {
          rows.push({ text, start, end: paraStart + i, newline: false });
          text = '';
          start = paraStart + i;
          col = 0;
        }
        text += ch;
        col += cw;
        i += ch.length;
      }
      if (text) rows.push({ text, start, end: paraEnd, newline: nl !== -1 });
    }
    if (nl === -1) break;
    paraStart = nl + 1;
  }
  return { rows, ...cursorPosition(rows, Math.min(v.length, Math.max(0, cursor))) };
}

/** Locate the visual cursor for a string index in rows from layoutInput. */
export function cursorPosition(rows, cursor) {
  let rowIdx = rows.length - 1;
  for (let i = 0; i < rows.length - 1; i++) {
    const r = rows[i];
    if (cursor >= r.start && cursor < r.end) {
      rowIdx = i;
      break;
    }
    if (cursor === r.end && r.newline) {
      rowIdx = i;
      break;
    }
    // Hard-wrap boundary (cursor === r.end && !r.newline): belongs to next row.
  }
  const row = rows[rowIdx];
  const col = Math.max(0, Math.min(stringWidth(row.text), stringWidth(row.text.slice(0, Math.max(0, cursor - row.start)))));
  return { cursorRow: rowIdx, cursorCol: col };
}

/** Return the visible slice of rows so the cursor row stays in view. */
export function windowRows(rows, cursorRow, maxRows = 7) {
  const max = Math.max(1, maxRows);
  const start = Math.max(0, Math.min(rows.length - max, cursorRow - max + 1));
  return { rows: rows.slice(start, start + max), start, hasAbove: start > 0, hasBelow: start + max < rows.length };
}

function prevIndex(value, index) {
  if (index <= 0) return 0;
  let i = index - 1;
  const low = value.charCodeAt(i);
  if (low >= 0xdc00 && low <= 0xdfff && i > 0) {
    const high = value.charCodeAt(i - 1);
    if (high >= 0xd800 && high <= 0xdbff) i--;
  }
  return i;
}

function nextIndex(value, index) {
  if (index >= value.length) return value.length;
  const cp = value.codePointAt(index);
  return index + (cp > 0xffff ? 2 : 1);
}

export function insertAt(value, cursor, text) {
  const t = String(text ?? '');
  return { value: value.slice(0, cursor) + t + value.slice(cursor), cursor: cursor + t.length };
}

export function backspace(value, cursor) {
  if (cursor <= 0) return { value, cursor };
  const p = prevIndex(value, cursor);
  return { value: value.slice(0, p) + value.slice(cursor), cursor: p };
}

export function deleteForward(value, cursor) {
  if (cursor >= value.length) return { value, cursor };
  const n = nextIndex(value, cursor);
  return { value: value.slice(0, cursor) + value.slice(n), cursor };
}

export function moveLeft(value, cursor) {
  return { value, cursor: prevIndex(value, cursor) };
}

export function moveRight(value, cursor) {
  return { value, cursor: nextIndex(value, cursor) };
}

export function lineStart(value, cursor) {
  const idx = value.lastIndexOf('\n', cursor - 1);
  return idx + 1;
}

export function lineEnd(value, cursor) {
  const idx = value.indexOf('\n', cursor);
  return idx === -1 ? value.length : idx;
}

function isWordChar(ch) {
  return /[\p{L}\p{N}_]/u.test(ch);
}

export function wordLeft(value, cursor) {
  let i = cursor;
  while (i > 0 && /\s/.test(value[i - 1])) i--;
  while (i > 0 && isWordChar(value[i - 1])) i--;
  return { value, cursor: i };
}

export function wordRight(value, cursor) {
  let i = cursor;
  while (i < value.length && !/\s/.test(value[i])) i++;
  while (i < value.length && /\s/.test(value[i])) i++;
  return { value, cursor: i };
}

export function deleteWordBack(value, cursor) {
  const target = wordLeft(value, cursor).cursor;
  return { value: value.slice(0, target) + value.slice(cursor), cursor: target };
}

export function killToEnd(value, cursor) {
  const end = lineEnd(value, cursor);
  return { value: value.slice(0, cursor) + value.slice(end), cursor };
}

export function killToStart(value, cursor) {
  const start = lineStart(value, cursor);
  return { value: value.slice(0, start) + value.slice(cursor), cursor: start };
}
