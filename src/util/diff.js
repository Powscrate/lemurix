// Line-based diff used for edit previews and change summaries.

export function splitLines(text) {
  const s = String(text ?? '');
  if (s === '') return [];
  const lines = s.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Compute a line diff. Returns { ops, additions, deletions } where each op is
 * { type: 'same'|'add'|'del', text, oldLine?, newLine? }.
 */
export function diffLines(oldText, newText) {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const midOps = [];
  const n = aMid.length;
  const m = bMid.length;
  if (n * m <= 400_000) {
    // Classic LCS DP (small enough after trimming common prefix/suffix).
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        midOps.push({ type: 'same', text: aMid[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        midOps.push({ type: 'del', text: aMid[i++] });
      } else {
        midOps.push({ type: 'add', text: bMid[j++] });
      }
    }
    while (i < n) midOps.push({ type: 'del', text: aMid[i++] });
    while (j < m) midOps.push({ type: 'add', text: bMid[j++] });
  } else {
    for (const line of aMid) midOps.push({ type: 'del', text: line });
    for (const line of bMid) midOps.push({ type: 'add', text: line });
  }

  const ops = [];
  for (let k = 0; k < prefix; k++) ops.push({ type: 'same', text: a[k] });
  ops.push(...midOps);
  for (let k = 0; k < suffix; k++) ops.push({ type: 'same', text: a[a.length - suffix + k] });

  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;
  for (const op of ops) {
    if (op.type === 'same') {
      op.oldLine = oldLine++;
      op.newLine = newLine++;
    } else if (op.type === 'del') {
      op.oldLine = oldLine++;
      deletions++;
    } else {
      op.newLine = newLine++;
      additions++;
    }
  }
  return { ops, additions, deletions };
}

/**
 * Build unified-diff style hunks with context lines.
 * Returns { hunks: [{ header, lines: [{type, text, oldLine?, newLine?}] }], additions, deletions }.
 */
export function unifiedDiff(oldText, newText, { context = 3, maxHunks = 50 } = {}) {
  const { ops, additions, deletions } = diffLines(oldText, newText);
  const changed = ops.map((op, i) => (op.type === 'same' ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return { hunks: [], additions: 0, deletions: 0 };

  const ranges = [];
  for (const idx of changed) {
    const start = Math.max(0, idx - context);
    const end = Math.min(ops.length, idx + context + 1);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }

  const hunks = [];
  for (const { start, end } of ranges.slice(0, maxHunks)) {
    const slice = ops.slice(start, end);
    const oldCount = slice.filter((o) => o.type !== 'add').length;
    const newCount = slice.filter((o) => o.type !== 'del').length;
    const oldStart = slice.find((o) => o.oldLine !== undefined)?.oldLine ?? 0;
    const newStart = slice.find((o) => o.newLine !== undefined)?.newLine ?? 0;
    hunks.push({
      header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      lines: slice,
    });
  }
  return { hunks, additions, deletions, truncated: ranges.length > maxHunks };
}

/** Compact one-line preview of the first change in a file. */
export function firstChangedLine(oldText, newText, max = 80) {
  const { ops } = diffLines(oldText, newText);
  const changed = ops.find((o) => o.type !== 'same');
  if (!changed) return '';
  return `${changed.type === 'add' ? '+' : '-'} ${changed.text}`.slice(0, max);
}
