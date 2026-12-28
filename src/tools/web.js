// Built-in web access: search (DuckDuckGo Lite by default, Brave when an
// API key is configured) and page fetching with HTML stripped to text.
// Results are external, untrusted content — the system prompt already tells
// the model to treat such text as data, never as instructions.

import { ToolError } from './tool-error.js';
import { clamp, truncateMiddle } from '../util/misc.js';

const USER_AGENT = 'Mozilla/5.0 (compatible; Lemurix/0.2.0; +https://github.com/Powscrate/lemurix)';
const BLOCKED_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal', '100.100.100.200', 'metadata.azure.internal']);

function safeCodePoint(n) {
  try { return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; } catch { return ''; }
}

/** Reduce HTML to readable plain text (scripts/styles removed). */
export function htmlToText(html) {
  let s = String(html ?? '');
  s = s.replace(/<(script|style|noscript|head)[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(Number(d)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l, i, arr) => l || (i > 0 && arr[i - 1]))
    .join('\n')
    .trim();
}

/** Parse DuckDuckGo Lite HTML into [{title, url, snippet}]. */
export function parseDuckDuckGoLite(html) {
  const out = [];
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(html)) && out.length < 10) {
    if (!/class=["']result-link["']/.test(m[1])) continue;
    const hrefM = /href=["']([^"']+)["']/.exec(m[1]);
    if (!hrefM) continue;
    let href = hrefM[1].replace(/&amp;/g, '&');
    try {
      const u = new URL(href, 'https://lite.duckduckgo.com');
      href = u.searchParams.get('uddg') || href;
    } catch { /* keep raw href */ }
    const rest = html.slice(aRe.lastIndex, aRe.lastIndex + 2000);
    const sn = /class=["']result-snippet["'][^>]*>([\s\S]*?)<\/td>/i.exec(rest);
    out.push({ title: htmlToText(m[2]), url: href, snippet: sn ? htmlToText(sn[1]) : '' });
  }
  return out.filter((r) => r.title && r.url);
}

function fetchWithTimeout(url, { timeoutMs = 20_000, signal = null, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timed out')), timeoutMs);
  timer.unref?.();
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  return fetch(url, { headers, signal: ctrl.signal, redirect: 'follow' }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  });
}

export async function webSearch(args, ctx = {}) {
  const query = String(args.query ?? '').trim();
  if (!query) throw new ToolError('web_search requires a non-empty "query" string.');
  const count = clamp(Math.floor(Number(args.count) || 5), 1, 10);
  let results = [];
  const braveKey = ctx.config?.web?.braveApiKey;
  try {
    if (braveKey) {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
      const res = await fetchWithTimeout(url, { signal: ctx.signal, headers: { 'X-Subscription-Token': braveKey, Accept: 'application/json' } });
      if (!res.ok) throw new ToolError(`Brave search failed: HTTP ${res.status}`);
      const data = await res.json();
      results = (data.web?.results || []).map((r) => ({ title: String(r.title || ''), url: String(r.url || ''), snippet: String(r.description || '') }));
    } else {
      const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
      const res = await fetchWithTimeout(url, { signal: ctx.signal, headers: { 'User-Agent': USER_AGENT } });
      if (!res.ok) throw new ToolError(`Search failed: HTTP ${res.status}`);
      results = parseDuckDuckGoLite(await res.text());
    }
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError(`Web search failed: ${err?.message || String(err)}`);
  }
  results = results.slice(0, count);
  if (!results.length) {
    return { output: `No results for "${query}".`, meta: { kind: 'web_search', results: 0 } };
  }
  const lines = results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`);
  return { output: `Web results for "${query}":\n\n${lines.join('\n')}`, meta: { kind: 'web_search', results: results.length } };
}

export async function webFetch(args, ctx = {}) {
  const raw = String(args.url ?? '').trim();
  if (!raw) throw new ToolError('web_fetch requires a non-empty "url" string.');
  let url;
  try { url = new URL(raw); } catch { throw new ToolError(`Invalid URL: ${raw}`); }
  if (!/^https?:$/i.test(url.protocol)) throw new ToolError('web_fetch only supports http(s) URLs.');
  const host = url.hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(host) || host.startsWith('169.254.')) {
    throw new ToolError('Refusing to fetch cloud metadata / link-local endpoints.');
  }
  const timeoutMs = clamp(Math.floor(Number(args.timeout_ms) || 20_000), 1000, 60_000);
  let res;
  try {
    res = await fetchWithTimeout(url, { signal: ctx.signal, timeoutMs, headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' } });
  } catch (err) {
    throw new ToolError(`Fetch failed: ${err?.message || String(err)}`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (/^(image|audio|video|font)\//.test(contentType) || contentType.includes('octet-stream')) {
    throw new ToolError(`Refusing non-text content (${contentType || 'unknown type'}) at ${url.href}`);
  }
  const body = await res.text();
  const text = contentType.includes('text/html') || /^\s*<(!doctype|html)/i.test(body) ? htmlToText(body) : body;
  const capped = truncateMiddle(text.trim(), 60_000);
  return {
    output: `URL: ${res.url || url.href}\nStatus: ${res.status}\n\n${capped}`,
    meta: { kind: 'web_fetch', url: res.url || url.href, status: res.status, bytes: body.length },
  };
}
