import http from 'node:http';

/**
 * Start a local HTTP mock server. `handler(req, res, body, state)` receives the
 * parsed JSON body (if any). Returns { url (…/v1), port, state, requests, close }.
 */
export async function startMock(handler) {
  const state = { calls: 0, requests: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      const record = { method: req.method, url: req.url, headers: req.headers, body, raw };
      state.calls++;
      state.requests.push(record);
      try {
        await handler(req, res, body, state, record);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `mock handler error: ${err.message}` } }));
        } else {
          res.end();
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    port,
    state,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export function sendJson(res, status, obj, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
}

/** Stream OpenAI-style SSE data lines. Events may be objects or the string '[DONE]'. */
export async function sendSSE(res, events, { delayMs = 0, status = 200, headers = {} } = {}) {
  res.writeHead(status, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', ...headers });
  for (const evt of events) {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (res.destroyed) return;
    if (typeof evt === 'string') res.write(`data: ${evt}\n\n`);
    else res.write(`data: ${JSON.stringify(evt)}\n\n`);
  }
  if (!res.writableEnded) res.end();
}

export function textChunk(text, extra = {}) {
  return { choices: [{ index: 0, delta: { content: text }, finish_reason: null }], ...extra };
}

export function finishChunk(reason = 'stop', extra = {}) {
  return { choices: [{ index: 0, delta: {}, finish_reason: reason }], ...extra };
}

/** Build SSE events for a simple text answer split into pieces. */
export function textAnswer(pieces, { usage = null, finishReason = 'stop' } = {}) {
  const events = pieces.map((p) => textChunk(p));
  const last = finishChunk(finishReason);
  if (usage) last.usage = usage;
  events.push(last, '[DONE]');
  return events;
}

/** Build SSE events for one or more tool calls, streamed in fragments. */
export function toolCallAnswer(calls, { usage = null } = {}) {
  const events = [];
  // Initial delta with ids and names.
  events.push({
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          content: null,
          tool_calls: calls.map((c, i) => ({
            index: i,
            id: c.id || `call_${i}`,
            type: 'function',
            function: { name: c.name, arguments: '' },
          })),
        },
        finish_reason: null,
      },
    ],
  });
  // Stream arguments in two fragments per call.
  calls.forEach((c, i) => {
    const args = typeof c.args === 'string' ? c.args : JSON.stringify(c.args || {});
    const mid = Math.ceil(args.length / 2);
    for (const part of [args.slice(0, mid), args.slice(mid)]) {
      if (!part) continue;
      events.push({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: part } }] }, finish_reason: null }] });
    }
  });
  const last = finishChunk('tool_calls');
  if (usage) last.usage = usage;
  events.push(last, '[DONE]');
  return events;
}

export const sampleUsage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
