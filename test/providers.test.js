import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { startMock, sendJson, sendSSE, textChunk, finishChunk, sampleUsage, textAnswer, toolCallAnswer } from './helpers/mock-server.js';
import { getProviders, getProvider, BUILTIN_PROVIDERS, isToolCapableModelId, modelSupportsTools, PROVIDER_ORDER,
} from '../src/providers/registry.js';
import { fetchOpenRouterFreeModels as fetchOR, fetchFreeToolModels, fetchOvhFreeToolModels, modelsForProvider, getCatalog } from '../src/providers/catalog.js';
import { streamChat, listModels, validateCredential } from '../src/providers/client.js';
import { ProviderError, errorFromResponse } from '../src/providers/errors.js';
import { healthFile, healthSnapshot } from '../src/health.js';
import { loadConfig } from '../src/config.js';
import { resolveCandidates } from '../src/providers/router.js';

function provider(overrides = {}) {
  return { id: 'mock', name: 'Mock Provider', baseUrl: 'https://example.invalid/v1', headers: {}, tier: 'local', local: true, requiresKey: false, envKeys: [], staticModels: [], ...overrides };
}

test('registry: built-in providers include Mistral and free options, custom providers load from config', () => {
  const ids = BUILTIN_PROVIDERS.map((p) => p.id);
  for (const id of ['openrouter', 'gemini', 'groq', 'cerebras', 'sambanova', 'mistral', 'cohere', 'nvidia', 'cloudflare', 'ollama', 'lmstudio']) {
    assert.ok(ids.includes(id), `missing provider ${id}`);
  }
  assert.ok(!ids.includes('github'), 'retired GitHub Models must not be listed');
  const mistral = getProvider('mistral', {});
  assert.match(mistral.baseUrl, /api\.mistral\.ai\/v1/);
  assert.ok(mistral.staticModels.some((m) => m.id === 'mistral-5-flash'));
  const providers = getProviders({
    providers: {
      mygw: { baseUrl: 'https://gw.example/v1', requiresKey: true, envKeys: ['MYGW_KEY'], models: ['fast-model', { id: 'big-model', context: 64000, free: true }] },
      ollama: { enabled: false },
      openrouter: { headers: { 'X-Custom': '1' }, models: ['extra/model:free'] },
    },
  });
  assert.ok(!providers.some((p) => p.id === 'ollama'));
  const gw = providers.find((p) => p.id === 'mygw');
  assert.equal(gw.baseUrl, 'https://gw.example/v1');
  assert.equal(gw.requiresKey, true);
  assert.deepEqual(gw.staticModels.map((m) => m.id), ['fast-model', 'big-model']);
  const or = providers.find((p) => p.id === 'openrouter');
  assert.equal(or.headers['X-Custom'], '1');
  assert.equal(or.headers['X-Title'], 'Lemurix');
  assert.equal(or.staticModels[0].id, 'extra/model:free');
});

test('client: streamChat streams text, assembles tool calls and sends expected payload', async () => {
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/chat/completions') {
      await sendSSE(res, textAnswer(['Hello', ', ', 'world!'], { usage: sampleUsage }));
    } else sendJson(res, 404, { error: { message: 'nope' } });
  });
  try {
    const events = [];
    const prov = provider({ id: 'acme', name: 'Acme', baseUrl: mock.url, headers: { 'X-Test': 'yes' } });
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }];
    const tools = [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } } }];
    const result = await streamChat({
      provider: prov,
      credential: { key: 'secret-key' },
      model: 'acme-1',
      messages,
      tools,
      temperature: 0.2,
      onEvent: (e) => events.push(e),
    });
    assert.equal(result.content, 'Hello, world!');
    assert.equal(result.finishReason, 'stop');
    assert.deepEqual(result.usage, { promptTokens: 100, completionTokens: 20, totalTokens: 120, cachedTokens: 0 });
    assert.deepEqual(events.filter((e) => e.type === 'text').map((e) => e.text), ['Hello', ', ', 'world!']);
    const sent = mock.state.requests[0];
    assert.equal(sent.headers.authorization, 'Bearer secret-key');
    assert.equal(sent.headers['x-test'], 'yes');
    assert.equal(sent.headers['content-type'], 'application/json');
    assert.equal(sent.body.model, 'acme-1');
    assert.equal(sent.body.stream, true);
    assert.deepEqual(sent.body.stream_options, { include_usage: true });
    assert.equal(sent.body.temperature, 0.2);
    assert.equal(sent.body.tools[0].function.name, 'read_file');
    assert.equal(sent.body.tool_choice, 'auto');
  } finally {
    await mock.close();
  }
});

test('client: streamChat assembles fragmented tool calls, reasoning and reasoning_details', async () => {
  const mock = await startMock(async (req, res) => {
    await sendSSE(res, [
      { choices: [{ index: 0, delta: { reasoning: 'Let me think', reasoning_details: [{ type: 'reasoning.text', text: 'Let me think', index: 0 }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { content: 'Checking… ' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.js"}' } }, { index: 1, id: 'call_b', type: 'function', function: { name: 'run_command', arguments: '{"command":"ls"}' } }] }, finish_reason: null }] },
      finishChunk('tool_calls'),
      '[DONE]',
    ]);
  });
  try {
    const events = [];
    const result = await streamChat({ provider: provider({ baseUrl: mock.url }), credential: {}, model: 'm', messages: [{ role: 'user', content: 'x' }], onEvent: (e) => events.push(e) });
    assert.equal(result.content, 'Checking… ');
    assert.equal(result.reasoning, 'Let me think');
    assert.equal(result.reasoningDetails.length, 1);
    assert.equal(result.finishReason, 'tool_calls');
    assert.equal(result.toolCalls.length, 2);
    assert.deepEqual(result.toolCalls[0], { id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } });
    assert.deepEqual(result.toolCalls[1], { id: 'call_b', type: 'function', function: { name: 'run_command', arguments: '{"command":"ls"}' } });
    assert.ok(events.some((e) => e.type === 'reasoning' && e.text === 'Let me think'));
    assert.ok(events.some((e) => e.type === 'text' && e.text === 'Checking… '));
  } finally {
    await mock.close();
  }
});

test('client: streamChat retries without unsupported stream_options and temperature', async () => {
  const mock = await startMock(async (req, res, body) => {
    if (body.stream_options) return sendJson(res, 400, { error: { message: 'Unknown field: stream_options' } });
    if (body.temperature !== undefined) return sendJson(res, 400, { error: { message: 'temperature is not supported for this model' } });
    await sendSSE(res, textAnswer(['ok']));
  });
  try {
    const result = await streamChat({
      provider: provider({ baseUrl: mock.url }),
      credential: {},
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.4,
    });
    assert.equal(result.content, 'ok');
    assert.equal(mock.state.calls, 3);
    assert.equal('stream_options' in mock.state.requests[2].body, false);
    assert.equal('temperature' in mock.state.requests[2].body, false);
  } finally {
    await mock.close();
  }
});

test('client: streamChat reports the resolved upstream model from router providers', async () => {
  const mock = await startMock(async (req, res) => {
    await sendSSE(res, [
      { model: 'nvidia/nemotron-3.5-lightning:free', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] },
      { model: 'nvidia/nemotron-3.5-lightning:free', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      '[DONE]',
    ]);
  });
  try {
    const result = await streamChat({ provider: provider({ baseUrl: mock.url }), credential: {}, model: 'openrouter/free', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(result.content, 'ok');
    assert.equal(result.resolvedModel, 'nvidia/nemotron-3.5-lightning:free');
  } finally {
    await mock.close();
  }
});

test('client: streamChat also accepts non-streaming JSON and tool_calls in a message', async () => {
  const mock = await startMock(async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'glob', arguments: '{"pattern":"*.js"}' } }] } }], usage: sampleUsage }));
  });
  try {
    const result = await streamChat({ provider: provider({ baseUrl: mock.url }), credential: {}, model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0].function.name, 'glob');
    assert.equal(result.finishReason, 'tool_calls');
    assert.equal(result.usage.totalTokens, 120);
  } finally {
    await mock.close();
  }
});

test('client: errors are classified (429, 401, network, aborted)', async () => {
  const mock = await startMock(async (req, res, body) => {
    if (body?.model === 'rate') return sendJson(res, 429, { error: { message: 'Too many requests' } }, { 'retry-after': '2' });
    if (body?.model === 'auth') return sendJson(res, 401, { error: { message: 'Invalid API key sk-abcdefghijklmnop' } });
    if (body?.model === 'nomodel') return sendJson(res, 404, { error: { message: 'The model does not exist' } });
    if (body?.model === 'slow') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify(textChunk('partial'))}\n\n`);
      return;
    }
    sendJson(res, 200, {});
  });
  try {
    const prov = provider({ baseUrl: mock.url });
    await assert.rejects(
      () => streamChat({ provider: prov, credential: {}, model: 'rate', messages: [{ role: 'user', content: 'x' }] }),
      (err) => err instanceof ProviderError && err.code === 'rate_limited' && err.status === 429 && err.retryable === true && err.retryAfter === 2 && /rate-limited/.test(err.message),
    );
    await assert.rejects(
      () => streamChat({ provider: prov, credential: {}, model: 'auth', messages: [{ role: 'user', content: 'x' }] }),
      (err) => err.code === 'auth_error' && err.status === 401 && !err.message.includes('sk-abcdefghijklmnop') && /lemurix login mock/.test(err.message),
    );
    await assert.rejects(
      () => streamChat({ provider: prov, credential: {}, model: 'nomodel', messages: [{ role: 'user', content: 'x' }] }),
      (err) => err.code === 'model_not_found',
    );
    // Abort mid-stream.
    const ac = new AbortController();
    const p = streamChat({
      provider: prov,
      credential: {},
      model: 'slow',
      messages: [{ role: 'user', content: 'x' }],
      signal: ac.signal,
      onEvent: (e) => {
        if (e.type === 'text') ac.abort();
      },
    });
    await assert.rejects(p, (err) => err.name === 'AbortError' || err.code === 'aborted');
  } finally {
    await mock.close();
  }
  // Connection refused after the mock is closed.
  await assert.rejects(
    () => streamChat({ provider: provider({ baseUrl: mock.url }), credential: {}, model: 'm', messages: [{ role: 'user', content: 'x' }] }),
    (err) => err instanceof ProviderError && err.code === 'network_error' && /Is the server running|Connection/.test(err.message),
  );
});

test('errors: HTTP 403 tier_not_allowed from Mistral is not misreported as a bad API key', () => {
  const mistral = provider({ id: 'mistral', name: 'Mistral AI', tier: 'freemium' });
  const h = new Headers();
  const tier = errorFromResponse({
    status: 403,
    headers: h,
    provider: mistral,
    model: 'mistral-5-flash',
    bodyText: JSON.stringify({ object: 'error', message: 'This model is not available in your subscription tier', type: 'tier_not_allowed', param: null, code: '1910', raw_status_code: 403 }),
  });
  assert.equal(tier.code, 'tier_not_allowed');
  assert.equal(tier.status, 403);
  assert.equal(tier.fallback, true);
  assert.equal(tier.errorType, 'tier_not_allowed');
  assert.equal(tier.providerCode, '1910');
  assert.match(tier.message, /doesn't include model "mistral-5-flash" in your current plan/);
  assert.match(tier.message, /not available in your subscription tier/);
  assert.match(tier.message, /Mistral Free mode does not include API usage/);
  assert.doesNotMatch(tier.message, /rejected the API key/);

  const pay = errorFromResponse({
    status: 402,
    headers: h,
    provider: mistral,
    model: 'mistral-small-latest',
    bodyText: JSON.stringify({ object: 'error', message: 'You need a subscription to access this API.', type: 'billing_no_api_budget_configured', code: '2314', raw_status_code: 402 }),
  });
  assert.equal(pay.code, 'payment_required');
  assert.match(pay.message, /needs API credits or a plan with API access/);
  assert.match(pay.message, /You need a subscription to access this API/);
  assert.match(pay.message, /Mistral Free mode does not include API usage/);

  // A 403 with no tier/auth information is a generic refusal, not a bad key.
  const forbidden = errorFromResponse({ status: 403, headers: h, provider: mistral, model: 'm', bodyText: '<html><body>Forbidden</body></html>' });
  assert.equal(forbidden.code, 'forbidden');
  assert.doesNotMatch(forbidden.message, /rejected the API key/);

  // A 403 that explicitly points at the key/credentials is still an auth error.
  const auth = errorFromResponse({ status: 403, headers: h, provider: mistral, model: 'm', bodyText: JSON.stringify({ error: { message: 'Invalid API key' } }) });
  assert.equal(auth.code, 'auth_error');
  assert.match(auth.message, /rejected the API key/);
});

test('client: listModels normalizes context fields; validateCredential checks OpenRouter /key', async () => {
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') {
      return sendJson(res, ['Bearer good', 'Bearer or-good'].includes(req.headers.authorization) || req.headers.authorization === undefined ? 200 : 401, {
        data: [
          { id: 'model-a', name: 'Model A', context_length: 128000 },
          { id: 'model-b', context_window: 32000 },
          { id: 'model-c' },
        ],
      });
    }
    if (req.url === '/v1/key') {
      if (req.headers.authorization === 'Bearer or-good') return sendJson(res, 200, { data: { label: 'test' } });
      return sendJson(res, 401, { error: { message: 'No auth credentials found', code: 401 } });
    }
    sendJson(res, 404, { error: { message: 'not found' } });
  });
  try {
    const prov = provider({ id: 'acme', baseUrl: mock.url, requiresKey: true });
    const models = await listModels(prov, { key: 'good' });
    assert.deepEqual(models.map((m) => [m.id, m.context]), [['model-a', 128000], ['model-b', 32000], ['model-c', null]]);
    assert.equal(mock.state.requests[0].headers.authorization, 'Bearer good');
    await assert.rejects(() => listModels(prov, { key: 'bad' }), (err) => err.code === 'auth_error');

    const or = provider({ id: 'openrouter', name: 'OpenRouter', baseUrl: mock.url, requiresKey: true });
    const ok = await validateCredential(or, { key: 'or-good' });
    assert.equal(ok.ok, true);
    assert.equal(ok.modelCount, 3);
    const bad = await validateCredential(or, { key: 'or-bad' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'auth_error');
  } finally {
    await mock.close();
  }
});

test('catalog: live list merges static metadata, filters non-chat models, and caches', async () => {
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') {
      return sendJson(res, 200, {
        data: [
          { id: 'whisper-large-v3', name: 'Whisper' },
          { id: 'text-embedding-3', name: 'Embedding' },
          { id: 'zeta-pro', name: 'Zeta Pro', context_length: 200000 },
          { id: 'alpha-coder', name: 'Alpha Coder', context_length: 64000 },
          { id: 'static-rec', name: 'Static Rec', context_length: 99000 },
        ],
      });
    }
    sendJson(res, 404, {});
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-cat-'));
  process.env.LEMURIX_CONFIG_DIR = path.join(dir, 'config');
  process.env.LEMURIX_DATA_DIR = path.join(dir, 'data');
  process.env.LEMURIX_CACHE_DIR = path.join(dir, 'cache');
  try {
    const prov = provider({
      id: 'acme',
      name: 'Acme',
      baseUrl: mock.url,
      requiresKey: false,
      tier: 'custom',
      local: false,
      staticModels: [
        { id: 'static-rec', name: 'Static Rec', recommended: true, context: 8000, free: true, tags: ['coding'] },
        { id: 'old-retired-model', name: 'Old', free: true },
      ],
    });
    const res = await modelsForProvider(prov, {}, { refresh: true });
    assert.equal(res.source, 'live');
    const ids = res.models.map((m) => m.id);
    assert.ok(!ids.includes('whisper-large-v3'));
    assert.ok(!ids.includes('text-embedding-3'));
    assert.equal(ids[0], 'static-rec', 'static recommended model comes first when live');
    assert.equal(res.models[0].context, 99000, 'live context updates static metadata');
    assert.equal(res.models[0].free, true);
    assert.equal(res.models[0].tags[0], 'coding');
    assert.ok(!ids.includes('old-retired-model'), 'retired static models are dropped when live list succeeds');
    assert.ok(ids.indexOf('alpha-coder') < ids.indexOf('zeta-pro'), 'coder models are preferred among extras');
    assert.equal(res.models.find((m) => m.id === 'zeta-pro').free, null);
    // Second call within TTL uses the cache.
    const before = mock.state.calls;
    const res2 = await modelsForProvider(prov, {}, {});
    assert.equal(res2.source, 'cache');
    assert.equal(mock.state.calls, before);
  } finally {
    await mock.close();
  }
});

test('router: auto chain follows autoOrder, skips unconfigured, handles explicit fallback notes', async () => {
  const mk = () =>
    startMock(async (req, res) => {
      if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'mock-model', context_length: 64000 }] });
      sendJson(res, 404, {});
    });
  const a = await mk();
  const b = await mk();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-router-'));
  process.env.LEMURIX_CONFIG_DIR = path.join(dir, 'config');
  process.env.LEMURIX_DATA_DIR = path.join(dir, 'data');
  process.env.LEMURIX_CACHE_DIR = path.join(dir, 'cache');
  process.env.TEST_KEY_A = 'key-a';
  delete process.env.TEST_KEY_B;
  try {
    const config = {
      autoOrder: ['a', 'b', 'c', 'openrouter'],
      fallback: true,
      model: 'auto',
      providers: {
        a: { name: 'A', baseUrl: a.url, requiresKey: false, tier: 'local', models: [{ id: 'mock-model', recommended: true, free: true }] },
        b: { name: 'B', baseUrl: b.url, envKeys: ['TEST_KEY_B'], requiresKey: true, models: [{ id: 'b-model', recommended: true, free: true }] },
        c: { name: 'C', baseUrl: 'http://127.0.0.1:1/v1', requiresKey: false, tier: 'local', models: [{ id: 'c-model', recommended: true }] },
      },
    };
    const cat = await getCatalog(config, { refresh: true });
    const auto = await resolveCandidates(config, { spec: 'auto', catalog: cat });
    assert.deepEqual(auto.candidates.map((c) => c.spec), ['a/mock-model', 'c/c-model']);
    // Unconfigured explicit provider falls back to the auto chain with a note.
    const explicit = await resolveCandidates(config, { spec: 'b/b-model', catalog: cat });
    assert.equal(explicit.candidates[0].spec, 'a/mock-model');
    assert.equal(explicit.notes[0].type, 'unconfigured');
    assert.equal(explicit.notes[0].providerId, 'b');
    // Explicit configured provider goes first.
    const explicitA = await resolveCandidates(config, { spec: 'a/custom-model', catalog: cat });
    assert.equal(explicitA.candidates[0].spec, 'a/custom-model');
    assert.equal(explicitA.candidates[1].spec, 'c/c-model');
    // Unknown provider.
    const unknown = await resolveCandidates(config, { spec: 'nope/model', catalog: cat });
    assert.equal(unknown.notes[0].type, 'unknown_provider');
    assert.equal(unknown.candidates[0].spec, 'a/mock-model');
    // No fallback means only the explicit candidate.
    const noFb = await resolveCandidates({ ...config, fallback: false }, { spec: 'a/custom-model', catalog: cat });
    assert.deepEqual(noFb.candidates.map((c) => c.spec), ['a/custom-model']);
  } finally {
    await a.close();
    await b.close();
  }
});

test('router: OpenRouter auto tries concrete free models before the router, respects cooldowns, and keeps fallbacks', async () => {
  const orProvider = { id: 'openrouter', name: 'OpenRouter', requiresKey: false, tier: 'free', dynamic: 'openrouter-free', local: false, invalid: false };
  const mk = (id, recommended) => ({ id, name: id, free: true, recommended, tags: [], context: 100000 });
  const models = [
    mk('c1', true),
    mk('c2', true),
    mk('c3', true),
    mk('c4', true),
    mk('c5', false),
    mk('c6', false),
    { id: 'openrouter/free', name: 'Free Models Router', free: true, recommended: false, tags: ['fallback'], context: 200000 },
  ];
  const catalog = { providers: [orProvider], byProvider: { openrouter: { configured: true, source: 'live', models } } };
  const config = { model: 'auto', autoOrder: ['openrouter'], fallback: true };
  const routerSpec = 'openrouter/openrouter/free';

  // Auto: concrete free models first (max 4), router last.
  let res = await resolveCandidates(config, { spec: 'auto', catalog });
  assert.deepEqual(res.candidates.map((c) => c.spec), ['openrouter/c1', 'openrouter/c2', 'openrouter/c3', 'openrouter/c4', routerSpec]);

  // Cooldowns skip recently failed models within this session.
  const now = Date.now();
  res = await resolveCandidates(config, { spec: 'auto', catalog, avoid: { 'openrouter/c1': now + 60_000, 'openrouter/c2': now + 60_000 } });
  assert.deepEqual(res.candidates.map((c) => c.spec), ['openrouter/c3', 'openrouter/c4', 'openrouter/c5', 'openrouter/c6', routerSpec]);

  // If every concrete model is cooling down, the generic router is still tried.
  const allConcrete = { 'openrouter/c1': now + 60_000, 'openrouter/c2': now + 60_000, 'openrouter/c3': now + 60_000, 'openrouter/c4': now + 60_000, 'openrouter/c5': now + 60_000, 'openrouter/c6': now + 60_000 };
  res = await resolveCandidates(config, { spec: 'auto', catalog, avoid: allConcrete });
  assert.deepEqual(res.candidates.map((c) => c.spec), [routerSpec]);

  // An explicit free model is still tried first even if it failed recently, then
  // the other fresh free models and the router are fallbacks (no duplicates).
  res = await resolveCandidates(config, { spec: 'openrouter/c1', catalog, avoid: { 'openrouter/c1': now + 60_000 } });
  assert.deepEqual(res.candidates.map((c) => c.spec), ['openrouter/c1', 'openrouter/c2', 'openrouter/c3', 'openrouter/c4', 'openrouter/c5', routerSpec]);
  assert.equal(new Set(res.candidates.map((c) => c.spec)).size, res.candidates.length, 'no duplicate candidates');

  // When the router is cooling down too, auto has no OpenRouter candidates left
  // and (with no other providers configured) falls back to ignoring cooldowns
  // rather than dead-ending: concrete models first, then router.
  res = await resolveCandidates(config, { spec: 'auto', catalog, avoid: { ...allConcrete, [routerSpec]: now + 60_000 } });
  assert.deepEqual(res.candidates.map((c) => c.spec), ['openrouter/c1', 'openrouter/c2', 'openrouter/c3', 'openrouter/c4', routerSpec]);
  // An explicit model is still tried first even when everything else is cooling down.
  res = await resolveCandidates(config, { spec: 'openrouter/c1', catalog, avoid: { ...allConcrete, [routerSpec]: now + 60_000 } });
  assert.deepEqual(res.candidates.map((c) => c.spec), ['openrouter/c1']);
  // With another provider available, a cooling OpenRouter is skipped entirely in favour of it.
  const groqProvider = { id: 'groq', name: 'Groq', requiresKey: false, tier: 'free-tier', local: false, invalid: false, dynamic: false };
  catalog.providers.push(groqProvider);
  catalog.byProvider.groq = { configured: true, source: 'live', models: [{ id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B', free: true, recommended: true, tags: [], context: 131072 }] };
  config.autoOrder = ['openrouter', 'groq'];
  res = await resolveCandidates(config, { spec: 'auto', catalog, avoid: { ...allConcrete, [routerSpec]: now + 60_000 } });
  assert.deepEqual(res.candidates.map((c) => c.spec), ['groq/openai/gpt-oss-120b']);
});

test('catalog: OpenRouter free list parsing filters to free tool-capable chat models', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        data: [
          { id: 'openrouter/free', name: 'Free Models Router', context_length: 200000, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
          { id: 'z-ai/glm-5.3:free', name: 'GLM 5.3 (free)', context_length: 1000000, supported_parameters: ['tools', 'reasoning'], description: 'A strong coding model. More text.', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
          { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron 3 Ultra (free)', context_length: 1000000, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
          { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B (free)', context_length: 262144, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
          { id: 'scaledown/toolcall:free', name: 'ScaleDown: Toolcall (free)', context_length: 1000000, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
          { id: 'paid/model', name: 'Paid', context_length: 100000, supported_parameters: ['tools'], pricing: { prompt: '0.000001', completion: '0.000002' } },
          { id: 'free/no-tools:free', name: 'No Tools', context_length: 100000, supported_parameters: ['temperature'], pricing: { prompt: '0', completion: '0' } },
          { id: 'google/lyria-4', name: 'Lyria', context_length: 100000, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['audio'] } },
          { id: 'tiny/lfm-3-1.7b:free', name: 'Tiny', context_length: 8000, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  try {
    const models = await fetchOR();
    const ids = models.map((m) => m.id);
    // Concrete free models come first, strongest first; the generic router is the final fallback.
    assert.equal(ids[0], 'nvidia/nemotron-3-ultra-550b-a55b:free');
    assert.equal(ids.at(-1), 'openrouter/free');
    assert.ok(ids.indexOf('z-ai/glm-5.3:free') < ids.indexOf('tiny/lfm-3-1.7b:free'));
    const glm = models.find((m) => m.id === 'z-ai/glm-5.3:free');
    assert.equal(glm.free, true);
    assert.equal(glm.recommended, true);
    assert.equal(glm.note, 'A strong coding model.');
    const router = models.at(-1);
    assert.equal(router.recommended, false, 'the router is never marked recommended');
    assert.equal(router.free, true);
    assert.match(router.note, /Fallback router/);
    // ScaleDown toolcall-only models, paid models, non-tool models and audio models are excluded.
    assert.ok(!ids.some((id) => /^scaledown\/toolcall/.test(id) || id === 'paid/model' || id === 'free/no-tools:free' || id === 'google/lyria-4'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('errors: only explicit upstream "tools not supported" classifies as tools_unsupported', () => {
  const generic = errorFromResponse({
    status: 400,
    bodyText: JSON.stringify({ error: { message: 'Invalid tool_choice parameter for this request' } }),
    headers: new Headers(),
    provider: { id: 'gemini', name: 'Google Gemini' },
    model: 'models/gemini-2.5-flash',
  });
  assert.equal(generic.code, 'bad_request');
  assert.match(generic.message, /Invalid tool_choice/);
  assert.doesNotMatch(generic.message, /does not support tool calling/);

  const explicit = errorFromResponse({
    status: 400,
    bodyText: JSON.stringify({ error: { message: 'This model does not support tools' } }),
    headers: new Headers(),
    provider: { id: 'example', name: 'Example' },
    model: 'example/no-tools',
  });
  assert.equal(explicit.code, 'tools_unsupported');
});

test('health: v1 migration clears stale tools_unsupported entries without touching other history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-health-'));
  const prev = process.env.LEMURIX_CACHE_DIR;
  process.env.LEMURIX_CACHE_DIR = dir;
  try {
    fs.writeFileSync(
      healthFile(),
      JSON.stringify({
        version: 1,
        models: {
          'gemini/models/gemini-2.5-flash': { lastErrorCode: 'tools_unsupported', failCount: 2, cooldownUntil: Date.now() + 3600_000 },
          'groq/allam-2-7b': { lastErrorCode: 'tools_unsupported', failCount: 1, cooldownUntil: Date.now() + 3600_000 },
          'groq/openai/gpt-oss-120b': { lastErrorCode: 'rate_limited', failCount: 1, cooldownUntil: Date.now() + 3600_000 },
        },
      }),
    );
    const snap = healthSnapshot();
    assert.equal(JSON.parse(fs.readFileSync(healthFile(), 'utf8')).version, 3);
    assert.equal(snap.statuses['gemini/models/gemini-2.5-flash'], undefined);
    assert.equal(snap.statuses['groq/allam-2-7b'], undefined);
    assert.equal(snap.statuses['groq/openai/gpt-oss-120b']?.status, 'limited');
  } finally {
    if (prev === undefined) delete process.env.LEMURIX_CACHE_DIR;
    else process.env.LEMURIX_CACHE_DIR = prev;
  }
});

test('registry: new free providers and strict tools-only helpers', () => {
  const ids = BUILTIN_PROVIDERS.map((p) => p.id);
  for (const id of ['kilo', 'vaaya', 'zai', 'ovh']) assert.ok(ids.includes(id), `missing free provider ${id}`);
  assert.equal(getProvider('kilo', {}).requiresKey, false, 'Kilo works anonymously');
  assert.ok(getProvider('gemini', {}).staticModels.every((m) => m.id.startsWith('models/gemini-') && m.tools === true));
  assert.equal(isToolCapableModelId('google/lyria-4'), false);
  assert.equal(isToolCapableModelId('whisper-large-v3'), false);
  assert.equal(isToolCapableModelId('models/gemma-4-26b-a4b-it', '', 'gemini'), false);
  assert.equal(isToolCapableModelId('models/gemini-2.5-flash', '', 'gemini'), true);
  assert.equal(modelSupportsTools({ id: 'openrouter' }, { id: 'a/b:free', supported_parameters: ['tools'] }), true);
  assert.equal(modelSupportsTools({ id: 'openrouter' }, { id: 'a/b:free', supported_parameters: ['temperature'] }), false);
  assert.equal(modelSupportsTools({ id: 'groq' }, { id: 'openai/gpt-oss-120b', tools: false }), false);
});

test('config: autoOrder migration inserts new free providers without losing user settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-config-'));
  const prev = process.env.LEMURIX_CONFIG_DIR;
  process.env.LEMURIX_CONFIG_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ model: 'auto', fallback: false, autoOrder: ['openrouter', 'groq'], favorites: ['gemini/models/gemini-2.5-flash'] }));
    const cfg = loadConfig();
    assert.equal(cfg.fallback, false);
    assert.deepEqual(cfg.favorites, ['gemini/models/gemini-2.5-flash']);
    assert.deepEqual(cfg.autoOrder, ['openrouter', 'kilo', 'vaaya', 'requesty', 'aihubmix', 'puter', 'llm7', 'zai', 'opencode-zen', 'ovh', 'novita', 'modelscope', 'tokenhub', 'volcengine', 'bytez', 'gonka', 'ai302', 'ollama-cloud', 'groq']);
  } finally {
    if (prev === undefined) delete process.env.LEMURIX_CONFIG_DIR;
    else process.env.LEMURIX_CONFIG_DIR = prev;
  }
});

test('catalog: free dynamic catalogs keep only tool-capable free models', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('ai-gateway.kilo.ai')) {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'nvidia/nemotron-3.5-lightning:free', supported_parameters: ['tools', 'temperature'], context_length: 1000000 },
            { id: 'prime-intellect/intellect-4:free', supported_parameters: ['tools'] },
            { id: 'some/image-model:free', supported_parameters: ['tools'] },
            { id: 'no/tools-model:free', supported_parameters: ['temperature'] },
            { id: 'nvidia/paid-model', supported_parameters: ['tools'] },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (u.includes('endpoints.kepler.ai.cloud.ovh.net')) {
      return new Response(JSON.stringify({ data: [{ id: 'Olala-v1.0-mini-7A1B', context_length: 32768, pricing: { prompt: '0', completion: '0' } }, { id: 'whisper-large-v3', pricing: { prompt: '0', completion: '0' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('catalog.endpoints.ai.ovh.net')) {
      return new Response(
        JSON.stringify([
          { id: 'olala-v1-0-mini-7a1b', metadata: { model_specs: { capabilities: { function_calling: true } } } },
          { id: 'whisper-large-v3', metadata: { model_specs: { capabilities: { function_calling: false } } } },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected fetch ${u}`);
  };
  try {
    const kilo = await fetchFreeToolModels('kilo-free');
    assert.deepEqual(kilo.map((m) => m.id), ['nvidia/nemotron-3.5-lightning:free', 'prime-intellect/intellect-4:free']);
    const ovh = await fetchOvhFreeToolModels();
    assert.deepEqual(ovh.map((m) => m.id), ['Olala-v1.0-mini-7A1B']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('registry: full free-provider roster (cloud free tiers, credits, paid, and local servers)', () => {
  const ids = BUILTIN_PROVIDERS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'provider ids are unique');
  assert.deepEqual([...PROVIDER_ORDER].sort(), [...ids].sort(), 'PROVIDER_ORDER covers every built-in exactly once');
  for (const id of [
    'requesty', 'opencode-zen', 'novita', 'modelscope', 'chatanywhere', 'pollinations',
    'siliconflow', 'deepinfra', 'fireworks', 'scaleway', 'vercel', 'huggingface',
    'qwen', 'mimo', 'stepfun', 'hyperbolic', 'upstage', 'deepseek', 'moonshot', 'minimax',
    'llamacpp', 'localai', 'vllm', 'sglang', 'aphrodite', 'koboldcpp', 'textgen',
    'gpt4all', 'jan', 'xinference', 'lmdeploy', 'litellm',
    'puter', 'llm7', 'aihubmix', 'tokenhub', 'volcengine', 'bytez', 'gonka', 'ai302', 'ollama-cloud',
  ]) {
    assert.ok(ids.includes(id), `missing provider ${id}`);
  }
  // Free honesty: genuinely-free providers mark models free, credit/paid
  // providers never do (otherwise they pollute the picker free sections).
  assert.ok(getProvider('requesty', {}).staticModels.every((m) => m.free === true));
  assert.ok(getProvider('opencode-zen', {}).staticModels.every((m) => m.free === true));
  assert.ok(getProvider('modelscope', {}).staticModels.every((m) => m.free === true));
  assert.ok(getProvider('deepseek', {}).staticModels.every((m) => m.free === false));
  assert.ok(getProvider('moonshot', {}).staticModels.every((m) => m.free === false));
  assert.ok(getProvider('fireworks', {}).staticModels.every((m) => m.free === false));
  // 2026 additions: genuinely-free lanes mark models free; credit/trial
  // grants never do (their static lists may be empty when live-only).
  assert.ok(getProvider('aihubmix', {}).staticModels.every((m) => m.free === true));
  assert.ok(getProvider('puter', {}).staticModels.every((m) => m.free === true));
  assert.ok(getProvider('llm7', {}).staticModels.every((m) => m.free === true));
  assert.equal(getProvider('llm7', {}).requiresKey, false, 'LLM7 anonymous lane needs no key');
  for (const id of ['volcengine', 'bytez', 'gonka', 'ai302', 'ollama-cloud']) {
    assert.ok(getProvider(id, {}).staticModels.every((m) => m.free === false), `${id} credit models must not claim free`);
  }
  assert.equal(getProvider('ollama-cloud', {}).tier, 'credits', 'Ollama Cloud free tier ended — never label it free');
  assert.equal(getProvider('pollinations', {}).requiresKey, false, 'Pollinations keyless lane needs no key');
  assert.equal(getProvider('ollama', {}).native, 'ollama', 'Ollama uses the native transport');
  assert.ok(getProvider('llamacpp', {}).startHint?.includes('8080'));
  assert.equal(ids.length, 56);
});

test('health: local model_not_found never cools down, cloud models still do', async () => {
  const { recordModelFailure } = await import('../src/health.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-health-local-'));
  const prev = process.env.LEMURIX_CACHE_DIR;
  process.env.LEMURIX_CACHE_DIR = dir;
  try {
    const err = { code: 'model_not_found', message: 'model not found' };
    assert.equal(recordModelFailure('ollama/qwen3-coder:30b', err, { local: true }), 0);
    assert.equal(recordModelFailure('llamacpp/some-model', err, {}), 0, 'local provider ids are recognised without the flag');
    assert.ok(recordModelFailure('groq/some-retired-model', err, {}) > 0, 'cloud model_not_found keeps its cooldown');
  } finally {
    if (prev === undefined) delete process.env.LEMURIX_CACHE_DIR;
    else process.env.LEMURIX_CACHE_DIR = prev;
  }
});

test('health: v2 migration clears poisoned local model_not_found cooldowns only', async () => {
  const { healthSnapshot, healthFile } = await import('../src/health.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-health-mig-'));
  const prev = process.env.LEMURIX_CACHE_DIR;
  process.env.LEMURIX_CACHE_DIR = dir;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(healthFile(), JSON.stringify({
      version: 2,
      models: {
        'ollama/qwen3-coder:30b': { lastErrorCode: 'model_not_found', cooldownUntil: Date.now() + 3600_000, failCount: 3 },
        'groq/openai/gpt-oss-120b': { lastErrorCode: 'rate_limited', cooldownUntil: Date.now() + 3600_000, failCount: 1 },
      },
    }));
    const snap = healthSnapshot();
    assert.equal(snap.cooldowns['ollama/qwen3-coder:30b'], undefined, 'poisoned Ollama cooldown cleared');
    assert.ok(snap.cooldowns['groq/openai/gpt-oss-120b'] > Date.now(), 'cloud cooldown preserved');
    assert.equal(JSON.parse(fs.readFileSync(healthFile(), 'utf8')).version, 3);
  } finally {
    if (prev === undefined) delete process.env.LEMURIX_CACHE_DIR;
    else process.env.LEMURIX_CACHE_DIR = prev;
  }
});

test('health: clearProviderCooldowns clears only that provider and keeps history', async () => {
  const { recordModelFailure, recordModelSuccess, clearProviderCooldowns, healthSnapshot } = await import('../src/health.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-health-clear-'));
  const prev = process.env.LEMURIX_CACHE_DIR;
  process.env.LEMURIX_CACHE_DIR = dir;
  try {
    const now = Date.now();
    recordModelSuccess('groq/llama-3.3-70b', { now: now - 1000 });
    recordModelFailure('groq/llama-3.3-70b', { code: 'rate_limited', message: '429' }, { now });
    recordModelFailure('groq/retired-x', { code: 'model_not_found', message: 'gone' }, { now });
    recordModelFailure('gemini/gemini-2.5-flash', { code: 'rate_limited', message: '429' }, { now });
    assert.equal(clearProviderCooldowns('groq', { now }), 2, 'both groq cooldowns cleared');
    const snap = healthSnapshot({ now });
    assert.equal(snap.cooldowns['groq/llama-3.3-70b'], undefined);
    assert.equal(snap.cooldowns['groq/retired-x'], undefined);
    assert.ok(snap.cooldowns['gemini/gemini-2.5-flash'] > now, 'other provider untouched');
    assert.equal(snap.models['groq/llama-3.3-70b'].failCount, 1, 'failure history kept (now degraded, not sidelined)');
    assert.equal(clearProviderCooldowns('groq', { now }), 0, 'second clear is a no-op');
    assert.equal(clearProviderCooldowns('nope-provider', { now }), 0);
  } finally {
    if (prev === undefined) delete process.env.LEMURIX_CACHE_DIR;
    else process.env.LEMURIX_CACHE_DIR = prev;
  }
});

test('vision: modelSupportsVision honors explicit flags and known vision families', async () => {
  const { modelSupportsVision } = await import('../src/providers/registry.js');
  assert.equal(modelSupportsVision(null, { id: 'gemini-2.5-flash' }), true);
  assert.equal(modelSupportsVision(null, { id: 'models/gemini-2.5-flash' }), true);
  assert.equal(modelSupportsVision(null, { id: 'gpt-5-mini' }), true);
  assert.equal(modelSupportsVision(null, { id: 'gpt-4o-mini' }), true);
  assert.equal(modelSupportsVision(null, { id: 'claude-sonnet-4-5' }), true);
  assert.equal(modelSupportsVision(null, { id: 'qwen2.5-vl-32b-instruct' }), true);
  assert.equal(modelSupportsVision(null, { id: 'zai-org/GLM-4.6V' }), true);
  assert.equal(modelSupportsVision(null, { id: 'llama3.2-vision:11b' }), true);
  assert.equal(modelSupportsVision(null, { id: 'deepseek-v4-pro' }), false);
  assert.equal(modelSupportsVision(null, { id: 'gpt-oss-120b' }), false);
  assert.equal(modelSupportsVision(null, { id: 'text-embedding-3-small' }), false);
  assert.equal(modelSupportsVision(null, { id: 'gemini-2.5-flash-tts' }), false, 'audio/TTS variants are not vision chat models');
  assert.equal(modelSupportsVision(null, { id: 'some-unknown-model', vision: true }), true);
  assert.equal(modelSupportsVision(null, { id: 'gemini-2.5-flash', vision: false }), false);
  assert.equal(modelSupportsVision(null, null), false);
  // AiHubMix free vision models carry the explicit flag in static metadata.
  const aihub = getProvider('aihubmix', {});
  assert.equal(aihub.staticModels.find((m) => m.id === 'coding-glm-5.3-flash-free').vision, true);
  assert.equal(modelSupportsVision(aihub, aihub.staticModels.find((m) => m.id === 'coding-glm-5.3-flash-free')), true);
});
