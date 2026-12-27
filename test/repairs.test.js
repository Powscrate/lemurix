import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { startMock, sendJson, sendSSE, textAnswer, textChunk } from './helpers/mock-server.js';
import {
  addStoredCredential,
  getCredential,
  getCredentials,
  listStoredCredentials,
  loadAuth,
  recordCredentialFailure,
  recordCredentialSuccess,
  saveAuth,
} from '../src/auth.js';
import { resolveCandidates } from '../src/providers/router.js';
import { runAgent } from '../src/agent/loop.js';
import { PermissionManager } from '../src/permissions.js';
import { newSession } from '../src/session.js';
import { executeTool } from '../src/tools/index.js';
import { runCommand } from '../src/tools/shell.js';

function tempEnv(prefix = 'repairs') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lemurix-${prefix}-`));
  process.env.LEMURIX_CONFIG_DIR = path.join(dir, 'config');
  process.env.LEMURIX_DATA_DIR = path.join(dir, 'data');
  process.env.LEMURIX_CACHE_DIR = path.join(dir, 'cache');
  return dir;
}

function keyProvider(id = 'mock') {
  return { id, name: 'Mock', requiresKey: true, needsAccountId: false, envKeys: [], local: false };
}

test('auth: legacy migration preserves a key pool and rotation masks secrets', () => {
  tempEnv('auth');
  saveAuth({ version: 1, providers: { mock: { key: 'legacy-secret', accountId: 'account-1' } } });
  const legacy = loadAuth().providers.mock;
  assert.equal(legacy.keys.length, 1);
  assert.equal(legacy.keys[0].key, 'legacy-secret');

  const provider = keyProvider();
  addStoredCredential('mock', { key: 'second-secret', label: 'Second' });
  const pool = getCredentials(provider);
  assert.equal(pool.length, 2);
  assert.equal(getCredential(provider).label, 'Second');
  const metadata = listStoredCredentials(provider);
  assert.equal(metadata.length, 2);
  assert.ok(metadata.every((entry) => !entry.maskedKey.includes('legacy-secret') && !entry.maskedKey.includes('second-secret')));
  assert.ok(!JSON.stringify(metadata).includes('legacy-secret'));

  const failing = pool.find((entry) => entry.key === 'legacy-secret');
  recordCredentialFailure(provider, failing, { code: 'auth_error', message: 'bad key' });
  assert.ok(failing.cooldownUntil === 0 || getCredentials(provider).find((entry) => entry.credentialId === failing.credentialId).cooldownUntil > Date.now());
  assert.equal(getCredentials(provider)[0].key, 'second-secret');
  const successful = getCredentials(provider)[0];
  recordCredentialSuccess(provider, successful);
  assert.equal(getCredential(provider).credentialId, successful.credentialId);
});

test('router: credential cooldowns rotate keys without cooling the model for others', async () => {
  tempEnv('router');
  const provider = keyProvider();
  addStoredCredential('mock', { key: 'one', label: 'One' });
  addStoredCredential('mock', { key: 'two', label: 'Two' });
  const model = { id: 'mock-model', name: 'Mock', context: 32000, recommended: true, free: true, tools: true };
  const catalog = { providers: [provider], byProvider: { mock: { configured: true, source: 'live', models: [model] } } };
  const config = { model: 'auto', autoOrder: ['mock'], fallback: true };
  const first = getCredentials(provider)[0];
  recordCredentialFailure(provider, first, { code: 'rate_limited', message: 'limited' });
  const resolved = await resolveCandidates(config, { spec: 'mock/mock-model', catalog });
  assert.equal(resolved.candidates.length, 1);
  assert.notEqual(resolved.candidates[0].credential.credentialId, first.credentialId);
  assert.equal(resolved.candidates[0].spec, 'mock/mock-model');
});

test('agent: a rejected key rotates to the next stored key and records the successful key', async () => {
  const dir = tempEnv('agent-rotation');
  const ws = path.join(dir, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  let chats = 0;
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/chat/completions') {
      chats++;
      if (chats === 1) return sendJson(res, 401, { error: { message: 'invalid API key' } });
      return sendSSE(res, textAnswer(['rotated']));
    }
    sendJson(res, 404, { error: { message: 'not found' } });
  });
  try {
    const provider = {
      ...keyProvider(),
      baseUrl: mock.url,
      custom: true,
      defaultContext: 32000,
      staticModels: [],
    };
    const model = { id: 'mock-model', name: 'Mock', context: 32000, recommended: true, free: true, tools: true };
    const catalog = { providers: [provider], byProvider: { mock: { configured: true, source: 'live', models: [model] } } };
    addStoredCredential('mock', { key: 'key-one', label: 'One' });
    addStoredCredential('mock', { key: 'key-two', label: 'Two' });
    const config = { model: 'auto', mode: 'auto', fallback: true, maxSteps: 3, temperature: 0.2, autoOrder: ['mock'], providers: {} };
    const session = newSession({ cwd: ws });
    const events = [];
    const result = await runAgent({
      prompt: 'hello',
      session,
      config,
      catalog,
      permissions: new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] }),
      workspace: ws,
      emit: (event) => events.push(event),
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(chats, 2);
    const authHeaders = mock.state.requests.filter((r) => r.url === '/v1/chat/completions').map((r) => r.headers.authorization);
    assert.deepEqual(new Set(authHeaders), new Set(['Bearer key-one', 'Bearer key-two']));
    assert.equal(session.messages.at(-1).content, 'rotated');
    assert.equal(session.messages.at(-1).credentialId, getCredential(provider).credentialId);
    assert.ok(events.some((event) => event.type === 'request_start' && event.keyLabel));
  } finally {
    await mock.close();
  }
});

test('shell: nonzero exits and start failures propagate as model-visible errors', async () => {
  const dir = tempEnv('shell');
  const ctx = { cwd: dir, signal: new AbortController().signal };
  const failed = await runCommand({ command: 'exit 7' }, ctx);
  assert.equal(failed.isError, true);
  assert.equal(failed.meta.exitCode, 7);
  const result = await executeTool('run_command', { command: 'exit 7' }, ctx);
  assert.equal(result.ok, false);
  assert.equal(result.isError, true);
  assert.match(result.content, /Error: command exited with code 7/);
});

test('permissions: an outside-folder session approval covers later writes', async () => {
  const dir = tempEnv('permissions');
  const ws = path.join(dir, 'ws');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  let approvals = 0;
  const permissions = new PermissionManager({
    cwd: ws,
    mode: 'ask',
    extraRoots: [],
    approve: async () => {
      approvals++;
      return 'session';
    },
  });
  const first = await permissions.authorize('write_file', { path: path.join(outside, 'one.txt'), content: 'one' });
  const second = await permissions.authorize('write_file', { path: path.join(outside, 'two.txt'), content: 'two' });
  assert.equal(first.decision, 'allow');
  assert.equal(second.decision, 'allow');
  assert.equal(approvals, 1);
});

test('cli: piped key and account ID are consumed once for account-aware login', () => {
  const dir = tempEnv('login-stdin');
  const result = spawnSync(process.execPath, ['bin/lemurix.js', 'login', 'cloudflare', '--skip-validate'], {
    cwd: path.resolve('bin/..'),
    input: 'piped-token\npiped-account\n',
    encoding: 'utf8',
    env: { ...process.env, LEMURIX_CONFIG_DIR: process.env.LEMURIX_CONFIG_DIR, LEMURIX_DATA_DIR: process.env.LEMURIX_DATA_DIR, LEMURIX_CACHE_DIR: process.env.LEMURIX_CACHE_DIR },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const auth = JSON.parse(fs.readFileSync(path.join(process.env.LEMURIX_CONFIG_DIR, 'auth.json'), 'utf8'));
  assert.equal(auth.providers.cloudflare.keys[0].key, 'piped-token');
  assert.equal(auth.providers.cloudflare.keys[0].accountId, 'piped-account');
  assert.doesNotMatch(result.stdout + result.stderr, /No API key provided/);
});

test('router: auto failover includes a fresh alternative model on the same provider', async () => {
  tempEnv('alternatives');
  const provider = keyProvider();
  addStoredCredential('mock', { key: 'one', label: 'One' });
  const models = [
    { id: 'recommended', name: 'Recommended', context: 32000, recommended: true, free: true, tools: true },
    { id: 'alternative', name: 'Alternative', context: 32000, recommended: false, free: true, tools: true },
  ];
  const catalog = { providers: [provider], byProvider: { mock: { configured: true, source: 'live', models } } };
  const resolved = await resolveCandidates({ model: 'auto', autoOrder: ['mock'], fallback: true }, { spec: 'auto', catalog });
  assert.deepEqual(resolved.candidates.map((candidate) => candidate.spec), ['mock/recommended', 'mock/alternative']);
});

test('agent: an interrupted partial stream is not silently retried on another key', async () => {
  const dir = tempEnv('partial-stream');
  const ws = path.join(dir, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  let chats = 0;
  const mock = await startMock(async (req, res) => {
    if (req.url !== '/v1/chat/completions') return sendJson(res, 404, {});
    chats++;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify(textChunk('partial'))}\n\n`);
    res.write(`data: ${JSON.stringify({ error: { message: 'stream broke', status: 500 } })}\n\n`);
    res.end();
  });
  try {
    const provider = { ...keyProvider(), baseUrl: mock.url, custom: true, defaultContext: 32000 };
    const model = { id: 'mock-model', name: 'Mock', context: 32000, recommended: true, free: true, tools: true };
    const catalog = { providers: [provider], byProvider: { mock: { configured: true, source: 'live', models: [model] } } };
    addStoredCredential('mock', { key: 'one', label: 'One' });
    addStoredCredential('mock', { key: 'two', label: 'Two' });
    const events = [];
    const result = await runAgent({
      prompt: 'hello',
      session: newSession({ cwd: ws }),
      config: { model: 'auto', mode: 'auto', fallback: true, maxSteps: 2, temperature: 0.2, autoOrder: ['mock'], providers: {} },
      catalog,
      permissions: new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] }),
      workspace: ws,
      emit: (event) => events.push(event),
    });
    assert.equal(result.ok, false);
    assert.equal(chats, 1, 'must not duplicate partial output through failover');
    assert.equal(events.filter((event) => event.type === 'text_delta').map((event) => event.delta).join(''), 'partial');
  } finally {
    await mock.close();
  }
});

test('providers: providerState reports the active key label without crashing', async () => {
  const { providerState } = await import('../src/commands/providers.js');
  tempEnv('provider-state');
  const provider = { ...keyProvider(), tierLabel: 'Free tier' };
  addStoredCredential('mock', { key: 'first-secret', label: 'Work' });
  addStoredCredential('mock', { key: 'second-secret', label: 'Backup' });
  const st = providerState(provider, undefined);
  assert.equal(st.state, 'connected');
  assert.equal(st.credentialCount, 2);
  assert.equal(st.credential.key, 'second-secret', 'newest added key is active by design');
  assert.match(st.sourceLabel, /stored key \(Backup\) · 2 stored/);
  assert.ok(!st.sourceLabel.includes('secret'), 'label never leaks key material');
});

test('mentions: expansion attaches workspace files and refuses sensitive/outside/binary ones', async () => {
  const { expandFileMentions, listWorkspaceFiles, activeMention, filterMentionFiles } = await import('../src/util/mentions.js');
  tempEnv('mentions');
  const dir = process.env.LEMURIX_DATA_DIR;
  const ws = path.join(dir, 'ws');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'auth.js'), 'export function login() { return 42; }\n');
  fs.writeFileSync(path.join(ws, '.env'), 'API_KEY=supersecret\n');
  fs.writeFileSync(path.join(ws, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
  fs.writeFileSync(path.join(dir, 'outside.txt'), 'outside the workspace\n');
  fs.mkdirSync(path.join(ws, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');

  const ok = expandFileMentions('explain @src/auth.js please', { cwd: ws });
  assert.deepEqual(ok.attached, [{ path: 'src/auth.js', chars: 'export function login() { return 42; }\n'.length }]);
  assert.match(ok.text, /--- Attached file: src\/auth\.js ---/);
  assert.match(ok.text, /login\(\) \{ return 42; \}/);
  assert.equal(ok.text.startsWith('explain @src/auth.js please'), true);

  const refused = expandFileMentions('look at @.env and @../outside.txt and @blob.bin', { cwd: ws });
  assert.equal(refused.attached.length, 0);
  assert.match(refused.text, /@\.env \[not attached: credential-like file\]/);
  assert.match(refused.text, /outside\.txt \[not attached: outside the workspace\]/);
  assert.match(refused.text, /@blob\.bin \[not attached: binary file\]/);
  assert.ok(!refused.text.includes('supersecret'), 'secret content never enters the prompt');

  const missing = expandFileMentions('see @does/not-exist.js', { cwd: ws });
  assert.equal(missing.text, 'see @does/not-exist.js', 'missing paths pass through untouched');
  assert.deepEqual(missing.attached, []);
  assert.deepEqual(missing.skipped, []);

  const twice = expandFileMentions('@src/auth.js and again @src/auth.js', { cwd: ws });
  assert.equal(twice.attached.length, 1, 'repeated mentions attach once');

  const punct = expandFileMentions('check @src/auth.js.', { cwd: ws });
  assert.equal(punct.attached.length, 1, 'trailing sentence punctuation is not part of the path');

  const files = listWorkspaceFiles(ws);
  assert.ok(files.includes('src/auth.js'));
  assert.ok(!files.some((f) => f.includes('node_modules')), 'dependency folders are not indexed');

  assert.deepEqual(activeMention('hi @src/a', 9), { start: 3, query: 'src/a', end: 9 });
  assert.equal(activeMention('hi @src/a b', 11), null);
  assert.equal(activeMention('no mention here', 15), null);
  assert.equal(filterMentionFiles(['src/api.js', 'src/auth.js', 'test/auth.test.js'], 'auth')[0], 'src/auth.js');
});

test('mentions: TUI turn attaches file contents and keeps the typed prompt as display text', async () => {
  const { TuiApp } = await import('../src/ui/tui.js');
  const dir = tempEnv('mentions-tui');
  const ws = path.join(dir, 'ws');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'auth.js'), 'export const SECRET_HANDLER = true;\n');
  let seenBody = null;
  const mock = await startMock(async (req, res, body) => {
    if (req.url !== '/v1/chat/completions') return sendJson(res, 404, {});
    seenBody = body;
    return sendSSE(res, textAnswer(['looks good']));
  });
  let app = null;
  try {
    const provider = { ...keyProvider(), baseUrl: mock.url, custom: true, defaultContext: 32000 };
    const model = { id: 'mock-model', name: 'Mock', context: 32000, recommended: true, free: true, tools: true };
    const catalog = { providers: [provider], byProvider: { mock: { configured: true, source: 'live', models: [model] } } };
    addStoredCredential('mock', { key: 'one', label: 'One' });
    app = new TuiApp({
      parsed: { flags: {}, positionals: [] },
      ui: {},
      config: { model: 'auto', mode: 'auto', fallback: true, maxSteps: 2, temperature: 0.2, autoOrder: ['mock'], providers: {}, ui: {} },
      cwd: ws,
    });
    app.flush = () => {};
    app.cleanup = () => { app.disposed = true; clearTimeout(app._renderTimer); clearTimeout(app._toastTimer); };
    app.state.catalog = catalog;
    await app.startAgentTurn('explain @src/auth.js');
    const userMsg = app.session.messages.find((m) => m.role === 'user');
    assert.match(userMsg.content, /SECRET_HANDLER/);
    assert.match(userMsg.content, /--- Attached file: src\/auth\.js ---/);
    assert.equal(userMsg.displayText, 'explain @src/auth.js', 'transcript/replay show what the user typed');
    const userItem = app.state.items.find((i) => i.type === 'user');
    assert.equal(userItem.text, 'explain @src/auth.js');
    assert.ok(app.state.items.some((i) => i.type === 'notice' && /Attached 1 file: src\/auth\.js/.test(i.text)), 'attachment notice shown');
    assert.match(JSON.stringify(seenBody.messages), /SECRET_HANDLER/, 'model actually receives the file contents');
  } finally {
    app?.cleanup();
    await mock.close();
  }
});
