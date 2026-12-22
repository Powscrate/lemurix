// OpenRouter OAuth PKCE flow: sign in through the browser and receive a
// user-controlled API key. Localhost callbacks work on any port.
// Docs: https://openrouter.ai/docs/use-cases/oauth-pkce
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { ProviderError, errorFromResponse, networkError, abortProviderError } from './errors.js';
import { safeJsonParse } from '../util/misc.js';

const OPENROUTER = { id: 'openrouter', name: 'OpenRouter' };
const AUTH_BASE = 'https://openrouter.ai/auth';
const EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';

export function makePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildOpenRouterAuthUrl({ challenge, callbackUrl = null, state = null, keyLabel = 'Lemurix', authBase = AUTH_BASE }) {
  const url = new URL(authBase);
  if (callbackUrl) url.searchParams.set('callback_url', callbackUrl);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (state) url.searchParams.set('state', state);
  if (keyLabel) url.searchParams.set('key_label', keyLabel);
  return url.toString();
}

/** Exchange an authorization code for an OpenRouter API key. */
export async function exchangeOpenRouterCode({ code, verifier, fetchImpl = fetch, exchangeUrl = EXCHANGE_URL, timeoutMs = 20_000 }) {
  if (!code || !verifier) throw new ProviderError('Missing OpenRouter authorization code.', { provider: 'openrouter', code: 'oauth_invalid', fallback: false });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(Object.assign(new Error('OpenRouter key exchange timed out'), { name: 'TimeoutError' })), timeoutMs);
  timer.unref?.();
  let res;
  try {
    res = await fetchImpl(exchangeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Lemurix/0.1' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'TimeoutError') {
      throw new ProviderError('OpenRouter key exchange timed out. Check your connection and try again.', { provider: 'openrouter', code: 'timeout', fallback: false });
    }
    throw networkError(err, { provider: OPENROUTER });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const err = errorFromResponse({ status: res.status, bodyText: text, headers: res.headers, provider: OPENROUTER });
    // 400/403 from the exchange mean the code/verifier is invalid or expired.
    if (res.status === 400 || res.status === 403) {
      err.code = 'oauth_exchange_failed';
      err.fallback = false;
      err.message = `OpenRouter refused the authorization code (HTTP ${res.status}).${err.detail ? ` ${err.detail}` : ''} Codes expire after 10 minutes — start the login again.`;
    }
    throw err;
  }
  const json = safeJsonParse(text, null);
  if (!json || typeof json.key !== 'string' || !json.key) {
    throw new ProviderError('OpenRouter did not return an API key. Try signing in again.', { provider: 'openrouter', code: 'bad_response', fallback: false });
  }
  return { key: json.key };
}

/** Best-effort browser launch. Returns true if a launcher was started. */
export function openBrowser(url) {
  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
      return true;
    }
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
      return true;
    }
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0;background:#07110f;color:#e9f1ec;font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh"><div style="max-width:34rem;padding:2rem;text-align:center"><div style="font-size:2rem;letter-spacing:.12em;color:#ffb454;font-weight:700;margin-bottom:.75rem">◆ LEMURIX</div><p>${body}</p></div></body></html>`;
}

/**
 * Run the browser PKCE flow with a temporary localhost callback server.
 * Resolves { key }. onUrl receives the authorization URL (caller can print it
 * if the browser did not open). Abort with signal, or let timeoutMs elapse.
 */
export async function openRouterOAuth({ onUrl = () => {}, launchBrowser = true, timeoutMs = 180_000, signal = null, keyLabel = 'Lemurix', exchangeUrl = EXCHANGE_URL, authBase = AUTH_BASE } = {}) {
  const { verifier, challenge } = makePkce();
  const state = crypto.randomBytes(16).toString('base64url');
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  // OpenRouter accepts localhost callbacks on any port.
  const callbackUrl = `http://localhost:${port}/callback`;
  const authUrl = buildOpenRouterAuthUrl({ challenge, callbackUrl, state, keyLabel, authBase });

  let resolveCode;
  let rejectCode;
  const codePromise = new Promise((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  let settled = false;
  const settle = (fn, value) => {
    if (settled) return;
    settled = true;
    fn(value);
  };

  server.on('request', (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('Bad request');
      return;
    }
    if (url.pathname !== '/callback') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const send = (status, title, body) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
      res.end(page(title, body));
    };
    const oauthError = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const returnedState = url.searchParams.get('state');
    if (oauthError) {
      send(400, 'Authorization denied', 'Authorization was denied. You can close this tab and try again from Lemurix.');
      settle(rejectCode, new ProviderError(`OpenRouter authorization was denied${url.searchParams.get('error_description') ? `: ${url.searchParams.get('error_description')}` : ''}.`, { provider: 'openrouter', code: 'oauth_denied', fallback: false }));
      return;
    }
    if (!code || (returnedState && returnedState !== state)) {
      send(400, 'Invalid callback', 'This authorization callback is invalid or expired. Close this tab and start the login again from Lemurix.');
      settle(rejectCode, new ProviderError('OpenRouter returned an invalid authorization callback (missing code or state mismatch).', { provider: 'openrouter', code: 'oauth_invalid', fallback: false }));
      return;
    }
    send(200, 'Connected', 'Lemurix is connected to OpenRouter. You can close this tab and return to your terminal.');
    settle(resolveCode, code);
  });

  const timer = setTimeout(() => {
    settle(rejectCode, new ProviderError('Timed out waiting for OpenRouter authorization in the browser. Start the login again.', { provider: 'openrouter', code: 'oauth_timeout', fallback: false }));
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => settle(rejectCode, abortProviderError({ provider: OPENROUTER }));
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    onUrl(authUrl);
    if (launchBrowser) openBrowser(authUrl);
    const code = await codePromise;
    return await exchangeOpenRouterCode({ code, verifier, exchangeUrl });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    await new Promise((resolve) => server.close(() => resolve()));
  }
}
