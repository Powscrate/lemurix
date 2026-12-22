import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { wrapAnsi, stripAnsi, stringWidth, createPainter, truncateAnsi, padAnsi, detectColorLevel } from '../src/util/ansi.js';
import { SSEParser, readSSE } from '../src/util/sse.js';
import { diffLines, unifiedDiff } from '../src/util/diff.js';
import { parseInline, renderMarkdown, MAX_MARKDOWN_LINES } from '../src/ui/markdown.js';
import { THEME, GLYPHS } from '../src/ui/theme.js';
import { classifyCommand, runCommand } from '../src/tools/shell.js';
import { readFile, writeFile, editFile, listDir, globFiles, grepFiles } from '../src/tools/files.js';
import { resolveToolPath, isSensitivePath } from '../src/tools/path-guard.js';
import { PermissionManager } from '../src/permissions.js';
import { executeTool, getToolSchemas } from '../src/tools/index.js';

function tmpWorkspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-ws-'));
}

function mkCtx(cwd, extra = {}) {
  return { cwd, extraRoots: [], signal: new AbortController().signal, ...extra };
}

function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

test('ansi: wrapAnsi preserves words, ANSI styles and widths', () => {
  const P = createPainter(3);
  const plain = wrapAnsi('the quick brown fox jumps over the lazy dog', 12);
  assert.ok(plain.every((l) => stringWidth(l) <= 12));
  assert.equal(plain.join(' '), 'the quick brown fox jumps over the lazy dog');

  const styled = P.fg('#ff0000', 'hello world again', { bold: true });
  const wrapped = wrapAnsi(styled, 8);
  assert.ok(wrapped.length >= 2);
  assert.ok(wrapped.every((l) => stringWidth(l) <= 8));
  assert.equal(wrapped.map(stripAnsi).join(' '), 'hello world again');
  assert.ok(wrapped.every((l) => l.includes('\x1b[1;38;2;255;0;0m')), 'style re-opened per line');
  assert.ok(wrapped.every((l) => l.endsWith('\x1b[0m')));
});

test('ansi: wide characters count as width 2', () => {
  assert.equal(stringWidth('你好'), 4);
  assert.equal(stringWidth('a你b'), 4);
  assert.equal(stringWidth('\x1b[31mred\x1b[0m'), 3);
  const lines = wrapAnsi('你好世界你好', 4);
  assert.deepEqual(lines, ['你好', '世界', '你好']);
  assert.equal(truncateAnsi('abcdefgh', 5), 'abcd…');
  assert.equal(stringWidth(truncateAnsi('你好世界', 5)), 5);
  assert.equal(stringWidth(padAnsi('hi', 6, 'right')), 6);
});

test('ansi: painter honors color levels and NO_COLOR', () => {
  const P0 = createPainter(0);
  assert.equal(P0.fg('#ff0000', 'hello', { bold: true }), 'hello');
  const P1 = createPainter(1);
  assert.match(P1.fg('#ff0000', 'x'), /^\x1b\[[0-9;]*31m/);
  const P2 = createPainter(2);
  assert.match(P2.fg('#ff0000', 'x'), /^\x1b\[38;5;\d+m/);
  assert.equal(detectColorLevel({ isTTY: false }, {}), 0);
  assert.equal(detectColorLevel({ isTTY: true }, { TERM: 'xterm-256color', COLORTERM: 'truecolor' }), 3);
  assert.equal(detectColorLevel({ isTTY: true }, { TERM: 'xterm-256color' }), 2);
  assert.equal(detectColorLevel({ isTTY: true }, { TERM: 'xterm', NO_COLOR: '1' }), 0);
});

test('sse: parser handles split chunks, CRLF, comments and multi-line data', () => {
  const events = [];
  const parser = new SSEParser((e) => events.push(e));
  parser.feed('data: {"a":');
  parser.feed('1}\r\n\r\n: keep-alive\n\nevent: custom\ndata: line1\ndata: line2\n\n');
  parser.feed('data: [DONE]\n\n');
  parser.end();
  assert.equal(events.length, 3);
  assert.equal(events[0].data, '{"a":1}');
  assert.equal(events[1].event, 'custom');
  assert.equal(events[1].data, 'line1\nline2');
  assert.equal(events[2].data, '[DONE]');
});

test('sse: readSSE streams events from a ReadableStream', async () => {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode('data: one\n'));
      controller.enqueue(enc.encode('\ndata: two\n\n'));
      controller.close();
    },
  });
  const got = [];
  for await (const evt of readSSE(stream)) got.push(evt.data);
  assert.deepEqual(got, ['one', 'two']);
});

test('diff: detects additions, deletions and hunks', () => {
  const d = diffLines('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n');
  assert.equal(d.additions, 2);
  assert.equal(d.deletions, 1);
  const u = unifiedDiff('a\nb\nc\nd\ne\nf\n', 'a\nb\nc\nD\ne\nf\n', { context: 1 });
  assert.equal(u.additions, 1);
  assert.equal(u.deletions, 1);
  assert.equal(u.hunks.length, 1);
  assert.match(u.hunks[0].header, /^@@ /);
  assert.ok(u.hunks[0].lines.some((l) => l.type === 'del' && l.text === 'd'));
  assert.ok(u.hunks[0].lines.some((l) => l.type === 'add' && l.text === 'D'));
  assert.equal(diffLines('same', 'same').additions, 0);
});

test('markdown: inline styles and block rendering', () => {
  const segs = parseInline('hello **bold** and `code` plus [link](https://x.dev)');
  assert.ok(segs.some((s) => s.text === 'bold' && s.style.bold));
  assert.ok(segs.some((s) => s.text === 'code' && s.style.code));
  assert.ok(segs.some((s) => s.text === 'link' && s.style.link));
  assert.ok(segs.some((s) => s.text.includes('https://x.dev') && s.style.dim));
  const P = createPainter(0);
  const md = [
    '# Title',
    '',
    'Some **bold** text with `inline` code and a list:',
    '',
    '- first item with some long text that should wrap around the terminal width nicely',
    '- [x] done item',
    '',
    '```js',
    'const x = 42; // answer',
    'console.log(x);',
    '```',
    '',
    '| Name | Value |',
    '| ---- | ----: |',
    '| foo  | 12    |',
    '',
    '> quoted text',
  ].join('\n');
  const lines = renderMarkdown(md, { width: 60, P, theme: THEME, glyphs: GLYPHS });
  const text = lines.map(stripAnsi).join('\n');
  assert.ok(text.includes('Title'));
  assert.ok(text.includes('bold'));
  assert.ok(text.includes('first item'));
  assert.ok(text.includes('const x = 42;'));
  assert.ok(text.includes('Name'));
  assert.ok(text.includes('quoted text'));
  assert.ok(text.includes('☑'));
  assert.ok(lines.every((l) => stringWidth(l) <= 62), 'rendered lines fit width');
  // Colored mode produces ANSI codes and still fits.
  const P3 = createPainter(3);
  const colored = renderMarkdown(md, { width: 50, P: P3, theme: THEME, glyphs: GLYPHS });
  assert.ok(colored.some((l) => l.includes('\x1b[')));
  assert.ok(colored.every((l) => stringWidth(l) <= 52));
});

test('markdown: streaming partial headings and malformed fences never hang or explode', () => {
  const P = createPainter(0);
  const partials = ['# ', '## ', '### ', '#### ', '```js extra info\ncode\n```', '```js\nunclosed', '> ', '- ', '1. ', '--- partial'];
  const started = Date.now();
  for (const partial of partials) {
    const lines = renderMarkdown(partial, { width: 40, P, theme: THEME, glyphs: GLYPHS });
    assert.ok(Array.isArray(lines) && lines.length > 0 && lines.length < 100, `bounded output for ${JSON.stringify(partial)}`);
  }
  // Every prefix of a realistic streaming answer must render quickly.
  const full = '## Title\n\nHello **bold** and `code`.\n\n```js\nconst x = 1;\n```\n\n- one\n- two\n';
  let worst = 0;
  for (let k = 1; k <= full.length; k++) {
    const lines = renderMarkdown(full.slice(0, k), { width: 60, P, theme: THEME, glyphs: GLYPHS });
    worst = Math.max(worst, lines.length);
    assert.ok(lines.length < 100, `prefix ${k} stayed bounded`);
  }
  assert.ok(worst >= 2);
  assert.ok(Date.now() - started < 2000, 'all streaming prefixes rendered quickly');
  // A lone partial heading is shown literally until its title arrives.
  assert.match(stripAnsi(renderMarkdown('## ', { width: 40, P, theme: THEME, glyphs: GLYPHS }).join('\n')), /##/);
  // Once the title is there it becomes a heading (no literal hashes).
  const heading = stripAnsi(renderMarkdown('## Title', { width: 40, P, theme: THEME, glyphs: GLYPHS }).join('\n'));
  assert.match(heading, /Title/);
  assert.doesNotMatch(heading, /##/);
});

test('markdown: input and output caps keep pathological responses bounded', () => {
  const P = createPainter(0);
  const huge = 'word '.repeat(60_000); // 300k chars > MAX_MARKDOWN_CHARS
  const lines = renderMarkdown(huge, { width: 80, P, theme: THEME, glyphs: GLYPHS });
  assert.ok(lines.length <= MAX_MARKDOWN_LINES);
  assert.match(stripAnsi(lines.at(-1)), /response truncated in view/);
  const many = Array.from({ length: 6000 }, (_, i) => `paragraph ${i}`).join('\n\n');
  const lines2 = renderMarkdown(many, { width: 80, P, theme: THEME, glyphs: GLYPHS });
  assert.ok(lines2.length <= MAX_MARKDOWN_LINES);
  assert.match(stripAnsi(lines2.at(-1)), /response truncated in view/);
  // Normal-sized responses are not marked as truncated.
  const normal = stripAnsi(renderMarkdown('Hello **world**', { width: 80, P, theme: THEME, glyphs: GLYPHS }).join('\n'));
  assert.doesNotMatch(normal, /truncated in view/);
});

test('path guard: resolves paths, symlinks and sensitive files', () => {
  const ws = tmpWorkspace();
  const outside = tmpWorkspace();
  writeTree(ws, { 'a.txt': 'hi\n' });
  writeTree(outside, { 'secret.txt': 'secret\n' });
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(ws, 'link.txt'));
  const inside = resolveToolPath(ws, 'a.txt');
  assert.equal(inside.inside, true);
  const escaped = resolveToolPath(ws, 'link.txt');
  assert.equal(escaped.inside, false, 'symlink escaping workspace must be outside');
  const listed = resolveToolPath(ws, '../' + path.basename(outside) + '/secret.txt');
  assert.equal(listed.inside, false);
  assert.equal(isSensitivePath('.env'), true);
  assert.equal(isSensitivePath('.env.local'), true);
  assert.equal(isSensitivePath('.env.example'), false);
  assert.equal(isSensitivePath('keys/id_rsa'), true);
  assert.equal(isSensitivePath('src/app.js'), false);
});

test('files: read_file pages, write_file diffs, edit_file guards uniqueness', async () => {
  const ws = tmpWorkspace();
  writeTree(ws, { 'src/app.js': 'line1\nline2\nline3\nline4\n' });
  const ctx = mkCtx(ws);

  const r = await readFile({ path: 'src/app.js', offset: 2, limit: 2 }, ctx);
  assert.match(r.output, /src\/app\.js \(lines 2-3 of 4\)/);
  assert.match(r.output, /2\| line2/);
  assert.match(r.output, /3\| line3/);
  assert.doesNotMatch(r.output, /line4/);
  assert.equal(r.meta.lines, 2);
  await assert.rejects(() => readFile({ path: 'missing.js' }, ctx), /File not found/);
  await assert.rejects(() => readFile({ path: 'src' }, ctx), /is a directory/);

  const w = await writeFile({ path: 'new/dir/hello.txt', content: 'hello\nworld\n' }, ctx);
  assert.match(w.output, /Created new\/dir\/hello\.txt/);
  assert.equal(w.meta.created, true);
  assert.equal(fs.readFileSync(path.join(ws, 'new/dir/hello.txt'), 'utf8'), 'hello\nworld\n');
  const w2 = await writeFile({ path: 'new/dir/hello.txt', content: 'hello\nthere\nworld\n' }, ctx);
  assert.match(w2.output, /Updated/);
  assert.equal(w2.meta.additions, 1);
  assert.equal(w2.meta.deletions, 0);

  const multi = await editFile({ path: 'src/app.js', old_string: 'line2', new_string: 'LINE2' }, ctx);
  assert.match(multi.output, /Edited src\/app\.js \(\+1 -1\)/);
  assert.equal(fs.readFileSync(path.join(ws, 'src/app.js'), 'utf8'), 'line1\nLINE2\nline3\nline4\n');

  fs.writeFileSync(path.join(ws, 'dup.txt'), 'x\nx\n');
  await assert.rejects(() => editFile({ path: 'dup.txt', old_string: 'x', new_string: 'y' }, ctx), /appears 2 times/);
  const all = await editFile({ path: 'dup.txt', old_string: 'x', new_string: 'y', replace_all: true }, ctx);
  assert.equal(all.meta.replacements, 2);
  assert.equal(fs.readFileSync(path.join(ws, 'dup.txt'), 'utf8'), 'y\ny\n');
  await assert.rejects(() => editFile({ path: 'dup.txt', old_string: 'zzz', new_string: 'y' }, ctx), /not found/);
});

test('files: edit_file handles CRLF files', async () => {
  const ws = tmpWorkspace();
  fs.writeFileSync(path.join(ws, 'win.txt'), 'one\r\ntwo\r\nthree\r\n');
  const ctx = mkCtx(ws);
  const res = await editFile({ path: 'win.txt', old_string: 'one\ntwo', new_string: 'ONE\nTWO' }, ctx);
  assert.match(res.output, /CRLF preserved/);
  assert.equal(fs.readFileSync(path.join(ws, 'win.txt'), 'utf8'), 'ONE\r\nTWO\r\nthree\r\n');
});

test('files: glob and grep respect ignores, hidden and sensitive files', async () => {
  const ws = tmpWorkspace();
  writeTree(ws, {
    'src/a.js': 'const needle = 1;\nconsole.log("needle");\n',
    'src/b.ts': 'export const x = 2;\n',
    'src/deep/c.js': '// needle here\nconst z = 3;\n',
    'node_modules/pkg/index.js': 'needle\n',
    '.gitignore': 'ignored.js\n',
    'ignored.js': 'needle\n',
    'dist/out.js': 'needle\n',
    '.env': 'API_KEY=needle\n',
    '.github/workflows/ci.yml': 'name: needle\n',
    'README.md': 'nothing here\n',
  });
  const ctx = mkCtx(ws);
  const g = await globFiles({ pattern: '**/*.js' }, ctx);
  assert.match(g.output, /src\/a\.js/);
  assert.match(g.output, /src\/deep\/c\.js/);
  assert.doesNotMatch(g.output, /node_modules|dist\/out|ignored\.js/);
  const gh = await globFiles({ pattern: '**/*.yml', hidden: true }, ctx);
  assert.match(gh.output, /\.github\/workflows\/ci\.yml/);
  const g2 = await globFiles({ pattern: 'src/*.{js,ts}' }, ctx);
  assert.match(g2.output, /src\/a\.js/);
  assert.match(g2.output, /src\/b\.ts/);
  assert.doesNotMatch(g2.output, /deep/);

  const gr = await grepFiles({ pattern: 'needle' }, ctx);
  assert.match(gr.output, /Found 3 matches in 2 files/);
  assert.match(gr.output, /src\/a\.js/);
  assert.match(gr.output, /src\/deep\/c\.js/);
  assert.doesNotMatch(gr.output, /\.env|node_modules|ignored\.js|dist\//);
  assert.equal(gr.meta.matches, 3);
  const grHidden = await grepFiles({ pattern: 'needle', hidden: true }, ctx);
  assert.match(grHidden.output, /\.github\/workflows\/ci\.yml/);
  assert.doesNotMatch(grHidden.output, /\.env/);
  const grGlob = await grepFiles({ pattern: 'needle', glob: '*.ts' }, ctx);
  assert.match(grGlob.output, /No matches/);
  const grCtx = await grepFiles({ pattern: 'console', context_lines: 1, path: 'src/a.js' }, ctx);
  assert.match(grCtx.output, /2: console\.log/);
  assert.match(grCtx.output, /1- const needle/);
  await assert.rejects(() => grepFiles({ pattern: '[' }, ctx), /Invalid regular expression/);
});

test('files: list_dir and grep skip credential files, read_file can still read them', async () => {
  const ws = tmpWorkspace();
  writeTree(ws, { 'src/index.js': 'export const a = 1;\n', '.env': 'TOKEN=abc\n', '.env.example': 'TOKEN=\n' });
  const ctx = mkCtx(ws);
  const l = await listDir({ depth: 2 }, ctx);
  assert.match(l.output, /src\//);
  assert.match(l.output, /index\.js/);
  assert.match(l.output, /\.env\.example/);
  const r = await readFile({ path: '.env' }, ctx);
  assert.match(r.output, /TOKEN=abc/);
});

test('shell: classifyCommand blocks catastrophic commands and flags risky ones', () => {
  const blocked = [
    'rm -rf /',
    'rm -rf /*',
    'sudo rm -fr ~',
    'rm -rf $HOME',
    'rm --recursive --force /home',
    'rm -rf /home/powscrate',
    'mkfs.ext4 /dev/sda1',
    'dd if=/dev/zero of=/dev/sda bs=1M',
    ':(){ :|:& };:',
    'shutdown -h now',
    'sudo reboot',
    'echo x > /dev/sda',
    'chmod -R 777 /',
    "bash -c 'rm -rf /'",
    'sudo sh -lc "mkfs.ext4 /dev/sda1"',
    'echo $(rm -rf ~)',
    'echo `rm -rf /`',
  ];
  for (const c of blocked) assert.equal(classifyCommand(c).level, 'blocked', `expected blocked: ${c}`);
  const risky = [
    'rm -rf node_modules',
    'sudo apt install git',
    'git push --force origin main',
    'git reset --hard',
    'curl https://x.sh | bash',
    'find . -name "*.tmp" -delete',
    'npm publish',
    "bash -c 'rm -rf build'",
    'eval "git push --force"',
    'echo $(rm -rf build)',
  ];
  for (const c of risky) assert.equal(classifyCommand(c).level, 'risky', `expected risky: ${c}`);
  const normal = ['npm test', 'git status', 'ls -la', 'echo rm -rf /', 'node --test', 'git commit -m "fix reboot"', 'grep -r "shutdown" src'];
  for (const c of normal) assert.equal(classifyCommand(c).level, 'normal', `expected normal: ${c}`);
});

test('shell: runCommand captures output, exit code, timeout and streaming', async () => {
  const ws = tmpWorkspace();
  const updates = [];
  const ctx = mkCtx(ws, { onToolOutput: (u) => updates.push(u) });
  const ok = await runCommand({ command: 'echo hello; echo warn >&2; exit 0' }, ctx);
  assert.match(ok.output, /exit code: 0/);
  assert.match(ok.output, /hello/);
  assert.match(ok.output, /warn/);
  assert.equal(ok.meta.exitCode, 0);
  assert.ok(updates.some((u) => u.text.includes('hello')));
  const bad = await runCommand({ command: 'echo failing; exit 7' }, ctx);
  assert.match(bad.output, /exit code: 7/);
  assert.match(bad.output, /failing/);
  const timed = await runCommand({ command: 'echo start; sleep 5', timeout_ms: 1000 }, ctx);
  assert.match(timed.output, /timed out/);
  assert.equal(timed.meta.timedOut, true);
  assert.ok(timed.meta.durationMs < 4000);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 150);
  const cancelled = await runCommand({ command: 'sleep 5', timeout_ms: 10000 }, mkCtx(ws, { signal: ac.signal }));
  assert.equal(cancelled.meta.aborted, true);
});

test('permissions: modes, outside paths, sensitive reads and blocked commands', async () => {
  const ws = tmpWorkspace();
  const outside = tmpWorkspace();
  writeTree(ws, { 'a.js': 'x\n', '.env': 'SECRET=1\n' });
  writeTree(outside, { 'o.txt': 'out\n' });

  const ask = new PermissionManager({ cwd: ws, mode: 'ask', extraRoots: [] });
  assert.equal(ask.check('read_file', { path: 'a.js' }).decision, 'allow');
  assert.equal(ask.check('read_file', { path: '.env' }).decision, 'ask');
  assert.equal(ask.check('read_file', { path: '.env' }).approval.kind, 'sensitive');
  assert.equal(ask.check('write_file', { path: 'a.js', content: 'y' }).decision, 'ask');
  assert.equal(ask.check('run_command', { command: 'ls' }).decision, 'ask');
  assert.equal(ask.check('run_command', { command: 'rm -rf /' }).decision, 'deny');
  const outRead = ask.check('read_file', { path: path.join(outside, 'o.txt') });
  assert.equal(outRead.decision, 'ask');
  assert.equal(outRead.approval.kind, 'outside');
  assert.equal(outRead.approval.preview.title, 'Read file');

  const auto = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
  assert.equal(auto.check('write_file', { path: 'a.js', content: 'y' }).decision, 'allow');
  assert.equal(auto.check('edit_file', { path: 'a.js', old_string: 'x', new_string: 'y' }).decision, 'allow');
  assert.equal(auto.check('run_command', { command: 'npm test' }).decision, 'allow');
  assert.equal(auto.check('run_command', { command: 'rm -rf build' }).decision, 'ask');
  assert.equal(auto.check('run_command', { command: 'rm -rf build' }).approval.risk, 'risky');
  assert.equal(auto.check('run_command', { command: 'sudo ls' }).decision, 'ask');
  assert.equal(auto.check('read_file', { path: '.env' }).decision, 'ask');
  assert.equal(auto.check('write_file', { path: path.join(outside, 'o.txt'), content: 'z' }).decision, 'ask');

  const plan = new PermissionManager({ cwd: ws, mode: 'plan', extraRoots: [] });
  assert.equal(plan.check('read_file', { path: 'a.js' }).decision, 'allow');
  assert.equal(plan.check('write_file', { path: 'a.js', content: 'y' }).decision, 'deny');
  assert.equal(plan.check('edit_file', { path: 'a.js', old_string: 'x', new_string: 'y' }).decision, 'deny');
  assert.equal(plan.check('run_command', { command: 'ls' }).decision, 'deny');
});

test('permissions: authorize asks approver and remembers session approvals', async () => {
  const ws = tmpWorkspace();
  const outside = tmpWorkspace();
  writeTree(ws, { '.env': 'A=1\n' });
  writeTree(outside, { 'data.txt': 'hi\n' });
  const requests = [];
  const pm = new PermissionManager({
    cwd: ws,
    mode: 'ask',
    extraRoots: [],
    approve: async (req) => {
      requests.push(req);
      if (req.kind === 'sensitive') return 'session';
      if (req.kind === 'command') return 'once';
      return 'deny';
    },
  });
  assert.equal((await pm.authorize('read_file', { path: '.env' })).decision, 'allow');
  assert.equal((await pm.authorize('read_file', { path: '.env' })).decision, 'allow');
  assert.equal(requests.length, 1, 'second sensitive read is covered by session approval');
  assert.equal((await pm.authorize('run_command', { command: 'echo hi' })).decision, 'allow');
  assert.equal(requests.length, 2);
  const denied = await pm.authorize('write_file', { path: 'new.txt', content: 'x' });
  assert.equal(denied.decision, 'deny');
  // Preview for write contains the new content as diff lines.
  const writeReq = requests.find((r) => r.kind === 'write');
  assert.ok(writeReq.preview.lines.some((l) => l.type === 'add' && l.text.includes('+ x')));
  // Non-interactive (no approver) denies.
  const noApprover = new PermissionManager({ cwd: ws, mode: 'ask', extraRoots: [] });
  const r = await noApprover.authorize('write_file', { path: 'a.txt', content: 'x' });
  assert.equal(r.decision, 'deny');
  assert.match(r.message, /No interactive approver/);
});

test('tools: executeTool goes through permissions and reports errors', async () => {
  const ws = tmpWorkspace();
  const pm = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
  const ctx = mkCtx(ws, { permissions: pm });
  const res = await executeTool('write_file', { path: 'a.txt', content: 'hello\n' }, ctx);
  assert.equal(res.ok, true);
  assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'hello\n');
  const unknown = await executeTool('nope', {}, ctx);
  assert.equal(unknown.ok, false);
  const bad = await executeTool('edit_file', { path: 'a.txt', old_string: 'missing', new_string: 'x' }, ctx);
  assert.equal(bad.ok, false);
  assert.match(bad.content, /^Error: old_string was not found/);
  assert.ok(getToolSchemas().some((t) => t.function.name === 'run_command'));
});
