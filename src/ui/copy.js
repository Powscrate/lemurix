/**
 * Plain-text extraction for TUI copying. Everything shown in the transcript —
 * user prompts, assistant answers, reasoning, notices, tool calls and full tool
 * output (even when collapsed on screen) — is available as copyable text.
 */

export function transcriptBlocks(state) {
  const out = [];
  for (const item of state?.items || []) {
    if (item.type === 'user') {
      out.push({ kind: 'user', header: 'You', text: String(item.text ?? '') });
    } else if (item.type === 'assistant') {
      const label = item.model ? `Assistant · ${item.model}` : 'Assistant';
      if (item.reasoning) out.push({ kind: 'reasoning', header: `${label} · reasoning`, text: String(item.reasoning) });
      if (item.text) out.push({ kind: 'assistant', header: label, text: String(item.text) });
    } else if (item.type === 'tool') {
      const title = `Tool · ${item.name || 'tool'}${item.summary ? ' — ' + item.summary : ''}`;
      const content = String(item.output ?? item.content ?? item.error ?? '');
      const status = item.status === 'denied' ? ' [denied]' : item.status === 'error' ? ' [error]' : '';
      out.push({ kind: 'tool', header: title + status, text: content });
    } else if (item.type === 'notice' || item.text) {
      out.push({ kind: 'notice', header: 'Notice', text: String(item.text ?? '') });
    }
  }
  return out;
}

export function transcriptPlainText(state) {
  return transcriptBlocks(state)
    .map((b) => (b.text ? `${b.header}\n${b.text}` : b.header))
    .join('\n\n')
    .trim();
}

export function lastAssistantText(state) {
  const items = state?.items || [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.type === 'assistant' && it.text) return String(it.text);
  }
  return '';
}

/** Lines used by the visual copy overlay, with full (uncollapsed) tool output. */
export function copyLines(state) {
  const lines = [];
  for (const block of transcriptBlocks(state)) {
    if (lines.length) lines.push('');
    lines.push(`── ${block.header} ${'─'.repeat(Math.max(2, 40 - block.header.length))}`);
    for (const line of block.text.split(/\r?\n/)) lines.push(line);
  }
  return lines;
}

/** Filter copy lines by a case-insensitive substring, returning original indices. */
export function copyVisibleLines(overlay) {
  const all = overlay?.lines || [];
  const q = String(overlay?.query || '').trim().toLowerCase();
  if (!q) return all.map((text, index) => ({ text, index }));
  const out = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i].toLowerCase().includes(q)) out.push({ text: all[i], index: i });
  }
  return out;
}

/** Selected slice of copy lines as a single string (empty when no selection). */
export function copySelectionText(overlay) {
  const visible = copyVisibleLines(overlay);
  if (!visible.length) return '';
  const max = visible.length - 1;
  const a = Math.max(0, Math.min(max, overlay.anchor == null ? overlay.index || 0 : overlay.anchor));
  const b = Math.max(0, Math.min(max, overlay.index || 0));
  return visible.slice(Math.min(a, b), Math.max(a, b) + 1).map((v) => v.text).join('\n');
}
