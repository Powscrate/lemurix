import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import { startMock, sendJson, sendSSE, textAnswer } from './helpers/mock-server.js';
import { recordModelFailure, recordModelSuccess, modelHealth, healthCooldowns, healthSnapshot, clearModelHealth, healthFile } from '../src/health.js';
import { errorFromResponse } from '../src/providers/errors.js';
import { makePkce, buildOpenRouterAuthUrl, exchangeOpenRouterCode, openRouterOAuth } from '../src/providers/oauth.js';
import { formatOpenRouterLimits, openRouterLimitsWarning } from '../src/commands/limits.js';
import { fetchOpenRouterKeyInfo, streamChat } from '../src/providers/client.js';
import { runChecks } from '../src/commands/doctor.js';
import { migrateLegacyDirs, configDir, dataDir, cacheDir, configFile } from '../src/paths.js';
import { applyTodoAction, formatTodos, todoTool } from '../src/tools/todo.js';
import { htmlToText, parseDuckDuckGoLite, webFetch, webSearch } from '../src/tools/web.js';
import { runHooks } from '../src/agent/hooks.js';
import { McpManager, mcpToolName, formatMcpResult } from '../src/mcp/client.js';
import { PermissionManager } from '../src/permissions.js';
import { readProjectInstructions, collectInstructionLayers, instructionFingerprint } from '../src/agent/prompt.js';
import { loadCustomCommands, expandCustomCommand, customCommandList } from '../src/ui/custom-commands.js';
import { slashMenuMatches } from '../src/ui/commands.js';
import { buildUsageReport, estimateModelCost } from '../src/ui/tui.js';
import { compareVersions, assetFileName, parseLatestRelease, verifyAssetChecksum, sha256Hex } from '../src/util/release.js';
import { cmdUpdate } from '../src/commands/update.js';
import { parseArgv } from '../src/cli.js';
import { VERSION } from '../src/version.js';

function useTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-feat-'));
  process.env.LEMURIX_CONFIG_DIR = path.join(dir, 'config');
  process.env.LEMURIX_DATA_DIR = path.join(dir, 'data');
  process.env.LEMURIX_CACHE_DIR = path.join(dir, 'cache');
  return dir;
}

// ---------------------------------------------------------------------------
// Model health cache
// ---------------------------------------------------------------------------

test('health: cooldowns are recorded, expire, succeed clears them, non-model errors ignored, corrupt file tolerated', () => {
  useTempEnv();
  const now = 1_700_000_000_000;
  const glm = 'openrouter/z-ai/glm-5.3:free';

  // Upstream 429 → 3 minute cooldown; account-level 429 → 5 minutes.
  assert.equal(recordModelFailure(glm, { code: 'rate_limited', detail: 'z-ai/glm-5.3:free is temporarily rate-limited upstream.', message: 'OpenRouter is rate-limited' }, { now }), 3 * 60_000);
  assert.equal(modelHealth(glm, { now: now + 1000 }).status, 'limited');
  assert.equal(modelHealth(glm, { now: now + 1000 }).lastErrorCode, 'rate_limited');
  assert.equal(modelHealth(glm, { now: now + 3 * 60_000 + 1 }).status, 'degraded');
  assert.deepEqual(healthCooldowns({ now: now + 1000 }), { [glm]: now + 3 * 60_000 });
  assert.deepEqual(healthCooldowns({ now: now + 3 * 60_000 + 1 }), {});
  assert.equal(recordModelFailure('groq/openai/gpt-oss-120b', { code: 'rate_limited', message: 'Too many requests' }, { now }), 5 * 60_000);
  assert.equal(recordModelFailure('mistral/mistral-5-flash', { code: 'tier_not_allowed', message: 'not available' }, { now }), 24 * 60 * 60_000);

  // Provider-wide errors are not model health problems.
  for (const code of ['auth_error', 'payment_required', 'network_error', 'server_error', 'aborted']) {
    assert.equal(recordModelFailure('unknown/model', { code, message: 'nope' }, { now }), 0, `${code} must not be recorded`);
  }
  assert.equal(modelHealth('unknown/model', { now }).status, 'unknown');

  // A success clears the cooldown and records latency + lastOkAt.
  recordModelSuccess(glm, { latencyMs: 1234.4, now: now + 5000 });
  const ok = modelHealth(glm, { now: now + 6000 });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.lastLatencyMs, 1234);
  assert.equal(ok.lastOkAt, now + 5000);
  assert.equal(healthCooldowns({ now: now + 6000 })[glm], undefined);
  const snap = healthSnapshot({ now: now + 6000 });
  assert.equal(snap.statuses[glm].status, 'ok');
  assert.equal(snap.statuses['groq/openai/gpt-oss-120b'].status, 'limited');

  clearModelHealth(glm);
  assert.equal(modelHealth(glm, { now }).status, 'unknown');
  clearModelHealth();
  assert.equal(modelHealth('groq/openai/gpt-120b', { now }).status, 'unknown');

  // A corrupt cache file is ignored instead of crashing the agent.
  fs.mkdirSync(path.dirname(healthFile()), { recursive: true });
  fs.writeFileSync(healthFile(), 'not json');
  assert.equal(modelHealth('anything', { now }).status, 'unknown');
  recordModelSuccess('anything', { now: now + 1 });
  assert.equal(modelHealth('anything', { now: now + 2 }).status, 'ok');
});

test('errors: OpenRouter upstream rate-limit details are surfaced and lead to a short cooldown', () => {
  useTempEnv();
  const body = JSON.stringify({
    error: {
      message: 'Provider returned error',
      code: 429,
      metadata: { raw: 'z-ai/glm-5.3:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits: https://openrouter.ai/workspaces/default/byok' },
    },
  });
  const err = errorFromResponse({
    status: 429,
    bodyText: body,
    headers: new Headers({ 'retry-after': '3' }),
    provider: { id: 'openrouter', name: 'OpenRouter' },
    model: 'z-ai/glm-5.3:free',
  });
  assert.equal(err.code, 'rate_limited');
  assert.equal(err.retryAfter, 3);
  assert.match(err.message, /temporarily rate-limited upstream/);
  assert.match(err.message, /Retry in about 3s/);
  assert.match(err.detail, /temporarily rate-limited upstream/);
  const now = Date.now();
  assert.equal(recordModelFailure('openrouter/z-ai/glm-5.3:free', err), 3 * 60_000);
  assert.equal(modelHealth('openrouter/z-ai/glm-5.3:free', { now: now + 1000 }).status, 'limited');
});

// ---------------------------------------------------------------------------
// OpenRouter OAuth PKCE
// ---------------------------------------------------------------------------

test('oauth: PKCE pair is valid and auth URLs include the right parameters', () => {
  const { verifier, challenge } = makePkce();
  assert.match(verifier, /^[A-Za-z0-9_-]{43,}$/);
  assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'));
  const url = new URL(buildOpenRouterAuthUrl({ challenge, callbackUrl: 'http://localhost:51234/callback', state: 'st-123', keyLabel: 'Lemurix Test' }));
  assert.equal(url.origin + url.pathname, 'https://openrouter.ai/auth');
  assert.equal(url.searchParams.get('callback_url'), 'http://localhost:51234/callback');
  assert.equal(url.searchParams.get('code_challenge'), challenge);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('state'), 'st-123');
  assert.equal(url.searchParams.get('key_label'), 'Lemurix Test');
  const headless = new URL(buildOpenRouterAuthUrl({ challenge, keyLabel: 'Lemurix' }));
  assert.equal(headless.searchParams.has('callback_url'), false);
  assert.equal(headless.searchParams.get('code_challenge_method'), 'S256');
  // A fresh pair is generated every time.
  assert.notEqual(makePkce().verifier, verifier);
});

test('oauth: code exchange sends the verifier and reports success and failures clearly', async () => {
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/auth/keys') {
      if (body.code === 'good-code' && body.code_challenge_method === 'S256' && typeof body.code_verifier === 'string' && body.code_verifier.length > 20) {
        return sendJson(res, 200, { key: 'sk-or-v1-oauth-test' });
      }
      if (body.code === 'no-key') return sendJson(res, 200, {});
      return sendJson(res, 403, { error: { message: 'Invalid code or code_verifier' } });
    }
    sendJson(res, 404, { error: { message: 'not found' } });
  });
  try {
    const { verifier } = makePkce();
    const exchangeUrl = `${mock.url.replace(/\/v1$/, '')}/auth/keys`;
    const ok = await exchangeOpenRouterCode({ code: 'good-code', verifier, exchangeUrl });
    assert.equal(ok.key, 'sk-or-v1-oauth-test');
    const sent = mock.state.requests.find((r) => r.url === '/auth/keys');
    assert.equal(sent.headers['content-type'], 'application/json');
    assert.equal(sent.body.code, 'good-code');
    assert.equal(sent.body.code_verifier, verifier);
    assert.equal(sent.body.code_challenge_method, 'S256');

    await assert.rejects(
      () => exchangeOpenRouterCode({ code: 'bad-code', verifier, exchangeUrl }),
      (err) => err.name === 'ProviderError' && err.code === 'oauth_exchange_failed' && /refused the authorization code \(HTTP 403\)/.test(err.message) && /start the login again/i.test(err.message),
    );
    await assert.rejects(
      () => exchangeOpenRouterCode({ code: 'no-key', verifier, exchangeUrl }),
      (err) => err.code === 'bad_response' && /did not return an API key/.test(err.message),
    );
    await assert.rejects(() => exchangeOpenRouterCode({ code: '', verifier, exchangeUrl }), (err) => err.code === 'oauth_invalid');
  } finally {
    await mock.close();
  }
});

test('oauth: localhost callback flow returns a key and surfaces denial', async () => {
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/auth/keys' && body.code === 'flow-code') return sendJson(res, 200, { key: 'sk-or-v1-flow' });
    sendJson(res, 403, { error: { message: 'Invalid code or code_verifier' } });
  });
  try {
    const exchangeUrl = `${mock.url.replace(/\/v1$/, '')}/auth/keys`;
    let seenState = null;
    let seenCallback = null;
    const res = await openRouterOAuth({
      launchBrowser: false,
      exchangeUrl,
      timeoutMs: 5000,
      keyLabel: 'Lemurix',
      onUrl: (authUrl) => {
        const u = new URL(authUrl);
        seenState = u.searchParams.get('state');
        seenCallback = u.searchParams.get('callback_url');
        const cb = new URL(seenCallback);
        cb.searchParams.set('code', 'flow-code');
        cb.searchParams.set('state', seenState);
        // Hit our local callback shortly after openRouterOAuth starts waiting.
        setTimeout(() => {
          fetch(cb).catch(() => {});
        }, 20);
      },
    });
    assert.equal(res.key, 'sk-or-v1-flow');
    assert.match(seenCallback, /^http:\/\/localhost:\d+\/callback$/);
    assert.ok(seenState && seenState.length >= 16);
    const exchanged = mock.state.requests.find((r) => r.url === '/auth/keys');
    assert.equal(exchanged.body.code, 'flow-code');
    assert.equal(exchanged.body.code_challenge_method, 'S256');

    // Wrong state is rejected without calling the exchange endpoint.
    const before = mock.state.calls;
    await assert.rejects(
      () =>
        openRouterOAuth({
          launchBrowser: false,
          exchangeUrl,
          timeoutMs: 5000,
          onUrl: (authUrl) => {
            const cb = new URL(new URL(authUrl).searchParams.get('callback_url'));
            cb.searchParams.set('code', 'flow-code');
            cb.searchParams.set('state', 'wrong-state');
            setTimeout(() => {
              fetch(cb).catch(() => {});
            }, 20);
          },
        }),
      (err) => err.code === 'oauth_invalid',
    );
    assert.equal(mock.state.calls, before, 'invalid callback must not exchange anything');

    // User denies access.
    await assert.rejects(
      () =>
        openRouterOAuth({
          launchBrowser: false,
          exchangeUrl,
          timeoutMs: 5000,
          onUrl: (authUrl) => {
            const cb = new URL(new URL(authUrl).searchParams.get('callback_url'));
            cb.searchParams.set('error', 'access_denied');
            cb.searchParams.set('state', new URL(authUrl).searchParams.get('state'));
            setTimeout(() => {
              fetch(cb).catch(() => {});
            }, 20);
          },
        }),
      (err) => err.code === 'oauth_denied',
    );

    // Abort cancels a pending browser flow.
    const ac = new AbortController();
    const pending = openRouterOAuth({ launchBrowser: false, exchangeUrl, timeoutMs: 5000, signal: ac.signal, onUrl: () => setTimeout(() => ac.abort(), 20) });
    await assert.rejects(pending, (err) => err.name === 'AbortError' || err.code === 'aborted');
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// OpenRouter limits
// ---------------------------------------------------------------------------

test('limits: formatting and warnings for quotas and spend', () => {
  const base = { isFreeTier: true, usage: 0, usageDaily: 0, usageWeekly: 0, usageMonthly: 0, limit: null, limitRemaining: null, rateLimit: { requests: -1, interval: '10s', note: 'deprecated' } };
  const exhausted = { ...base, freeDaily: { used: 52, limit: 50, remaining: 0 } };
  let lines = formatOpenRouterLimits(exhausted);
  assert.ok(lines.some((l) => /Free model requests: 52 \/ 50 used today · 0 remaining · LIMIT REACHED/.test(l)));
  assert.ok(lines.some((l) => /Plan: Free tier/.test(l)));
  assert.ok(lines.some((l) => /Key spending limit: none set/.test(l)));
  assert.ok(!lines.some((l) => /Rate limit:/.test(l)), 'negative deprecated rate limit is hidden');
  assert.match(openRouterLimitsWarning(exhausted), /cap is reached \(52\/50\)/);

  const low = { ...base, isFreeTier: false, usage: 1.5, usageDaily: 0.2, usageWeekly: 0.7, usageMonthly: 1.5, limit: 10, limitRemaining: 8.5, freeDaily: { used: 47, limit: 1000, remaining: 3 }, rateLimit: { requests: 20, interval: '1m' } };
  lines = formatOpenRouterLimits(low);
  assert.ok(lines.some((l) => /Usage: \$1\.50 total · \$0\.20 today · \$0\.70 this week · \$1\.50 this month/.test(l)));
  assert.ok(lines.some((l) => /Key spending limit: \$10\.00 · \$8\.50 remaining/.test(l)));
  assert.ok(lines.some((l) => /Rate limit: 20 requests \/ 1m/.test(l)));
  assert.match(openRouterLimitsWarning(low), /Only 3 OpenRouter free requests left today/);

  const healthy = { ...base, freeDaily: { used: 5, limit: 50, remaining: 45 } };
  assert.equal(openRouterLimitsWarning(healthy), '');
  assert.equal(openRouterLimitsWarning({ ...base, freeDaily: null }), '');
});

test('limits: fetchOpenRouterKeyInfo normalizes /key and maps auth errors', async () => {
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/key') {
      if (req.headers.authorization !== 'Bearer good-key') return sendJson(res, 401, { error: { message: 'No auth credentials found' } });
      return sendJson(res, 200, {
        data: {
          label: 'sk-or-v1-abc...xyz',
          is_free_tier: true,
          usage: 0,
          usage_daily: 0,
          usage_weekly: 0,
          usage_monthly: 0,
          limit: null,
          limit_remaining: null,
          free_model_daily_requests: { used: 12, limit: 50, remaining: 38 },
          rate_limit: { requests: -1, interval: '10s', note: 'deprecated' },
        },
      });
    }
    sendJson(res, 404, { error: { message: 'not found' } });
  });
  try {
    const info = await fetchOpenRouterKeyInfo({ key: 'good-key' }, { baseUrl: mock.url });
    assert.equal(info.isFreeTier, true);
    assert.deepEqual(info.freeDaily, { used: 12, limit: 50, remaining: 38 });
    assert.equal(info.limit, null);
    assert.equal(info.rateLimit.requests, -1);
    await assert.rejects(
      () => fetchOpenRouterKeyInfo({ key: 'bad-key' }, { baseUrl: mock.url }),
      (err) => err.name === 'ProviderError' && err.code === 'auth_error' && err.status === 401,
    );
    await assert.rejects(() => fetchOpenRouterKeyInfo({ key: '' }, { baseUrl: mock.url }), (err) => err.code === 'auth_error' && /not connected/.test(err.message));
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// doctor --deep
// ---------------------------------------------------------------------------

test('doctor --deep sends a tiny chat probe per connected provider and records health', async () => {
  useTempEnv();
  const mock = await startMock(async (req, res, body) => {
    if (req.url === '/v1/models') return sendJson(res, 200, { data: [{ id: 'good-model', context_length: 32000 }, { id: 'bad-model', context_length: 32000 }] });
    if (req.url === '/v1/chat/completions') {
      if (body.model === 'bad-model') return sendJson(res, 402, { error: { message: 'You need a subscription to access this API.', type: 'billing_no_api_budget_configured' } });
      return sendSSE(res, textAnswer(['ok']));
    }
    sendJson(res, 404, {});
  });
  try {
    fs.mkdirSync(process.env.LEMURIX_CONFIG_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(process.env.LEMURIX_CONFIG_DIR, 'config.json'),
      JSON.stringify({
        model: 'auto',
        mode: 'ask',
        autoOrder: ['good', 'bad'],
        providers: {
          good: { name: 'Good Mock', baseUrl: mock.url, requiresKey: false, tier: 'custom', local: false, models: [{ id: 'good-model', recommended: true, free: true }] },
          bad: { name: 'Bad Mock', baseUrl: mock.url, requiresKey: false, tier: 'custom', local: false, models: [{ id: 'bad-model', recommended: true, free: true }] },
        },
      }),
    );

    // Shallow run: no chat completion is sent.
    const shallow = await runChecks();
    assert.equal(mock.state.requests.filter((r) => r.url === '/v1/chat/completions').length, 0);
    assert.equal(shallow.checks.find((c) => c.name === 'Good Mock').status, 'ok');

    const { checks, ok } = await runChecks({ deep: true });
    const good = checks.find((c) => c.name === 'Good Mock');
    const bad = checks.find((c) => c.name === 'Bad Mock');
    assert.equal(good.status, 'ok');
    assert.match(good.detail, /deep chat OK \(good-model, \d+ms\)/);
    assert.equal(bad.status, 'warn');
    assert.match(bad.detail, /deep chat failed \(bad-model\): .*HTTP 402/);
    assert.match(bad.hint, /Add credits/);
    assert.equal(ok, true, 'warnings do not make doctor fail');
    const probes = mock.state.requests.filter((r) => r.url === '/v1/chat/completions');
    assert.deepEqual(probes.map((r) => r.body.model).sort(), ['bad-model', 'good-model']);
    assert.ok(probes.every((r) => r.body.stream === true && r.body.max_tokens === 16 && r.body.messages.length === 1));

    // Health cache recorded the working probe; the 402 (billing) is provider-wide and not recorded.
    const snap = healthSnapshot();
    assert.equal(snap.statuses['good/good-model'].status, 'ok');
    assert.equal(snap.statuses['bad/bad-model']?.status || 'unknown', 'unknown');
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// CLI integration: models --free, limits --json
// ---------------------------------------------------------------------------

function runCli(args, env) {
  const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'lemurix.js');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { env: { ...process.env, ...env }, cwd: path.dirname(bin) });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('cli: models --free and limits --json work end-to-end with a custom OpenRouter base URL', async () => {
  useTempEnv();
  const mock = await startMock(async (req, res) => {
    if (req.url === '/v1/models') {
      return sendJson(res, 200, { data: [{ id: 'free-one', name: 'Free One', context_length: 64000 }, { id: 'paid-one', name: 'Paid One', context_length: 64000 }] });
    }
    if (req.url === '/v1/key') {
      return sendJson(res, 200, { data: { is_free_tier: true, usage: 0, free_model_daily_requests: { used: 7, limit: 50, remaining: 43 }, rate_limit: { requests: -1, interval: '10s' } } });
    }
    sendJson(res, 404, { error: { message: 'not found' } });
  });
  try {
    fs.mkdirSync(process.env.LEMURIX_CONFIG_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(process.env.LEMURIX_CONFIG_DIR, 'config.json'),
      JSON.stringify({
        model: 'auto',
        mode: 'ask',
        autoOrder: ['mock'],
        providers: {
          mock: {
            name: 'Mock AI',
            baseUrl: mock.url,
            requiresKey: false,
            tier: 'custom',
            local: false,
            models: [
              { id: 'free-one', name: 'Free One', recommended: true, free: true, context: 64000 },
              { id: 'paid-one', name: 'Paid One', free: false, context: 64000 },
            ],
          },
          openrouter: { baseUrl: mock.url },
        },
      }),
    );
    const env = {
      LEMURIX_CONFIG_DIR: process.env.LEMURIX_CONFIG_DIR,
      LEMURIX_DATA_DIR: process.env.LEMURIX_DATA_DIR,
      LEMURIX_CACHE_DIR: process.env.LEMURIX_CACHE_DIR,
      OPENROUTER_API_KEY: 'test-openrouter-key',
    };

    const models = await runCli(['models', '--free', '--provider', 'mock', '--json'], env);
    assert.equal(models.code, 0, models.stderr);
    const entries = JSON.parse(models.stdout);
    assert.deepEqual(entries.map((e) => e.id), ['free-one'], 'paid models are filtered out by --free');
    assert.equal(entries[0].free, true);
    assert.equal(entries[0].provider, 'mock');

    const all = await runCli(['models', '--provider', 'mock', '--json'], env);
    assert.equal(all.code, 0, all.stderr);
    assert.deepEqual(JSON.parse(all.stdout).map((e) => e.id).sort(), ['free-one', 'paid-one']);

    const limits = await runCli(['limits', '--json'], env);
    assert.equal(limits.code, 0, limits.stderr);
    const info = JSON.parse(limits.stdout);
    assert.equal(info.provider, 'openrouter');
    assert.equal(info.isFreeTier, true);
    assert.deepEqual(info.freeDaily, { used: 7, limit: 50, remaining: 43 });
    assert.equal(mock.state.requests.some((r) => r.url === '/v1/key' && r.headers.authorization === 'Bearer test-openrouter-key'), true);

    // Unknown flags are still rejected cleanly, and the new flags are accepted.
    const bad = await runCli(['models', '--nope'], env);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /Unknown option --nope/);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// Rename: Lemurix data migration + legacy env compatibility
// ---------------------------------------------------------------------------

test('paths: one-time migration copies legacy FuseCode config, sessions and cache into Lemurix folders', () => {
  const keys = ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'LEMURIX_CONFIG_DIR', 'LEMURIX_DATA_DIR', 'LEMURIX_CACHE_DIR', 'FUSE_CONFIG_DIR', 'FUSE_DATA_DIR', 'FUSE_CACHE_DIR'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-migrate-'));
  const xdgConfig = path.join(dir, 'xdg-config');
  const xdgData = path.join(dir, 'xdg-data');
  const xdgCache = path.join(dir, 'xdg-cache');
  try {
    for (const k of keys) delete process.env[k];
    process.env.HOME = path.join(dir, 'home');
    process.env.XDG_CONFIG_HOME = xdgConfig;
    process.env.XDG_DATA_HOME = xdgData;
    process.env.XDG_CACHE_HOME = xdgCache;

    const oldConfig = path.join(xdgConfig, 'fusecode');
    const oldData = path.join(xdgData, 'fusecode', 'sessions');
    const oldCache = path.join(xdgCache, 'fusecode');
    fs.mkdirSync(oldConfig, { recursive: true });
    fs.mkdirSync(oldData, { recursive: true });
    fs.mkdirSync(oldCache, { recursive: true });
    fs.writeFileSync(path.join(oldConfig, 'config.json'), JSON.stringify({ model: 'groq/openai/gpt-oss-120b', mode: 'ask' }));
    fs.writeFileSync(path.join(oldConfig, 'auth.json'), JSON.stringify({ providers: { groq: { key: 'secret' } } }), { mode: 0o600 });
    fs.chmodSync(path.join(oldConfig, 'auth.json'), 0o600);
    fs.writeFileSync(path.join(oldData, 'ses_old.json'), JSON.stringify({ id: 'ses_old', messages: [] }));
    fs.writeFileSync(path.join(oldCache, 'models.json'), JSON.stringify({ version: 3, providers: {} }));
    fs.writeFileSync(path.join(oldCache, 'health.json'), JSON.stringify({ version: 1, models: {} }));

    // Before migration the paths already point at the Lemurix folders.
    assert.equal(configDir(), path.join(xdgConfig, 'lemurix'));
    assert.equal(dataDir(), path.join(xdgData, 'lemurix'));
    assert.equal(cacheDir(), path.join(xdgCache, 'lemurix'));

    assert.deepEqual(migrateLegacyDirs(), ['config', 'data', 'cache']);
    assert.equal(JSON.parse(fs.readFileSync(configFile(), 'utf8')).model, 'groq/openai/gpt-oss-120b');
    assert.equal(fs.statSync(path.join(xdgConfig, 'lemurix', 'auth.json')).mode & 0o777, 0o600, 'auth.json keeps 0600 permissions');
    assert.equal(fs.existsSync(path.join(xdgData, 'lemurix', 'sessions', 'ses_old.json')), true);
    assert.equal(fs.existsSync(path.join(xdgCache, 'lemurix', 'models.json')), true);
    // Legacy folders stay untouched as a backup.
    assert.equal(fs.existsSync(path.join(oldConfig, 'auth.json')), true);

    // Idempotent: now that the new folders exist, nothing is copied or overwritten.
    fs.writeFileSync(path.join(xdgConfig, 'lemurix', 'config.json'), JSON.stringify({ model: 'auto' }));
    fs.writeFileSync(path.join(oldConfig, 'config.json'), JSON.stringify({ model: 'stale' }));
    assert.deepEqual(migrateLegacyDirs(), []);
    assert.equal(JSON.parse(fs.readFileSync(configFile(), 'utf8')).model, 'auto');

    // Legacy FUSE_*_DIR env vars are still honoured; LEMURIX_* wins when both are set.
    process.env.FUSE_CONFIG_DIR = path.join(dir, 'legacy-env');
    assert.equal(configDir(), path.join(dir, 'legacy-env'));
    process.env.LEMURIX_CONFIG_DIR = path.join(dir, 'new-env');
    assert.equal(configDir(), path.join(dir, 'new-env'));
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

// ---------------------------------------------------------------------------
// Audit wave: todo tool, web tools, hooks, MCP, nested rules, custom
// commands, usage costs.
// ---------------------------------------------------------------------------

test('todo: applyTodoAction set/update/clear with validation', async () => {
  const set = applyTodoAction([], {
    action: 'set',
    items: [
      { text: 'first', status: 'completed' },
      { text: 'second' },
      { text: '   ' },
      { text: 'third', status: 'bogus' },
    ],
  });
  assert.equal(set.length, 3);
  assert.equal(set[0].status, 'completed');
  assert.equal(set[1].status, 'pending');
  assert.equal(set[2].status, 'pending', 'invalid status falls back to pending');

  const updated = applyTodoAction(set, { action: 'update', index: 1, status: 'in_progress', text: 'second (done)' });
  assert.equal(updated[1].status, 'in_progress');
  assert.equal(updated[1].text, 'second (done)');
  assert.equal(set[1].text, 'second', 'update does not mutate the input list');

  assert.throws(() => applyTodoAction(set, { action: 'update', index: 9, status: 'pending' }), /out of range/);
  assert.throws(() => applyTodoAction(set, { action: 'update', index: 0, status: 'nope' }), /Invalid todo status/);
  assert.throws(() => applyTodoAction(set, { action: 'explode' }), /must be "set", "update", or "clear"/);
  assert.throws(() => applyTodoAction([], { action: 'set' }), /requires "items"/);
  assert.deepEqual(applyTodoAction(set, { action: 'clear' }), []);

  assert.match(formatTodos(updated), /0\. \[x\] first/);
  assert.match(formatTodos(updated), /1\. \[~\] second \(done\)/);
  assert.match(formatTodos(updated), /2\. \[ \] third/);
  assert.equal(formatTodos([]), 'Task list is empty.');

  await assert.rejects(() => todoTool({ action: 'clear' }, {}), /requires an active session/);
  const session = {};
  const res = await todoTool({ action: 'set', items: [{ text: 'a' }] }, { session });
  assert.equal(session.todos.length, 1);
  assert.equal(session.todos[0].text, 'a');
  assert.equal(res.meta.kind, 'todo');
  assert.equal(res.meta.todos.length, 1);
});

test('web: htmlToText strips markup and decodes entities', () => {
  const html = '<html><head><title>T</title><style>.x{}</style></head><body><script>bad()</script><p>Hello &amp; welcome</p><p>Second&nbsp;line &#65;</p><br>Tail &lt;tag&gt;</body></html>';
  const text = htmlToText(html);
  assert.ok(!text.includes('bad()'), 'script content removed');
  assert.ok(!text.includes('.x{}'), 'style content removed');
  assert.match(text, /Hello & welcome/);
  assert.match(text, /Second line A/);
  assert.match(text, /Tail <tag>/);
});

test('web: parseDuckDuckGoLite extracts title, url and snippet', () => {
  const html = [
    '<table>',
    '<tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpage&amp;rut=x">Example <b>Page</b></a></td></tr>',
    '<tr><td class="result-snippet">A handy snippet.</td></tr>',
    '<tr><td><a href="https://ignored.example/">Not a result</a></td></tr>',
    '</table>',
  ].join('\n');
  const out = parseDuckDuckGoLite(html);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, 'Example Page');
  assert.equal(out[0].url, 'https://example.com/page');
  assert.equal(out[0].snippet, 'A handy snippet.');
});

test('web_fetch: refuses metadata hosts and non-http URLs before fetching', async () => {
  await assert.rejects(() => webFetch({ url: 'http://169.254.169.254/latest/meta-data/' }), /metadata/);
  await assert.rejects(() => webFetch({ url: 'http://metadata.google.internal/computeMetadata/v1/' }), /metadata|Metadata/);
  await assert.rejects(() => webFetch({ url: 'ftp://example.com/file' }), /http\(s\)/);
  await assert.rejects(() => webFetch({ url: '' }), /requires a non-empty/);
  await assert.rejects(() => webFetch({ url: '::not a url::' }), /Invalid URL/);
});

test('hooks: runHooks passes payload on stdin/env and stops at first failure', async () => {
  const ok = await runHooks(['printf hook-ok'], { event: 'postTool', tool: 'read_file' });
  assert.equal(ok.code, 0);
  assert.equal(ok.blocked, false);
  assert.match(ok.output, /hook-ok/);

  const envRes = await runHooks(['printf %s "$LEMURIX_TOOL"'], { event: 'preTool', tool: 'write_file' });
  assert.equal(envRes.output, 'write_file');

  const stdinEcho = await runHooks(
    [`${JSON.stringify(process.execPath)} -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d).event))"`],
    { event: 'onSend', prompt: 'hi' },
  );
  assert.equal(stdinEcho.code, 0);
  assert.equal(stdinEcho.output, 'onSend');

  const failing = await runHooks(['printf first; exit 3', 'printf never'], { event: 'preTool', tool: 'run_command' });
  assert.equal(failing.code, 3);
  assert.equal(failing.blocked, true, 'preTool failure blocks');
  assert.match(failing.output, /first/);
  assert.ok(!failing.output.includes('never'), 'stops at first failure');

  const postFail = await runHooks(['exit 2'], { event: 'postTool', tool: 'read_file' });
  assert.equal(postFail.code, 2);
  assert.equal(postFail.blocked, false, 'postTool failure does not block');

  assert.deepEqual(await runHooks([], { event: 'preTool' }), { blocked: false, code: 0, output: '', reason: '' });
});

test('hooks: credential-shaped env vars are scrubbed from hook commands', async () => {
  const key = 'LEMURIX_AUDIT_API_KEY';
  const prev = process.env[key];
  process.env[key] = 'sk-super-secret-value';
  try {
    const res = await runHooks([`printf %s "\${${key}:-absent}"`], { event: 'onSend' });
    assert.equal(res.code, 0);
    assert.equal(res.output, 'absent');
  } finally {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
});

test('mcp: namespacing, empty config, failure isolation and result formatting', async () => {
  assert.equal(mcpToolName('my server', 'do/thing'), 'mcp__my-server__do-thing');
  assert.equal(mcpToolName('srv', 'tool'), 'mcp__srv__tool');

  const empty = McpManager.fromConfig(null);
  assert.equal(empty.configuredCount, 0);
  assert.deepEqual(empty.schemas(), []);
  assert.deepEqual(empty.status(), []);
  assert.equal(empty.hasTool('mcp__a__b'), false);
  const unknown = await empty.call('mcp__a__b', {});
  assert.equal(unknown.ok, false);
  assert.match(unknown.content, /not available/);

  const broken = McpManager.fromConfig({ mcpServers: { bad: { command: '/nonexistent/lemurix-mcp-nope-xyz' } } });
  assert.equal(broken.configuredCount, 1);
  const results = await broken.connectAll({ timeoutMs: 3000 });
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  const st = broken.status();
  assert.equal(st[0].connected, false);
  assert.ok(st[0].error && st[0].error.length > 0);

  // schemas() namespaces manually registered tools.
  const mgr = new McpManager({ srv: { command: 'x' } });
  mgr.tools.set('mcp__srv__echo', { server: 'srv', tool: { name: 'echo', description: 'Echo it', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } } });
  const schema = mgr.schemas()[0];
  assert.equal(schema.function.name, 'mcp__srv__echo');
  assert.match(schema.function.description, /\[MCP:srv\] Echo it/);
  assert.ok(mgr.hasTool('mcp__srv__echo'));

  assert.equal(formatMcpResult({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb');
  assert.match(formatMcpResult({ content: [{ type: 'image', mimeType: 'image/png' }] }), /image content/);
  assert.equal(formatMcpResult({ content: [], structuredContent: { x: 1 } }), '{"x":1}');
  assert.equal(formatMcpResult(null), '');
});

test('mcp: stdio round-trip against a fake server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-mcp-'));
  const serverFile = path.join(dir, 'fake-server.mjs');
  fs.writeFileSync(serverFile, `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
for await (const line of rl) {
  if (!line.trim()) continue;
  let msg; try { msg = JSON.parse(line); } catch { continue; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Echo text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } });
  } else if (msg.method === 'tools/call') {
    const text = msg.params?.arguments?.text || '';
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + text }] } });
  }
}
`);
  const mgr = new McpManager({ fake: { command: process.execPath, args: [serverFile] } });
  try {
    const results = await mgr.connectAll({ timeoutMs: 8000 });
    assert.equal(results[0].ok, true, JSON.stringify(results));
    assert.equal(results[0].tools, 1);
    assert.equal(mgr.hasTool('mcp__fake__echo'), true);
    assert.equal(mgr.schemas()[0].function.name, 'mcp__fake__echo');
    const call = await mgr.call('mcp__fake__echo', { text: 'hello' });
    assert.equal(call.ok, true);
    assert.equal(call.content, 'echo:hello');
    assert.equal(mgr.status()[0].connected, true);
  } finally {
    await mgr.dispose().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('permissions: web/todo always allowed; MCP asks and is plan-blocked', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-perm-'));
  try {
    for (const mode of ['plan', 'ask', 'auto']) {
      const pm = new PermissionManager({ cwd: ws, mode, extraRoots: [] });
      assert.equal(pm.check('web_search', { query: 'x' }).decision, 'allow', `${mode} web_search`);
      assert.equal(pm.check('web_fetch', { url: 'https://example.com' }).decision, 'allow', `${mode} web_fetch`);
      assert.equal(pm.check('todo', { action: 'clear' }).decision, 'allow', `${mode} todo`);
    }

    const plan = new PermissionManager({ cwd: ws, mode: 'plan', extraRoots: [] });
    assert.equal(plan.check('mcp__srv__tool', {}).decision, 'deny');
    let approverCalls = 0;
    const planGuarded = new PermissionManager({
      cwd: ws, mode: 'plan', extraRoots: [],
      approve: async () => { approverCalls++; return 'once'; },
    });
    assert.equal((await planGuarded.authorize('mcp__srv__tool', {})).decision, 'deny');
    assert.equal(approverCalls, 0, 'plan mode never asks about MCP tools');

    const requests = [];
    const ask = new PermissionManager({
      cwd: ws, mode: 'ask', extraRoots: [],
      approve: async (req) => { requests.push(req); return 'session'; },
    });
    assert.equal(ask.check('mcp__srv__tool', {}).decision, 'ask');
    assert.equal((await ask.authorize('mcp__srv__tool', { x: 1 })).decision, 'allow');
    assert.equal((await ask.authorize('mcp__srv__tool', { x: 1 })).decision, 'allow');
    assert.equal(requests.length, 1, 'session approval covers later calls');
    assert.equal(requests[0].tool, 'mcp__srv__tool');

    const auto = new PermissionManager({ cwd: ws, mode: 'auto', extraRoots: [] });
    assert.equal(auto.check('mcp__srv__tool', {}).decision, 'ask', 'auto mode still asks for MCP tools');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('instructions: layers merge repo-root-down and stop at the git boundary', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lemurix-rules-'));
  try {
    const root = path.join(base, 'repo');
    const sub = path.join(root, 'src', 'deep');
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(base, 'AGENTS.md'), 'OUTSIDE RULES\n');
    fs.writeFileSync(path.join(root, 'AGENTS.md'), 'ROOT RULES\n');
    fs.writeFileSync(path.join(root, 'src', 'AGENTS.md'), 'SRC RULES\n');

    const layers = collectInstructionLayers(sub);
    assert.equal(layers.length, 2, 'stops at .git boundary');
    assert.equal(layers[0].text, 'ROOT RULES');
    assert.equal(layers[1].text, 'SRC RULES');

    const merged = readProjectInstructions(sub);
    assert.ok(merged.text.indexOf('ROOT RULES') < merged.text.indexOf('SRC RULES'), 'farthest first');
    assert.ok(!merged.text.includes('OUTSIDE RULES'));
    assert.equal(merged.file, '../AGENTS.md');

    const fp1 = instructionFingerprint(sub).fingerprint;
    assert.ok(fp1);
    assert.equal(instructionFingerprint(sub).fingerprint, fp1, 'stable when unchanged');
    fs.writeFileSync(path.join(root, 'AGENTS.md'), 'ROOT RULES CHANGED\n');
    assert.notEqual(instructionFingerprint(sub).fingerprint, fp1, 'parent edit changes fingerprint');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('custom commands: discovery, precedence, expansion and menu extras', () => {
  const dir = useTempEnv();
  const keys = ['LEMURIX_CONFIG_DIR', 'LEMURIX_DATA_DIR', 'LEMURIX_CACHE_DIR'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const work = path.join(dir, 'work');
  try {
    const userCmds = path.join(configDir(), 'commands');
    fs.mkdirSync(userCmds, { recursive: true });
    fs.writeFileSync(path.join(userCmds, 'deploy.md'), '---\ndescription: Deploy the app\n---\nDeploy $1 to $2. All args: $ARGUMENTS (again $@)');
    const projCmds = path.join(work, '.lemurix', 'commands');
    fs.mkdirSync(projCmds, { recursive: true });
    fs.writeFileSync(path.join(projCmds, 'deploy.md'), 'Project deploy — should lose');
    fs.writeFileSync(path.join(projCmds, 'review.md'), '# Review the code\n\nLook at $1.');

    const map = loadCustomCommands(work);
    assert.equal(map.get('deploy').source, 'user', 'user commands win name ties');
    assert.equal(map.get('deploy').desc, 'Deploy the app');
    assert.equal(map.get('review').desc, 'Review the code');
    assert.equal(map.get('review').source, 'project');

    assert.equal(expandCustomCommand(map.get('deploy').prompt, 'api prod'), 'Deploy api to prod. All args: api prod (again api prod)');
    assert.equal(expandCustomCommand('x $3 y', 'a b'), 'x  y');
    assert.equal(expandCustomCommand('plain', ''), 'plain');

    const list = customCommandList(map);
    assert.ok(list.some((c) => c.name === 'deploy' && c.custom === true));

    const menu = slashMenuMatches('/dep', list);
    assert.ok(menu && menu.some((c) => c.name === 'deploy'));
    const helpLookup = slashMenuMatches('/help', [{ name: 'help', desc: 'shadow' }]);
    assert.ok(!helpLookup.some((c) => c.desc === 'shadow'), 'built-ins beat custom shadows');
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('usage: cost estimates come from catalog pricing only when known', () => {
  const catalog = { models: new Map([['x-model', { pricing: { prompt: 2, completion: 6 } }], ['free-model', { pricing: { prompt: 0, completion: 0 } }]]) };
  const est = estimateModelCost(catalog, 'x-model', 1_000_000, 500_000);
  assert.ok(Math.abs(est.cost - 5) < 1e-9);
  assert.equal(estimateModelCost(catalog, 'free-model', 1e6, 1e6), null);
  assert.equal(estimateModelCost(catalog, 'unknown-model', 1e6, 1e6), null);
  assert.equal(estimateModelCost(null, 'x-model', 1e6, 1e6), null);

  const session = {
    usage: { requests: 1, promptTokens: 1_000_000, completionTokens: 500_000, totalTokens: 1_500_000 },
    messages: [{ role: 'assistant', model: 'x-model', usage: { promptTokens: 1_000_000, completionTokens: 500_000, totalTokens: 1_500_000 } }],
  };
  const withCat = buildUsageReport({ session, catalog });
  assert.equal(withCat.hasKnownCost, true);
  assert.ok(Math.abs(withCat.estimatedCost - 5) < 1e-9);
  assert.equal(withCat.byModel[0].hasKnownCost, true);

  const without = buildUsageReport({ session });
  assert.equal(without.hasKnownCost, false);
  assert.equal(without.estimatedCost, 0);
});


test('web_fetch: live local server — HTML stripped, redirects followed, binary refused', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/page') { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><body><script>evil()</script><p>Local body text.</p></body></html>'); }
    else if (req.url === '/bin') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(Buffer.from([0, 1, 2])); }
    else if (req.url === '/redir') { res.writeHead(302, { Location: '/page' }).end(); }
    else res.writeHead(404).end('nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await webFetch({ url: `${base}/page` });
    assert.match(page.output, /Local body text\./);
    assert.ok(!page.output.includes('evil()'));
    assert.equal(page.meta.status, 200);
    const redir = await webFetch({ url: `${base}/redir` });
    assert.match(redir.output, /Local body text\./);
    assert.ok(redir.meta.url.endsWith('/page'), 'final URL after redirect');
    await assert.rejects(() => webFetch({ url: `${base}/bin` }), /non-text/);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('web_search: DuckDuckGo and Brave backends against a stubbed fetch', async () => {
  const realFetch = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, opts = {}) => {
    seen = { url: String(url), headers: opts.headers || {} };
    if (seen.url.includes('brave')) {
      return new Response(JSON.stringify({ web: { results: [{ title: 'Brave Hit', url: 'https://example.com/a', description: 'A brave snippet' }] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('<td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fx">DDG Hit</a></td><td class="result-snippet">DDG snippet</td>', { status: 200, headers: { 'Content-Type': 'text/html' } });
  };
  try {
    const ddg = await webSearch({ query: 'lemurix' });
    assert.match(ddg.output, /DDG Hit/);
    assert.match(ddg.output, /https:\/\/example\.org\/x/);
    assert.match(ddg.output, /DDG snippet/);
    assert.ok(!seen.headers['X-Subscription-Token'], 'no Brave key configured');

    const brave = await webSearch({ query: 'lemurix' }, { config: { web: { braveApiKey: 'test-key-123' } } });
    assert.match(brave.output, /Brave Hit/);
    assert.match(brave.output, /A brave snippet/);
    assert.equal(seen.headers['X-Subscription-Token'], 'test-key-123');
    assert.match(seen.url, /api\.search\.brave\.com/);

    await assert.rejects(() => webSearch({ query: '   ' }), /query/);
  } finally {
    globalThis.fetch = realFetch;
  }
});


test('release util: version comparison', () => {
  assert.equal(compareVersions('0.4.0', '0.3.9'), 1);
  assert.equal(compareVersions('0.3.9', '0.4.0'), -1);
  assert.equal(compareVersions('v0.4.0', '0.4.0'), 0);
  assert.equal(compareVersions('0.4', '0.4.0'), 0);
  assert.equal(compareVersions('1.0.0', '0.9.9'), 1);
  assert.equal(compareVersions('0.4.1', '0.4.0'), 1);
  assert.equal(compareVersions('', '0.0.0'), 0);
});

test('release util: asset naming per platform/arch', () => {
  assert.equal(assetFileName('0.4.0', 'linux', 'x64'), 'lemurix_v0.4.0_linux_x64');
  assert.equal(assetFileName('v0.4.0', 'linux', 'arm64'), 'lemurix_v0.4.0_linux_arm64');
  assert.equal(assetFileName('0.4.0', 'darwin', 'arm64'), 'lemurix_v0.4.0_macos_arm64');
  assert.equal(assetFileName('0.4.0', 'win32', 'x64'), 'lemurix_v0.4.0_windows_x64.exe');
  assert.equal(assetFileName('0.4.0', 'win32', 'arm64'), 'lemurix_v0.4.0_windows_x64.exe', 'windows arm64 falls back to x64 (emulation)');
  assert.equal(assetFileName('0.4.0', 'freebsd', 'x64'), null);
  assert.equal(assetFileName('0.4.0', 'linux', 'ia32'), null);
});

test('release util: latest-release parsing and checksum verification', () => {
  const parsed = parseLatestRelease({
    tag_name: 'v0.4.0',
    html_url: 'https://github.com/Powscrate/lemurix/releases/tag/v0.4.0',
    assets: [
      { name: 'lemurix_v0.4.0_linux_x64', browser_download_url: 'https://example.com/a', size: 123 },
      { name: 'SHA256SUMS', browser_download_url: 'https://example.com/sums', size: 10 },
      { bogus: true },
    ],
  });
  assert.equal(parsed.version, '0.4.0');
  assert.equal(parsed.assets.length, 2);
  assert.equal(parsed.assets[0].url, 'https://example.com/a');
  assert.equal(parseLatestRelease(null), null);
  assert.equal(parseLatestRelease({}), null);
  assert.equal(parseLatestRelease({ assets: [] }), null);

  const buf = Buffer.from('fake-binary-bytes');
  const sums = `${sha256Hex(buf)}  lemurix_v0.4.0_linux_x64\n`;
  assert.equal(verifyAssetChecksum(buf, sums, 'lemurix_v0.4.0_linux_x64'), true);
  assert.equal(verifyAssetChecksum(Buffer.from('tampered'), sums, 'lemurix_v0.4.0_linux_x64'), false);
  assert.equal(verifyAssetChecksum(buf, sums, 'lemurix_v0.4.0_macos_arm64'), false, 'missing entry fails closed');
});

test('update command: --check parses, newer release reported, source mode guided', async () => {
  const parsed = parseArgv(['update', '--check']);
  assert.equal(parsed.command, 'update');
  assert.equal(parsed.flags.check, true);

  const realFetch = globalThis.fetch;
  const realLog = console.log;
  const savedExit = process.exitCode;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  const fakeRelease = (tag) => () => Promise.resolve({
    ok: true,
    json: async () => ({ tag_name: tag, html_url: 'https://example.com/rel', assets: [] }),
  });
  try {
    globalThis.fetch = fakeRelease('v9.9.9');
    lines.length = 0;
    await cmdUpdate({ flags: { check: true } }, {});
    const checkOut = lines.join('\n');
    assert.match(checkOut, /v9\.9\.9 is available/);
    assert.ok(!checkOut.includes('from source'), '--check stops after reporting');

    lines.length = 0;
    await cmdUpdate({ flags: {} }, {});
    const out = lines.join('\n');
    assert.match(out, /v9\.9\.9 is available/);
    assert.match(out, /running Lemurix from source/, 'non-SEA runs get manual instructions, not a swap');

    globalThis.fetch = fakeRelease(`v${VERSION}`);
    lines.length = 0;
    await cmdUpdate({ flags: {} }, {});
    assert.match(lines.join('\n'), /up to date/);

    globalThis.fetch = () => Promise.reject(new Error('socket hang up'));
    lines.length = 0;
    await cmdUpdate({ flags: {} }, {});
    assert.match(lines.join('\n'), /Could not check for updates/);
    assert.equal(process.exitCode, 1);
  } finally {
    globalThis.fetch = realFetch;
    console.log = realLog;
    process.exitCode = savedExit;
  }
});


// Keep streamChat import referenced for future deep-probe tests.
void streamChat;
