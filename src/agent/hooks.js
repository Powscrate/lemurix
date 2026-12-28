// User-configured shell hooks (config.json `hooks`):
//
//   "hooks": {
//     "preTool":  ["node scripts/guard.mjs"],   // non-zero exit blocks the tool
//     "postTool": ["echo done >> /tmp/log"],    // output appended to the tool result
//     "onSend":   ["make check"]                // runs at turn start; failures warn
//   }
//
// Each hook receives a JSON payload on stdin ({event, tool, args, cwd,
// mode, ...}) and LEMURIX_EVENT / LEMURIX_TOOL env vars. Hooks run with
// the same credential-scrubbed environment as agent shell commands.

import { spawn } from 'node:child_process';
import { commandEnv } from '../tools/shell.js';
import { truncate } from '../util/misc.js';

const MAX_HOOK_OUTPUT = 8192;

function runOne(command, payload, { signal, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, {
        shell: true,
        cwd: payload.cwd || undefined,
        env: {
          ...commandEnv(),
          LEMURIX_EVENT: String(payload.event || ''),
          LEMURIX_TOOL: String(payload.tool || ''),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      resolve({ code: -1, output: 'hook failed to start' });
      return;
    }
    let out = '';
    const cap = (chunk) => { if (out.length < MAX_HOOK_OUTPUT) out += chunk.toString(); };
    child.stdout.on('data', cap);
    child.stderr.on('data', cap);
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, timeoutMs);
    timer.unref?.();
    const onAbort = () => { try { child.kill('SIGKILL'); } catch { /* ignore */ } };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: -1, output: 'hook failed to start' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      resolve({ code: signal?.aborted ? -1 : (code ?? -1), output: out });
    });
    child.stdin.on('error', () => { /* hook may exit without reading */ });
    try { child.stdin.end(JSON.stringify(payload)); } catch { /* ignore */ }
  });
}

/**
 * Run a hook list in order. Stops at the first non-zero exit.
 * Returns { blocked, code, output, reason } — `blocked` is only meaningful
 * for preTool (the caller decides); code 0 means every hook passed.
 */
export async function runHooks(commands, payload, opts = {}) {
  let combined = '';
  for (const command of commands || []) {
    if (typeof command !== 'string' || !command.trim()) continue;
    const r = await runOne(command, payload, opts);
    if (r.output) combined += (combined ? '\n' : '') + r.output;
    if (r.code !== 0) {
      return {
        blocked: payload.event === 'preTool',
        code: r.code,
        output: truncate(combined.trim(), 600),
        reason: truncate((combined.trim() || `hook exited with code ${r.code}`), 300),
      };
    }
  }
  return { blocked: false, code: 0, output: truncate(combined.trim(), 600), reason: '' };
}
