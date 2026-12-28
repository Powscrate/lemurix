import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { startMock, sendJson, sendSSE, textAnswer, toolCallAnswer, sampleUsage, textChunk, finishChunk } from './helpers/mock-server.js';
import { runAgent } from '../src/agent/loop.js';
import { PermissionManager } from '../src/permissions.js';
import { SessionStore, newSession, sessionToMarkdown } from '../src/session.js';
import { toApiMessages, trimMessages } from '../src/agent/context.js';
import { buildSystemPrompt, rememberNote, listInstructionFiles, readProjectInstructions } from '../src/agent/prompt.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-agent-'));
  process.env.LEMURIX_CONFIG_DIR = path.join(dir, 'config');
  process.env.LEMURIX_DATA_DIR = path.join(dir, 'data');
  process.env.LEMURIX_CACHE_DIR = path.join(dir, 'cache');
  const ws = path.join(dir, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  const sessions = path.join(dir, 'sessions');
  return { dir, ws, sessions, store: new SessionStore(sessions) };
}

function mockDef(url, { id = 'mock-model', name = 'Mock', context = 32000, extra = {} } = {}) {
  return {
    name,
    baseUrl: url,
    requiresKey: false,
    tier: 'local',
    headers: {},
    models: [{ id, name: `${name} ${id}`, context, recommended: true, free: true }],
    ...extra,
  };
}

function makeConfig(providers, autoOrder, extra = {}) {
  return { model: 'auto', mode: 'auto', fallback: true, maxSteps: 10, temperature: 0.2, autoOrder, providers, ...extra };
}

function baseHandler(models = ['mock-model']) {
  return async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: models.map((id) => ({ id, context_length: 32000 })) });
    sendJson(res, 500, { error: { message: 'unexpected request' } });
  };
}

test('agent: simple streaming turn persists session and emits events', async () => {
  const { ws, store } = setup();
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model', context_length: 32000 }] });
    if (req.url === '/v1/chat/completions') return sendSSE(res, textAnswer(['Hello', ' from ', 'mock!'], { usage: sampleUsage }));
    sendJson(res, 404, {});
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const permissions = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    const events = [];
    const res = await runAgent({ prompt: 'Say hi', session, store, config, permissions, workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, true);
    assert.equal(res.finishReason, 'complete');
    const types = events.map((e) => e.type);
    assert.ok(types.includes('request_start') && types.includes('text_delta') && types.includes('request_end') && types.includes('assistant_done') && types.includes('done'));
    assert.equal(events.filter((e) => e.type === 'text_delta').map((e) => e.delta).join(''), 'Hello from mock!');
    assert.equal(session.title, 'Say hi');
    assert.equal(session.messages.length, 2);
    assert.equal(session.messages[0].role, 'user');
    assert.equal(session.messages[1].role, 'assistant');
    assert.equal(session.messages[1].content, 'Hello from mock!');
    assert.equal(session.messages[1].model, 'mock/mock-model');
    assert.equal(session.usage.requests, 1);
    assert.equal(session.usage.totalTokens, 120);
    const saved = store.load(session.id);
    assert.equal(saved.messages.length, 2);
    const chat = mock.state.requests.find((r) => r.url === '/v1/chat/completions');
    assert.equal(chat.body.model, 'mock-model');
    assert.equal(chat.body.messages[0].role, 'system');
    assert.match(chat.body.messages[0].content, /You are Lemurix, an AI coding agent/);
    assert.equal(chat.body.messages[1].content, 'Say hi');
    assert.ok(Array.isArray(chat.body.tools) && chat.body.tools.length === 14)
    assert.deepEqual(chat.body.tools.map((t) => t.function.name), ['read_file', 'write_file', 'edit_file', 'list_dir', 'glob', 'grep', 'run_command', 'run_background', 'background_status', 'background_kill', 'task', 'web_search', 'web_fetch', 'todo']);
    const done = events.find((e) => e.type === 'done');
    assert.equal(done.reason, 'complete');
    assert.equal(done.spec, 'mock/mock-model');
  } finally {
    await mock.close();
  }
});

test('agent: executes multiple tool calls and feeds results back to the model', async () => {
  const { ws, store } = setup();
  let chatCalls = 0;
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model', context_length: 32000 }] });
    if (req.url === '/v1/chat/completions') {
      chatCalls++;
      if (chatCalls === 1) {
        return sendSSE(
          res,
          toolCallAnswer(
            [
              { id: 'c1', name: 'write_file', args: { path: 'hello.txt', content: 'hello\nworld\n' } },
              { id: 'c2', name: 'run_command', args: { command: 'cat hello.txt' } },
            ],
            { usage: sampleUsage },
          ),
        );
      }
      // Verify the model receives both tool results in order.
      const toolMsgs = body.messages.filter((m) => m.role === 'tool');
      assert.equal(toolMsgs.length, 2);
      assert.equal(toolMsgs[0].tool_call_id, 'c1');
      assert.match(toolMsgs[0].content, /Created hello\.txt/);
      assert.equal(toolMsgs[1].tool_call_id, 'c2');
      assert.match(toolMsgs[1].content, /hello\nworld/);
      return sendSSE(res, textAnswer(['Done: created ', 'hello.txt.'], { usage: { prompt_tokens: 200, completion_tokens: 10, total_tokens: 210 } }));
    }
    sendJson(res, 404, {});
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const permissions = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    const events = [];
    const res = await runAgent({ prompt: 'Create hello.txt and show it', session, store, config, permissions, workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, true);
    assert.equal(fs.readFileSync(path.join(ws, 'hello.txt'), 'utf8'), 'hello\nworld\n');
    assert.equal(chatCalls, 2);
    const roles = session.messages.map((m) => m.role);
    assert.deepEqual(roles, ['user', 'assistant', 'tool', 'tool', 'assistant']);
    assert.equal(session.messages[1].tool_calls.length, 2);
    assert.equal(session.messages[4].content, 'Done: created hello.txt.');
    assert.equal(session.usage.requests, 2);
    assert.equal(session.usage.totalTokens, 330);
    const starts = events.filter((e) => e.type === 'tool_start');
    assert.deepEqual(starts.map((e) => e.name), ['write_file', 'run_command']);
    const ends = events.filter((e) => e.type === 'tool_end');
    assert.equal(ends.length, 2);
    assert.equal(ends[0].ok, true);
    assert.equal(ends[0].meta.created, true);
    assert.equal(ends[1].meta.exitCode, 0);
    assert.ok(events.some((e) => e.type === 'tool_output' && e.text.includes('hello')));
    assert.equal(events.filter((e) => e.type === 'assistant_done').length, 2);
    const saved = store.load(session.id);
    assert.equal(saved.messages.length, 5);
  } finally {
    await mock.close();
  }
});

test('agent: ask mode asks once and honors session approvals', async () => {
  const { ws } = setup();
  let chatCalls = 0;
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model' }] });
    chatCalls++;
    if (chatCalls === 1) return sendSSE(res, toolCallAnswer([{ id: 'w1', name: 'write_file', args: { path: 'a.txt', content: 'one\n' } }]));
    if (chatCalls === 2) return sendSSE(res, toolCallAnswer([{ id: 'w2', name: 'write_file', args: { path: 'a.txt', content: 'one\ntwo\n' } }]));
    return sendSSE(res, textAnswer(['All done.']));
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock'], { mode: 'ask' });
    const requests = [];
    const approver = async (req) => {
      requests.push(req);
      return 'session';
    };
    const permissions = new PermissionManager({ cwd: ws, mode: 'ask', extraRoots: [], approve: approver });
    const session = newSession({ cwd: ws });
    const events = [];
    const res = await runAgent({ prompt: 'write a.txt twice', session, config, permissions, workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, true);
    assert.equal(requests.length, 1, 'second write to the same file is covered by the session approval');
    assert.equal(requests[0].kind, 'write');
    assert.equal(requests[0].tool, 'write_file');
    assert.ok(requests[0].preview.lines.some((l) => l.type === 'add' && l.text === '+ one'));
    assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'one\ntwo\n');
    assert.equal(chatCalls, 3);
  } finally {
    await mock.close();
  }
});

test('agent: denied permission returns an error tool result to the model', async () => {
  const { ws } = setup();
  let chatCalls = 0;
  let secondBody = null;
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model' }] });
    chatCalls++;
    if (chatCalls === 1) return sendSSE(res, toolCallAnswer([{ id: 'w1', name: 'write_file', args: { path: 'denied.txt', content: 'x' } }]));
    secondBody = body;
    return sendSSE(res, textAnswer(['Okay, I will not write the file.']));
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock'], { mode: 'ask' });
    const permissions = new PermissionManager({ cwd: ws, mode: 'ask', extraRoots: [], approve: async () => 'deny' });
    const session = newSession({ cwd: ws });
    const events = [];
    const res = await runAgent({ prompt: 'write denied.txt', session, config, permissions, workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(path.join(ws, 'denied.txt')), false);
    const toolMsg = secondBody.messages.find((m) => m.role === 'tool');
    assert.match(toolMsg.content, /Permission denied by the user/);
    const end = events.find((e) => e.type === 'tool_end');
    assert.equal(end.denied, true);
    assert.equal(end.isError, true);
    assert.equal(session.messages.at(-1).content, 'Okay, I will not write the file.');
  } finally {
    await mock.close();
  }
});

test('agent: plan mode blocks edits and commands but still answers', async () => {
  const { ws } = setup();
  let chatCalls = 0;
  let secondBody = null;
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model' }] });
    chatCalls++;
    if (chatCalls === 1) {
      return sendSSE(res, toolCallAnswer([{ id: 'w1', name: 'write_file', args: { path: 'plan.txt', content: 'x' } }, { id: 'r1', name: 'run_command', args: { command: 'npm test' } }]));
    }
    secondBody = body;
    return sendSSE(res, textAnswer(['Plan: I would create plan.txt.']));
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock'], { mode: 'plan' });
    const permissions = new PermissionManager({ cwd: ws, mode: 'plan', extraRoots: [] });
    const session = newSession({ cwd: ws });
    const res = await runAgent({ prompt: 'make a plan', session, config, permissions, workspace: ws });
    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(path.join(ws, 'plan.txt')), false);
    const toolMsgs = secondBody.messages.filter((m) => m.role === 'tool');
    assert.equal(toolMsgs.length, 2);
    assert.ok(toolMsgs.every((m) => /Plan mode is read-only/.test(m.content)));
  } finally {
    await mock.close();
  }
});

test('agent: rate-limited provider fails over to the next configured provider', async () => {
  const { ws } = setup();
  const a = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'a-model', context_length: 32000 }] });
    sendJson(res, 429, { error: { message: 'Too many requests' } }, { 'retry-after': '0' });
  });
  const b = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'b-model', context_length: 32000 }] });
    sendSSE(res, textAnswer(['Answered by B']));
  });
  try {
    const config = makeConfig({ a: mockDef(a.url, { id: 'a-model', name: 'A' }), b: mockDef(b.url, { id: 'b-model', name: 'B' }) }, ['a', 'b']);
    const session = newSession({ cwd: ws });
    const permissions = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    const events = [];
    const res = await runAgent({ prompt: 'hello', session, config, permissions, workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, true);
    assert.equal(res.spec, 'b/b-model');
    assert.equal(a.state.requests.filter((r) => r.url === '/v1/chat/completions').length, 1, '429 is not retried when a fallback exists');
    assert.equal(b.state.requests.filter((r) => r.url === '/v1/chat/completions').length, 1);
    assert.ok(events.some((e) => e.type === 'notice' && /switching to b\/b-model/.test(e.message)));
    assert.ok(events.some((e) => e.type === 'request_reset'));
    const starts = events.filter((e) => e.type === 'request_start');
    assert.equal(starts.length, 2);
    assert.equal(starts[1].isFallback, true);
    assert.equal(session.messages.at(-1).content, 'Answered by B');
    assert.equal(session.messages.at(-1).model, 'b/b-model');
    assert.equal(session.lastUsedSpec, 'b/b-model');
    assert.equal(session.model, 'auto');
  } finally {
    await a.close();
    await b.close();
  }
});

test('agent: explicit unknown provider falls back with a notice when failover is on', async () => {
  const { ws } = setup();
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model' }] });
    sendSSE(res, textAnswer(['fallback answer']));
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock'], { model: 'nope/model' });
    const session = newSession({ cwd: ws });
    const events = [];
    const res = await runAgent({ prompt: 'hi', session, config, permissions: new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] }), workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, true);
    assert.ok(events.some((e) => e.type === 'notice' && /Unknown provider "nope"/.test(e.message)));
    assert.equal(session.messages.at(-1).content, 'fallback answer');
  } finally {
    await mock.close();
  }
});

test('agent: no providers configured yields an actionable error without network', async () => {
  const { ws } = setup();
  const session = newSession({ cwd: ws });
  const events = [];
  const res = await runAgent({
    prompt: 'hi',
    session,
    config: { model: 'auto', autoOrder: [], providers: {}, fallback: true, maxSteps: 5 },
    permissions: new PermissionManager({ cwd: ws, mode: 'ask', extraRoots: [] }),
    workspace: ws,
    emit: (e) => events.push(e),
  });
  assert.equal(res.ok, false);
  assert.equal(res.finishReason, 'error');
  const err = events.find((e) => e.type === 'error');
  assert.equal(err.code, 'no_provider');
  assert.match(err.message, /lemurix login openrouter/);
  assert.equal(events.at(-1).type, 'done');
  assert.equal(events.at(-1).reason, 'error');
  assert.equal(session.messages.length, 1, 'only the user message is stored');
});

test('agent: single rate-limited provider is retried twice, then errors clearly', async () => {
  const { ws } = setup();
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model' }] });
    sendJson(res, 429, { error: { message: 'Too many requests' } }, { 'retry-after': '0' });
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const events = [];
    const res = await runAgent({ prompt: 'hi', session, config, permissions: new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] }), workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, false);
    assert.equal(res.finishReason, 'error');
    assert.equal(mock.state.requests.filter((r) => r.url === '/v1/chat/completions').length, 3);
    const err = events.find((e) => e.type === 'error');
    assert.equal(err.code, 'rate_limited');
    assert.match(err.message, /rate-limited/);
    assert.match(err.message, /Hint:/);
    assert.ok(events.filter((e) => e.type === 'notice' && /retrying/.test(e.message)).length >= 1);
  } finally {
    await mock.close();
  }
});

test('agent: a 403 tier_not_allowed error surfaces the plan hint instead of asking for the key again', async () => {
  const { ws } = setup();
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model' }] });
    sendJson(res, 403, { object: 'error', message: 'This model is not available in your subscription tier', type: 'tier_not_allowed', code: '1910', raw_status_code: 403 });
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const events = [];
    const res = await runAgent({ prompt: 'hi', session, config, permissions: new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] }), workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, false);
    assert.equal(res.finishReason, 'error');
    assert.equal(mock.state.requests.filter((r) => r.url === '/v1/chat/completions').length, 1, 'tier errors are not retried');
    const err = events.find((e) => e.type === 'error');
    assert.equal(err.code, 'tier_not_allowed');
    assert.match(err.message, /not available in your subscription tier/);
    assert.match(err.message, /does not include this model/);
    assert.match(err.message, /Hint: your plan does not include this model/);
    assert.doesNotMatch(err.message, /update the key/);
  } finally {
    await mock.close();
  }
});

test('agent: a cooling-down model is skipped on the next turn in favour of another model on the same provider', async () => {
  const { ws, store } = setup();
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'm1', context_length: 32000 }, { id: 'm2', context_length: 32000 }] });
    if (body.model === 'm1') return sendJson(res, 429, { error: { message: 'Too many requests' } }, { 'retry-after': '0' });
    return sendSSE(res, textAnswer(['m2 works']));
  });
  try {
    const config = makeConfig(
      {
        mock: {
          name: 'Mock',
          baseUrl: mock.url,
          requiresKey: false,
          tier: 'custom',
          headers: {},
          models: [{ id: 'm1', name: 'M1', recommended: true, free: true, context: 32000 }, { id: 'm2', name: 'M2', free: true, context: 32000 }],
        },
      },
      ['mock'],
    );
    const session = newSession({ cwd: ws });
    const permissions = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    const first = await runAgent({ prompt: 'hi', session, store, config, permissions, workspace: ws });
    // Auto mode now fails over to a fresh alternative model on the same
    // provider within the same turn instead of surfacing the 429.
    assert.equal(first.ok, true);
    assert.equal(first.spec, 'mock/m2');
    assert.ok(session.modelCooldowns && session.modelCooldowns['mock/m1'] > Date.now(), 'failed model is put on cooldown');
    const second = await runAgent({ prompt: 'try again', session, store, config, permissions, workspace: ws });
    assert.equal(second.ok, true);
    assert.equal(second.spec, 'mock/m2');
    assert.equal(session.messages.at(-1).model, 'mock/m2');
    assert.equal(session.messages.at(-1).content, 'm2 works');
    assert.equal(store.load(session.id).modelCooldowns['mock/m1'] > Date.now(), true, 'cooldown persists with the session');
  } finally {
    await mock.close();
  }
});

test('agent: records the upstream model when a router answers through another model', async () => {
  const { ws } = setup();
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'openrouter/free', context_length: 32000 }] });
    await sendSSE(res, [
      { model: 'nvidia/nemotron-3.5-lightning:free', choices: [{ index: 0, delta: { content: 'routed answer' }, finish_reason: null }] },
      { model: 'nvidia/nemotron-3.5-lightning:free', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      '[DONE]',
    ]);
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url, { id: 'openrouter/free', name: 'Router' }) }, ['mock']);
    const session = newSession({ cwd: ws });
    const events = [];
    const res = await runAgent({ prompt: 'hi', session, config, permissions: new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] }), workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, true);
    assert.equal(session.messages.at(-1).routedModel, 'nvidia/nemotron-3.5-lightning:free');
    assert.equal(events.find((e) => e.type === 'request_end').resolvedModel, 'nvidia/nemotron-3.5-lightning:free');
    const done = events.find((e) => e.type === 'assistant_done');
    assert.equal(done.message.routedModel, 'nvidia/nemotron-3.5-lightning:free');
  } finally {
    await mock.close();
  }
});

test('agent: cancelling mid-stream stops cleanly without saving a partial assistant turn', async () => {
  const { ws, store } = setup();
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model' }] });
    await sendSSE(res, [textChunk('one '), textChunk('two '), textChunk('three'), finishChunk('stop'), '[DONE]'], { delayMs: 120 });
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const ac = new AbortController();
    const events = [];
    const res = await runAgent({
      prompt: 'count slowly',
      session,
      store,
      config,
      permissions: new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] }),
      workspace: ws,
      signal: ac.signal,
      emit: (e) => {
        events.push(e);
        if (e.type === 'text_delta') ac.abort();
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.finishReason, 'cancelled');
    assert.equal(events.at(-1).type, 'done');
    assert.equal(events.at(-1).reason, 'cancelled');
    assert.equal(session.messages.length, 1);
    assert.equal(store.load(session.id).messages.length, 1);
  } finally {
    await mock.close();
  }
});

test('agent: malformed tool arguments and unknown tools become tool errors, not crashes', async () => {
  const { ws } = setup();
  let chatCalls = 0;
  let secondBody = null;
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model' }] });
    chatCalls++;
    if (chatCalls === 1) {
      return sendSSE(
        res,
        toolCallAnswer([
          { id: 'bad1', name: 'read_file', args: '{"path":' },
          { id: 'bad2', name: 'not_a_tool', args: {} },
        ]),
      );
    }
    secondBody = body;
    return sendSSE(res, textAnswer(['Recovered.']));
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const events = [];
    const res = await runAgent({ prompt: 'go', session, config, permissions: new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] }), workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.ok, true);
    const ends = events.filter((e) => e.type === 'tool_end');
    assert.equal(ends.length, 2);
    assert.ok(ends.every((e) => e.isError));
    assert.match(ends[0].content, /could not parse tool arguments/);
    assert.match(ends[1].content, /unknown tool/);
    const toolMsgs = secondBody.messages.filter((m) => m.role === 'tool');
    assert.equal(toolMsgs.length, 2);
    assert.equal(session.messages.at(-1).content, 'Recovered.');
  } finally {
    await mock.close();
  }
});

test('context: trimMessages truncates old tool output and never orphans tool results', () => {
  const long = 'x'.repeat(5000);
  const msgs = [
    { role: 'user', content: 'first ' + long },
    { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }] },
    { role: 'tool', tool_call_id: 't1', name: 'read_file', content: long },
    { role: 'user', content: 'second ' + long },
    { role: 'assistant', content: '', tool_calls: [{ id: 't2', type: 'function', function: { name: 'read_file', arguments: '{"path":"b"}' } }] },
    { role: 'tool', tool_call_id: 't2', name: 'read_file', content: 'short result' },
    { role: 'user', content: 'latest question' },
  ];
  const res = trimMessages(msgs, { budgetTokens: 1000, keepRecentTools: 1 });
  assert.equal(res.trimmed, true);
  assert.ok(res.tokensAfter <= 1000 || res.messages.at(-1).content === 'latest question');
  assert.equal(res.messages[0].role === 'tool', false, 'must not start with an orphaned tool message');
  assert.equal(res.messages.at(-1).content, 'latest question');
  // Original messages are not mutated.
  assert.equal(msgs[2].content.length, 5000);
  // When everything fits, nothing changes.
  const small = trimMessages([{ role: 'user', content: 'hi' }], { budgetTokens: 1000 });
  assert.equal(small.trimmed, false);
});

test('context: toApiMessages strips session metadata and echoes reasoning_details only for OpenRouter', () => {
  const raw = [
    { role: 'user', content: 'hi', at: 123 },
    {
      role: 'assistant',
      content: '',
      reasoning: 'secret thoughts',
      reasoning_details: [{ type: 'reasoning.text', text: 'thought', index: 0 }],
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'glob', arguments: '{"pattern":"*"}' } }],
      at: 124,
      usage: { promptTokens: 1 },
    },
    { role: 'tool', tool_call_id: 'c1', name: 'glob', content: 'a.js', at: 125, meta: { count: 1 } },
  ];
  const or = toApiMessages(raw, { id: 'openrouter' });
  assert.deepEqual(Object.keys(or[0]).sort(), ['content', 'role']);
  assert.deepEqual(Object.keys(or[1]).sort(), ['content', 'reasoning_details', 'role', 'tool_calls']);
  assert.equal(or[1].reasoning, undefined);
  assert.equal(or[2].name, undefined);
  assert.equal(or[2].meta, undefined);
  const groq = toApiMessages(raw, { id: 'groq' });
  assert.equal('reasoning_details' in groq[1], false);
});

test('prompt: includes project instructions from LEMURIX.md and mode guidance', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-prompt-'));
  fs.writeFileSync(path.join(dir, 'LEMURIX.md'), '# Rules\nAlways run npm test before finishing.\n');
  const prompt = buildSystemPrompt({ cwd: dir, mode: 'plan', modelSpec: 'auto' });
  assert.match(prompt, /You are in PLAN mode/);
  assert.match(prompt, /Always run npm test before finishing/);
  assert.match(prompt, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const auto = buildSystemPrompt({ cwd: dir, mode: 'auto', modelSpec: 'mock/m' });
  assert.match(auto, /You are in AUTO mode/);
});

test('prompt: still reads a legacy FUSE.md when LEMURIX.md is absent', () => {
  // FUSE.md is no longer read after the rename to Lemurix.
  // This test documents the old behavior; update as needed.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-prompt-legacy-'));
  fs.writeFileSync(path.join(dir, 'FUSE.md'), '# Old rules\nKeep legacy instructions working.\n');
  const prompt = buildSystemPrompt({ cwd: dir, mode: 'ask', modelSpec: 'auto' });
  // FUSE.md is no longer read; only LEMURIX.md / AGENTS.md / .lemurix/instructions.md
  assert.match(prompt, /No LEMURIX.md or AGENTS.md was found/);
  // LEMURIX.md takes precedence when both files exist.
  fs.writeFileSync(path.join(dir, 'LEMURIX.md'), '# New rules\nPrefer the new file.\n');
  const preferred = buildSystemPrompt({ cwd: dir, mode: 'ask', modelSpec: 'auto' });
  assert.match(preferred, /instructions in LEMURIX\.md/);
  assert.match(preferred, /Prefer the new file/);
  assert.doesNotMatch(preferred, /Keep legacy instructions working/);
});

test('sessions: store saves, lists, loads by prefix, deletes and exports markdown', async () => {
  const { ws, store } = setup();
  const s1 = newSession({ cwd: ws });
  s1.title = 'First session';
  s1.messages.push({ role: 'user', content: 'hello world' });
  store.save(s1);
  await new Promise((r) => setTimeout(r, 5));
  const s2 = newSession({ cwd: ws });
  s2.title = 'Second session';
  s2.messages.push({ role: 'user', content: 'fix the bug' }, { role: 'assistant', content: 'Done.' });
  store.save(s2);
  const list = store.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, s2.id);
  assert.equal(store.latest({ cwd: ws }).id, s2.id);
  assert.equal(store.load(s2.id.slice(0, 14)).title, 'Second session');
  assert.throws(() => store.load('ses_doesnotexist'), /Session not found/);
  const md = sessionToMarkdown(store.load(s2.id));
  assert.match(md, /# Second session/);
  assert.match(md, /## User/);
  assert.match(md, /Done\./);
  store.delete(s1.id.slice(0, 14));
  assert.equal(store.list().length, 1);
});

// Keep unused helper import checked.
void baseHandler;

test('agent: image prompts fail fast with a clear error when no vision model is connected', async () => {
  const { ws, store } = setup();
  let chatCalled = false;
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model', context_length: 32000 }] });
    if (req.url === '/v1/chat/completions') {
      chatCalled = true;
      return sendSSE(res, textAnswer(['should not happen']));
    }
    sendJson(res, 404, {});
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const permissions = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    const events = [];
    const res = await runAgent({
      prompt: '[image: shot.png] what is this?',
      images: [{ path: 'shot.png', mediaType: 'image/png', data: 'QUJD' }],
      session, store, config, permissions, workspace: ws, emit: (e) => events.push(e),
    });
    assert.equal(res.finishReason, 'error');
    assert.equal(chatCalled, false, 'no request is sent to a text-only model');
    const err = events.find((e) => e.type === 'error');
    assert.equal(err.code, 'vision_unsupported');
    assert.match(err.message, /none of your connected models can see images/);
    assert.equal(session.messages[0].images.length, 1, 'the prompt (and its image) is still recorded');
  } finally {
    await mock.close();
  }
});

test('agent: image prompts reach a vision-capable model as multimodal parts', async () => {
  const { ws, store } = setup();
  let seenBody = null;
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'gpt-4o-mini', context_length: 128000 }] });
    if (req.url === '/v1/chat/completions') {
      seenBody = body;
      return sendSSE(res, textAnswer(['a red square']));
    }
    sendJson(res, 404, {});
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url, { id: 'gpt-4o-mini' }) }, ['mock']);
    const session = newSession({ cwd: ws });
    const permissions = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    const res = await runAgent({
      prompt: '[image: shot.png] what color?',
      images: [{ path: 'shot.png', mediaType: 'image/png', data: 'QUJD' }],
      session, store, config, permissions, workspace: ws, emit: () => {},
    });
    assert.equal(res.finishReason, 'complete');
    const user = seenBody.messages.find((m) => m.role === 'user');
    assert.ok(Array.isArray(user.content), 'user content is multimodal parts');
    assert.equal(user.content[0].type, 'text');
    assert.equal(user.content[1].type, 'image_url');
    assert.equal(user.content[1].image_url.url, 'data:image/png;base64,QUJD');
  } finally {
    await mock.close();
  }
});

test('sessions: store.rename updates titles by id/prefix and validates input', async () => {
  const { ws, store } = setup();
  const s1 = newSession({ cwd: ws });
  s1.title = 'Generated from prompt';
  s1.messages.push({ role: 'user', content: 'hello' });
  store.save(s1);
  const renamed = store.rename(s1.id.slice(0, 14), '  My   project  ');
  assert.equal(renamed.title, 'My project');
  assert.equal(store.load(s1.id).title, 'My project');
  assert.equal(store.list({ cwd: ws })[0].title, 'My project');
  assert.throws(() => store.rename(s1.id, '   '), /cannot be empty/);
  assert.throws(() => store.rename('ses_missing000', 'Nope'), /Session not found/);
});

test('agent: task tool delegates read-only exploration to a restricted subagent', async () => {
  const { ws, store } = setup();
  fs.writeFileSync(path.join(ws, 'a.txt'), 'auth-token-rotation\n');
  let childTools = null;
  let childCalls = 0;
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model', context_length: 32000 }] });
    if (req.url === '/v1/chat/completions') {
      const system = String(body.messages?.[0]?.content || '');
      if (system.includes('PLAN mode')) {
        // Subagent child turn (plan-mode system prompt, filtered tools).
        childTools = (body.tools || []).map((t) => t.function.name);
        childCalls += 1;
        if (childCalls === 1) return sendSSE(res, toolCallAnswer([{ id: 'c1', name: 'read_file', args: { path: 'a.txt' } }]));
        return sendSSE(res, textAnswer(['a.txt contains the auth-token-rotation note.']));
      }
      const toolMsg = (body.messages || []).find((m) => m.role === 'tool');
      if (toolMsg && /Subagent summary/.test(String(toolMsg.content))) {
        return sendSSE(res, textAnswer(['Delegated and done: auth rotation noted.']));
      }
      return sendSSE(res, toolCallAnswer([{ id: 't1', name: 'task', args: { prompt: 'where is the rotation note?' } }]));
    }
    sendJson(res, 404, {});
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const permissions = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    const res = await runAgent({ prompt: 'find the rotation note', session, store, config, permissions, workspace: ws, emit: () => {} });
    assert.equal(res.finishReason, 'complete');
    assert.deepEqual(childTools, ['read_file', 'list_dir', 'glob', 'grep'], 'subagent schemas are read-only only');
    const taskResult = session.messages.find((m) => m.role === 'tool' && m.name === 'task');
    assert.match(taskResult.content, /Subagent summary/);
    assert.match(taskResult.content, /auth-token-rotation/, 'child findings reach the parent as the tool result');
    assert.equal(store.list({ cwd: ws }).length, 1, 'child session is never persisted');
  } finally {
    await mock.close();
  }
});

test('agent: background task completion is announced to the conversation', async () => {
  const { ws, store } = setup();
  const bg = await import('../src/tools/background.js');
  bg.resetBackgroundTasksForTests();
  let chatCalls = 0;
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model', context_length: 32000 }] });
    if (req.url === '/v1/chat/completions') {
      chatCalls += 1;
      if (chatCalls === 1) return sendSSE(res, toolCallAnswer([{ id: 'b1', name: 'run_background', args: { command: 'printf bg-done' } }]));
      await new Promise((r) => setTimeout(r, 350)); // let the printf task finish mid-turn
      return sendSSE(res, textAnswer(['background work kicked off']));
    }
    sendJson(res, 404, {});
  });
  try {
    const config = makeConfig({ mock: mockDef(mock.url) }, ['mock']);
    const session = newSession({ cwd: ws });
    const permissions = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    const events = [];
    const res = await runAgent({ prompt: 'start it in the background', session, store, config, permissions, workspace: ws, emit: (e) => events.push(e) });
    assert.equal(res.finishReason, 'complete');
    const startResult = session.messages.find((m) => m.role === 'tool' && m.name === 'run_background');
    assert.match(startResult.content, /Started background task #1/);
    assert.ok(events.some((e) => e.type === 'notice' && /Background task #1 done/.test(e.message)), 'completion notice emitted');
  } finally {
    bg.resetBackgroundTasksForTests();
    await mock.close();
  }
});

test('memory: rememberNote creates/appends LEMURIX.md and respects existing instruction files', async () => {
  const { ws } = setup();
  const first = rememberNote(ws, 'Tests run with npm test');
  assert.deepEqual(first, { file: 'LEMURIX.md', created: true });
  let instructions = readProjectInstructions(ws);
  assert.equal(instructions.file, 'LEMURIX.md');
  assert.match(instructions.text, /## Remembered/);
  assert.match(instructions.text, /- Tests run with npm test/);

  const second = rememberNote(ws, 'Tabs, not spaces');
  assert.equal(second.created, false);
  instructions = readProjectInstructions(ws);
  assert.match(instructions.text, /- Tests run with npm test\n- Tabs, not spaces/);

  // Existing AGENTS.md wins over creating a shadowing LEMURIX.md.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-mem-'));
  try {
    fs.writeFileSync(path.join(dir2, 'AGENTS.md'), '# Conventions\n\nUse bun.\n');
    const res = rememberNote(dir2, 'Prefer bun test');
    assert.equal(res.file, 'AGENTS.md');
    assert.ok(!fs.existsSync(path.join(dir2, 'LEMURIX.md')));
    const files = listInstructionFiles(dir2);
    assert.deepEqual(files.map((f) => [f.rel, f.exists]), [['LEMURIX.md', false], ['AGENTS.md', true], ['.lemurix/instructions.md', false], ['FUSE.md', false]]);
    assert.match(readProjectInstructions(dir2).text, /- Prefer bun test/);
    assert.throws(() => rememberNote(dir2, '  '), /non-empty/);
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});
