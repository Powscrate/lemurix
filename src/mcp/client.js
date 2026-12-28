// Minimal Model Context Protocol client (zero dependencies).
//
// Servers are declared in config.json:
//
//   "mcpServers": {
//     "fs":  { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path"] },
//     "api": { "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer …" } }
//   }
//
// Transports: stdio (newline-delimited JSON-RPC) and streamable HTTP
// (POST JSON-RPC; JSON or SSE responses). Tools surface to the model as
// `mcp__<server>__<tool>` and route through the normal permission layer
// (always asked, never in Plan mode — see permissions.js).

import { spawn } from 'node:child_process';

export function mcpToolName(server, tool) {
  return `mcp__${String(server).replace(/[^a-zA-Z0-9_-]/g, '-') }__${String(tool).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function normalizeSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  const out = { ...schema };
  delete out.$schema;
  if (out.type !== 'object') out.type = 'object';
  if (!out.properties || typeof out.properties !== 'object') out.properties = {};
  return out;
}

export function formatMcpResult(res) {
  const parts = [];
  for (const c of res?.content || []) {
    if (!c || typeof c !== 'object') continue;
    if (c.type === 'text' && typeof c.text === 'string') parts.push(c.text);
    else if (c.type === 'image') parts.push(`[MCP image content (${c.mimeType || 'image'}) omitted — text models cannot display it]`);
    else if (c.type === 'resource') {
      const r = c.resource || {};
      if (typeof r.text === 'string') parts.push(r.text);
      else parts.push(`[MCP resource: ${r.uri || 'unknown'}]`);
    } else if (c.type === 'audio') parts.push('[MCP audio content omitted]');
  }
  if (!parts.length && res?.structuredContent !== undefined) {
    try { parts.push(JSON.stringify(res.structuredContent)); } catch { /* ignore */ }
  }
  return parts.join('\n');
}

class StdioMcpClient {
  constructor(name, def) {
    this.name = name;
    this.def = def;
    this.tools = [];
    this.child = null;
    this.buf = '';
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.stderrTail = '';
  }

  async connect(timeoutMs = 15_000) {
    const { command, args = [], cwd, env } = this.def;
    this.child = spawn(command, args, {
      cwd: cwd || undefined,
      env: { ...process.env, ...(env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (d) => this._onData(d));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (d) => { this.stderrTail = (this.stderrTail + d).slice(-1000); });
    this.child.on('error', (err) => this._failAll(err));
    this.child.on('close', () => {
      this.closed = true;
      this._failAll(new Error(`MCP server "${this.name}" exited${this.stderrTail ? `: ${this.stderrTail.trim().split('\n').pop()}` : ''}`));
    });
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'lemurix', version: '0.2.0' },
    }, timeoutMs);
    this._notify('notifications/initialized', {});
    const list = await this.request('tools/list', {}, timeoutMs);
    this.tools = Array.isArray(list?.tools) ? list.tools : [];
    return this;
  }

  _failAll(err) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  _onData(d) {
    this.buf += d;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (line) this._onLine(line);
    }
  }

  _onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id === undefined || msg.id === null) return; // notification from server
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.message || `MCP error (${msg.error.code ?? 'unknown'})`));
    else p.resolve(msg.result);
  }

  request(method, params, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.child) return reject(new Error(`MCP server "${this.name}" is not connected.`));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (err) => {
          if (err) { this.pending.delete(id); clearTimeout(timer); reject(err); }
        });
      } catch (err) {
        this.pending.delete(id); clearTimeout(timer); reject(err);
      }
    });
  }

  _notify(method, params) {
    try { this.child?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`); } catch { /* closed */ }
  }

  async callTool(name, args = {}, { signal } = {}) {
    const req = this.request('tools/call', { name, arguments: args || {} }, 120_000);
    if (!signal) return req;
    return Promise.race([
      req,
      new Promise((_, reject) => {
        if (signal.aborted) reject(new Error('Cancelled by user.'));
        else signal.addEventListener('abort', () => reject(new Error('Cancelled by user.')), { once: true });
      }),
    ]);
  }

  async close() {
    this.closed = true;
    try { this.child?.stdin.end(); } catch { /* ignore */ }
    try { this.child?.kill('SIGTERM'); } catch { /* ignore */ }
    const killer = setTimeout(() => { try { this.child?.kill('SIGKILL'); } catch { /* ignore */ } }, 1500);
    killer.unref?.();
  }
}

class HttpMcpClient {
  constructor(name, def) {
    this.name = name;
    this.def = def;
    this.tools = [];
    this.nextId = 1;
    this.sessionId = null;
  }

  async connect(timeoutMs = 15_000) {
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'lemurix', version: '0.2.0' },
    }, timeoutMs);
    const list = await this.request('tools/list', {}, timeoutMs);
    this.tools = Array.isArray(list?.tools) ? list.tools : [];
    return this;
  }

  async request(method, params, timeoutMs = 30_000) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.def.headers || {}),
    };
    let res;
    try {
      res = await fetch(this.def.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(`MCP HTTP request to "${this.name}" failed: ${err?.message || String(err)}`);
    }
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (!res.ok) throw new Error(`MCP HTTP "${this.name}" returned ${res.status}`);
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream')) {
      const text = await res.text();
      for (const line of text.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        let msg;
        try { msg = JSON.parse(payload); } catch { continue; }
        if (msg.error) throw new Error(msg.error.message || 'MCP error');
        if (msg.result !== undefined) return msg.result;
      }
      throw new Error(`MCP HTTP "${this.name}" stream contained no result`);
    }
    const body = await res.json().catch(() => null);
    if (!body) throw new Error(`MCP HTTP "${this.name}" returned an unreadable response`);
    if (body.error) throw new Error(body.error.message || 'MCP error');
    return body.result;
  }

  async callTool(name, args = {}) {
    return this.request('tools/call', { name, arguments: args || {} }, 120_000);
  }

  async close() {
    if (!this.sessionId) return;
    try {
      await fetch(this.def.url, { method: 'DELETE', headers: { 'Mcp-Session-Id': this.sessionId }, signal: AbortSignal.timeout(3000) });
    } catch { /* best effort */ }
    this.sessionId = null;
  }
}

async function connectServer(name, def, timeoutMs) {
  if (def && typeof def.command === 'string' && def.command.trim()) {
    return new StdioMcpClient(name, def).connect(timeoutMs);
  }
  if (def && typeof def.url === 'string' && def.url.trim()) {
    return new HttpMcpClient(name, def).connect(timeoutMs);
  }
  throw new Error('server definition needs a "command" (stdio) or "url" (HTTP)');
}

/**
 * Owns all configured MCP servers. Connect is failure-isolated: a broken
 * server is reported in the results, never thrown into the agent loop.
 */
export class McpManager {
  constructor(servers = {}) {
    this.defs = servers && typeof servers === 'object' ? servers : {};
    this.clients = new Map();
    this.tools = new Map(); // fullName -> { server, tool }
    this.errors = new Map();
  }

  static fromConfig(config) {
    return new McpManager(config?.mcpServers || {});
  }

  get configuredCount() { return Object.keys(this.defs).length; }
  get toolCount() { return this.tools.size; }

  async connectAll({ timeoutMs = 15_000 } = {}) {
    const results = [];
    for (const [name, def] of Object.entries(this.defs)) {
      try {
        const client = await connectServer(name, def, timeoutMs);
        this.clients.set(name, client);
        this.errors.delete(name);
        let count = 0;
        for (const tool of client.tools) {
          if (!tool?.name) continue;
          this.tools.set(mcpToolName(name, tool.name), { server: name, tool });
          count += 1;
        }
        results.push({ name, ok: true, tools: count });
      } catch (err) {
        this.errors.set(name, err?.message || String(err));
        results.push({ name, ok: false, error: err?.message || String(err) });
      }
    }
    return results;
  }

  schemas() {
    return [...this.tools.entries()].map(([name, { server, tool }]) => ({
      type: 'function',
      function: {
        name,
        description: `[MCP:${server}] ${tool.description || tool.name}`,
        parameters: normalizeSchema(tool.inputSchema),
      },
    }));
  }

  hasTool(name) { return this.tools.has(name); }

  async call(fullName, args = {}, { signal } = {}) {
    const rec = this.tools.get(fullName);
    if (!rec) {
      return { ok: false, isError: true, content: `Error: MCP tool "${fullName}" is not available (no connected server provides it).`, meta: {} };
    }
    const client = this.clients.get(rec.server);
    if (!client) {
      return { ok: false, isError: true, content: `Error: MCP server "${rec.server}" is not connected.`, meta: {} };
    }
    try {
      const res = await client.callTool(rec.tool.name, args || {}, { signal });
      const isError = Boolean(res?.isError);
      return {
        ok: !isError,
        isError,
        content: formatMcpResult(res) || '(empty result)',
        meta: { kind: 'mcp', mcpServer: rec.server, mcpTool: rec.tool.name },
      };
    } catch (err) {
      return { ok: false, isError: true, content: `Error: MCP tool ${fullName} failed: ${err?.message || String(err)}`, meta: {} };
    }
  }

  status() {
    return Object.keys(this.defs).map((name) => {
      const client = this.clients.get(name);
      if (client) {
        return {
          name,
          connected: true,
          tools: [...this.tools.values()].filter((t) => t.server === name).map((t) => t.tool.name),
        };
      }
      return { name, connected: false, tools: [], error: this.errors.get(name) || 'not connected' };
    });
  }

  async dispose() {
    for (const client of this.clients.values()) {
      try { await client.close(); } catch { /* ignore */ }
    }
    this.clients.clear();
    this.tools.clear();
  }
}
