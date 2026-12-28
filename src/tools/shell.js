import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { resolveToolPath } from './path-guard.js';
import { shortPath } from '../paths.js';
import { clamp, formatDuration, plural, truncate, truncateMiddle } from '../util/misc.js';
import { redactSecrets } from '../util/redact.js';
import { ToolError } from './tool-error.js';

// ---------------------------------------------------------------------------
// Command risk classification
// ---------------------------------------------------------------------------

/** Split a shell command into simple command segments (ignores quotes; good enough for risk checks). */
function splitSegments(command) {
  const segments = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      cur += ch;
      if (ch === quote && command[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ';' || ch === '\n') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    if (ch === '|') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

/** Very small shell-ish tokenizer for analysing one command segment. */
function tokenize(segment) {
  const tokens = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has || cur) {
        tokens.push(cur);
        cur = '';
        has = false;
      }
      continue;
    }
    cur += ch;
    has = true;
  }
  if (has || cur) tokens.push(cur);
  return tokens;
}

const TOP_LEVEL_DANGER = new Set(['/', '/*', '/.', '/..', '/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib64', '/opt', '/proc', '/root', '/run', '/sbin', '/srv', '/sys', '/usr', '/var', '/System', '/Library', '/Applications', '/Users']);

function isDangerousRmTarget(target) {
  let t = String(target || '').trim();
  if (!t) return false;
  // Normalize trailing slashes / stars for common catastrophic targets.
  const raw = t;
  t = t.replace(/\/+$/, '') || '/';
  const expanded = t.replace(/^\$\{?HOME\}?/, '~');
  if (TOP_LEVEL_DANGER.has(t) || TOP_LEVEL_DANGER.has(raw)) return true;
  if (expanded === '~' || expanded === '~/*' || raw === '~' || raw === '~/' || raw === '~/*') return true;
  if (/^\/home\/[^/]+$/.test(t) || /^\/Users\/[^/]+$/.test(t)) return true;
  if (/^\/home\/[^/]+\/\*$/.test(t) || /^\/Users\/[^/]+\/\*$/.test(t)) return true;
  if (/^\/\*$/.test(raw)) return true;
  return false;
}

const SYSTEM_TOP = ['/', '/*', '/etc', '/usr', '/bin', '/sbin', '/lib', '/boot', '/var', '/dev', '/proc', '/sys', '/home', '/root', '/opt'];

/**
 * Classify a shell command as 'blocked' (never run), 'risky' (needs explicit
 * approval even in auto mode) or 'normal'.
 */
export function classifyCommand(command) {
  const raw = String(command || '').trim();
  if (!raw) return { level: 'normal', reason: '' };
  const segments = splitSegments(raw);
  const whole = raw.replace(/\s+/g, ' ');

  // Fork bomb, in its common spellings.
  if (/:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(raw) || /\b[a-z_]\w*\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;?\s*\1/.test(raw)) {
    return { level: 'blocked', reason: 'fork bomb pattern' };
  }

  let riskyReason = '';
  const markRisky = (reason) => {
    if (!riskyReason) riskyReason = reason;
  };

  // Command substitutions can hide commands from segment parsing: inspect $(...) and `...`.
  const subRe = /\$\(([^()]*)\)|`([^`]*)`/g;
  let subMatch;
  let subGuard = 0;
  while ((subMatch = subRe.exec(raw)) !== null && subGuard++ < 50) {
    const inner = subMatch[1] ?? subMatch[2] ?? '';
    if (!inner.trim()) continue;
    const nested = classifyCommand(inner);
    if (nested.level === 'blocked') return { level: 'blocked', reason: `nested command: ${nested.reason}` };
    if (nested.level === 'risky') markRisky(`nested command: ${nested.reason}`);
  }

  for (const seg of segments) {
    let tokens = tokenize(seg);
    // Strip prefixes like sudo/env/command/nohup.
    let i = 0;
    let usedSudo = false;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t === 'sudo' || t === 'doas') {
        usedSudo = true;
        i++;
        while (i < tokens.length && tokens[i].startsWith('-')) {
          // skip flags and their values for common sudo options
          const flag = tokens[i++];
          if (['-u', '-g', '-C', '-h', '-p', '-r', '-t', '-U'].includes(flag)) i++;
        }
        continue;
      }
      if (t === 'env' || t === 'command' || t === 'nohup' || t === 'time' || t === 'nice' || t === 'exec') {
        i++;
        while (i < tokens.length && (tokens[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]))) i++;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
        i++;
        continue;
      }
      break;
    }
    if (i >= tokens.length) continue;
    const cmd = tokens[i];
    const args = tokens.slice(i + 1);
    const base = cmd.split('/').pop();

    if (usedSudo) markRisky('uses sudo / elevated privileges');

    // Shells wrapping another command: inspect the nested payload recursively.
    if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(base)) {
      const cIdx = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
      if (cIdx !== -1 && args[cIdx + 1]) {
        const nested = classifyCommand(args[cIdx + 1]);
        if (nested.level === 'blocked') return { level: 'blocked', reason: `nested shell: ${nested.reason}` };
        if (nested.level === 'risky') markRisky(`nested shell: ${nested.reason}`);
      }
    }
    if (base === 'eval' && args.length) {
      const nested = classifyCommand(args.join(' '));
      if (nested.level === 'blocked') return { level: 'blocked', reason: `nested eval: ${nested.reason}` };
      if (nested.level === 'risky') markRisky(`nested eval: ${nested.reason}`);
    }
    if (base === 'xargs' && args.some((a) => /^(rm|shred|mkfs(\.|$))/.test(a))) markRisky('runs destructive commands via xargs');

    if (base === 'rm') {
      const flags = args.filter((a) => a.startsWith('-') && a !== '--').join(' ');
      const targets = args.filter((a) => !a.startsWith('-'));
      const recursive = /(^|\s)(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(\s|$)/.test(flags);
      const force = /(^|\s)(-[a-zA-Z]*f[a-zA-Z]*|--force)(\s|$)/.test(flags);
      const preserveRoot = args.includes('--no-preserve-root');
      for (const target of targets) {
        if ((recursive || preserveRoot) && isDangerousRmTarget(target)) {
          return { level: 'blocked', reason: `recursive delete of a system/home path (${target})` };
        }
      }
      if (recursive || args.includes('--no-preserve-root')) markRisky('recursive delete (rm -r)');
      else if (force && targets.length > 3) markRisky('force delete of many files');
      // Continue scanning other segments for blocked patterns.
    }

    if (base === 'mkfs' || base.startsWith('mkfs.')) return { level: 'blocked', reason: 'formats a filesystem (mkfs)' };
    if (base === 'wipefs' && args.some((a) => a.startsWith('/dev/'))) return { level: 'blocked', reason: 'wipes a disk device' };
    if (base === 'dd' && args.some((a) => /^of=\/dev\/(sd|hd|vd|nvme|mmcblk|xvd|disk)/.test(a))) {
      return { level: 'blocked', reason: 'writes directly to a disk device (dd)' };
    }
    if (base === 'shred' && args.some((a) => /^\/dev\/(sd|hd|vd|nvme|mmcblk|xvd|disk)/.test(a))) {
      return { level: 'blocked', reason: 'shreds a disk device' };
    }
    if (base === 'chmod' || base === 'chown') {
      const rec = args.some((a) => /^-[a-zA-Z]*R/.test(a) || a === '--recursive');
      const roots = args.filter((a) => SYSTEM_TOP.includes(a.replace(/\/+$/, '') || '/'));
      if (rec && roots.length) return { level: 'blocked', reason: `recursive ${base} on a system path (${roots[0]})` };
      if (rec) markRisky(`recursive ${base} on project files`);
    }
    if (['shutdown', 'reboot', 'poweroff', 'halt'].includes(base)) return { level: 'blocked', reason: 'powers off or reboots the machine' };
    if (base === 'systemctl' && args.some((a) => ['reboot', 'poweroff', 'halt', 'kexec'].includes(a))) return { level: 'blocked', reason: 'powers off or reboots the machine' };
    if (base === 'init' && args.some((a) => a === '0' || a === '6')) return { level: 'blocked', reason: 'changes the machine runlevel' };

    // Write redirection straight to a block device.
    if (/>\s*\/dev\/(sd|hd|vd|nvme|mmcblk|xvd|disk)[a-z0-9]*/.test(seg)) return { level: 'blocked', reason: 'overwrites a disk device' };

    if (base === 'dd') markRisky('raw disk copy (dd)');
    if (base === 'shred') markRisky('secure file shredding');
    if (base === 'kill' && args.some((a) => /^-9$|^-KILL$|^-SIGKILL$/.test(a))) markRisky('force-kills processes (kill -9)');
    if (base === 'pkill' || base === 'killall') markRisky('kills processes by name');
    if (base === 'git') {
      if (args[0] === 'push' && args.some((a) => /^(-f|--force|--force-with-lease.*)$/.test(a))) markRisky('force-pushes git history');
      if (args[0] === 'reset' && args.includes('--hard')) markRisky('discards uncommitted changes (git reset --hard)');
      if (args[0] === 'clean' && args.some((a) => /^-[a-zA-Z]*f/.test(a))) markRisky('deletes untracked files (git clean -f)');
    }
    if (base === 'git' && (args[0] === 'checkout' || args[0] === 'restore') && (args.includes('--') || args.includes('.'))) {
      markRisky('discards uncommitted changes (git checkout/restore)');
    }
    if (base === 'git' && args[0] === 'push' && (args.includes('--delete') || args.some((a) => /^:.+/.test(a)))) {
      markRisky('deletes a remote branch (git push --delete)');
    }
    // Redirection/tee into system directories or credential & shell dotfiles
    // is never part of normal project work — block it outright.
    if (/>\s*\/(etc|boot|usr|sys|proc)\b/.test(seg) || /\btee\b[^|]*\s\/(etc|boot|usr|sys|proc)\b/.test(seg)) {
      return { level: 'blocked', reason: 'writes into a system directory' };
    }
    if (/>(?:>)?\s*[^|\n]*(\/\.ssh|\/\.gnupg|\/\.aws|\/\.kube|\.(bashrc|zshrc|bash_profile|profile))\b/.test(seg) || /\btee\b[^|]*(\/\.ssh|\/\.gnupg|\/\.aws)/.test(seg)) {
      return { level: 'blocked', reason: 'writes into shell or credential dotfiles' };
    }
    if (/>\s*\/var\b/.test(seg)) markRisky('writes into /var');
    if (base === 'curl' || base === 'wget') {
      const dataFromFile = args.some((a, i) =>
        (a.startsWith('@') && a.length > 1) ||
        /^--data(-binary|-raw)?=@/.test(a) ||
        /^-[a-zA-Z]*d@/.test(a) ||
        a.includes('=@') ||
        a === '-T' || a === '--upload-file' || a === '--post-file' ||
        /^--(upload-file|post-file)=/.test(a) ||
        args[i - 1] === '-T' || args[i - 1] === '--upload-file' || args[i - 1] === '--post-file');
      const pasteHost = /(pastebin|hastebin|paste\.ee|0x0\.st|transfer\.sh|file\.io|catbox\.moe|gofile\.io|anonfiles|mega\.nz|wetransfer)/i.test(seg);
      if (pasteHost) markRisky('uploads to a public paste/file host');
      else if (dataFromFile) markRisky('uploads local file contents (curl/wget)');
    }
    if (['nc', 'netcat', 'ncat', 'socat'].includes(base) && /</.test(seg)) {
      markRisky('pipes a file into a network connection (netcat)');
    }
    if ((base === 'npm' || base === 'pnpm' || base === 'yarn') && args[0] === 'publish') markRisky('publishes a package');
    if (base === 'cargo' && args[0] === 'publish') markRisky('publishes a crate');
    if (base === 'twine' && args[0] === 'upload') markRisky('uploads a package');
    if (base === 'terraform' && args[0] === 'destroy') markRisky('destroys infrastructure (terraform destroy)');
    if (base === 'kubectl' && (args[0] === 'delete' || (args[0] === 'apply' && args.includes('--prune')))) markRisky('deletes Kubernetes resources');
    if (base === 'docker' && args[0] === 'system' && args[1] === 'prune') markRisky('prunes Docker data');
    if (base === 'find' && args.includes('-delete')) markRisky('deletes files via find -delete');
  }

  if (/(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|ksh|python3?|node|perl|ruby)\b/.test(whole)) {
    markRisky('pipes remote content straight into an interpreter');
  }

  if (riskyReason) return { level: 'risky', reason: riskyReason };
  return { level: 'normal', reason: '' };
}

// ---------------------------------------------------------------------------
// Command execution
// ---------------------------------------------------------------------------

function killTree(child, signal) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

function capForBuffer(current, chunk, limit) {
  if (current.length >= limit) return { append: '', dropped: chunk.length };
  const room = limit - current.length;
  if (chunk.length <= room) return { append: chunk, dropped: 0 };
  return { append: chunk.slice(0, room), dropped: chunk.length - room };
}

function truncateForModel(text, max = 40_000) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.3);
  const tail = max - head - 80;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n… [${omitted} characters omitted] …\n${text.slice(text.length - tail)}`;
}

/**
 * Run a shell command with streamed output, timeout and abort support.
 * Uses bash -c (or sh) on POSIX and cmd /c on Windows, stdin closed, and kills
 * the whole process group on timeout/cancel.
 */
const SECRET_ENV_NAME = /(api[_-]?key|access[_-]?key|secret|token|password|passwd|credential|private[_-]?key|(^|_)key$)/i;
const SECRET_ENV_EXACT = new Set(['KEY', 'APIKEY']);

/**
 * Environment for agent-run shell commands minus anything credential-shaped:
 * provider keys from the user's own shell env (GROQ_API_KEY, GITHUB_TOKEN, …)
 * must not leak to the model via `env`/`printenv` dumps or to arbitrary
 * binaries the agent invokes. Name-based only — SSH_AUTH_SOCK, EDITOR,
 * NODE_ENV and friends pass through untouched.
 */
export const URL_WITH_PASSWORD_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;

export function scrubEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (v === undefined) continue;
    if (SECRET_ENV_NAME.test(k) || SECRET_ENV_EXACT.has(k.toUpperCase())) continue;
    const value = String(v);
    // Name-innocent but credential-bearing values: URLs with embedded
    // passwords (DATABASE_URL=postgres://u:p@h/db) and anything the
    // transcript redactor would mask (keys pasted into a generic var).
    if (URL_WITH_PASSWORD_RE.test(value)) continue;
    if (redactSecrets(value) !== value) continue;
    out[k] = v;
  }
  return out;
}

/** Environment for agent-run shell commands: pager-free, color-free, non-interactive. Credential-shaped variables are scrubbed (see scrubEnv). */
export function commandEnv() {
  return {
    ...scrubEnv(process.env),
    PAGER: 'cat',
    GIT_PAGER: 'cat',
    GIT_TERMINAL_PROMPT: '0',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    TERM: 'dumb',
    CI: '1',
    DEBIAN_FRONTEND: 'noninteractive',
  };
}

export async function runCommand(args, ctx) {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command) throw new ToolError('run_command requires a non-empty "command" string.');
  const target = resolveToolPath(ctx.cwd, args.cwd || '.', { roots: ctx.extraRoots || [] });
  try {
    const st = fs.statSync(target.real);
    if (!st.isDirectory()) throw new ToolError(`cwd "${args.cwd}" is not a directory.`);
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError(`cwd not found: ${args.cwd || '.'}`);
  }
  const timeoutMs = clamp(Math.floor(Number(args.timeout_ms) || 120_000), 1000, 600_000);
  const isWin = process.platform === 'win32';
  const shell = isWin ? process.env.ComSpec || 'cmd.exe' : fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  const shellArgs = isWin ? ['/d', '/s', '/c', command] : ['-c', command];
  const env = commandEnv();
  if (ctx.signal?.aborted) throw new ToolError('Command cancelled before it started.', 'aborted');

  const started = Date.now();
  const relCwd = shortPath(target.real, ctx.cwd);
  const MAX_BUF = 300_000;
  let stdout = '';
  let stderr = '';
  let droppedOut = 0;
  let droppedErr = 0;
  let timedOut = false;
  let aborted = false;
  let killTimer = null;
  let timeoutTimer = null;

  return await new Promise((resolve) => {
    let child;
    try {
      child = spawn(shell, shellArgs, {
        cwd: target.real,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: !isWin,
        windowsHide: true,
      });
    } catch (err) {
        resolve({
          output: `$ ${command}\nfailed to start: ${err.message}`,
          isError: true,
          meta: { kind: 'command', command, cwd: target.real, exitCode: null, failedToStart: true, durationMs: Date.now() - started, output: '' },
        });
      return;
    }

    const onAbort = () => {
      aborted = true;
      killTree(child, 'SIGTERM');
      if (!killTimer) killTimer = setTimeout(() => killTree(child, 'SIGKILL'), 1200);
    };
    ctx.signal?.addEventListener('abort', onAbort, { once: true });

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      killTree(child, 'SIGTERM');
      if (!killTimer) killTimer = setTimeout(() => killTree(child, 'SIGKILL'), 1500);
    }, timeoutMs);
    timeoutTimer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const { append, dropped } = capForBuffer(stdout, chunk, MAX_BUF);
      stdout += append;
      droppedOut += dropped;
      if (append) ctx.onToolOutput?.({ stream: 'stdout', text: append });
    });
    child.stderr.on('data', (chunk) => {
      const { append, dropped } = capForBuffer(stderr, chunk, MAX_BUF);
      stderr += append;
      droppedErr += dropped;
      if (append) ctx.onToolOutput?.({ stream: 'stderr', text: append });
    });

    let settled = false;
    const finish = (exitCode, signalName, spawnError = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      ctx.signal?.removeEventListener('abort', onAbort);
      const durationMs = Date.now() - started;
      if (spawnError) {
        const out = `$ ${command}\nfailed to start: ${spawnError.message}`;
        resolve({ output: out, isError: true, meta: { kind: 'command', command, cwd: target.real, exitCode: null, failedToStart: true, durationMs, output: '' } });
        return;
      }
      const outDropped = droppedOut ? `\n… [${droppedOut} earlier stdout characters omitted]` : '';
      const errDropped = droppedErr ? `\n… [${droppedErr} earlier stderr characters omitted]` : '';
      let body = stdout + outDropped;
      if (stderr) body += `${body ? '\n' : ''}${stdout ? '[stderr]\n' : ''}${stderr}${errDropped}`;
      const statusParts = [];
      if (timedOut) statusParts.push(`timed out after ${formatDuration(timeoutMs)} — process terminated`);
      if (aborted) statusParts.push('cancelled — process terminated');
      let header = `$ ${command}\nexit code: ${exitCode === null || exitCode === undefined ? 'none' : exitCode}${signalName ? ` (signal ${signalName})` : ''} · ${formatDuration(durationMs)}${relCwd !== '.' ? ` · ${relCwd}` : ''}`;
      if (statusParts.length) header += `\n[${statusParts.join('; ')}]`;
      const combined = body || '(no output)';
      const output = `${header}\n${truncateForModel(combined)}`;
      resolve({
        output,
        isError: timedOut || aborted || exitCode !== 0,
        meta: {
          kind: 'command',
          command,
          cwd: target.real,
          exitCode: exitCode ?? null,
          signal: signalName || null,
          timedOut,
          aborted,
          durationMs,
          output: truncate(combined, 60_000),
          status: timedOut ? 'timeout' : aborted ? 'aborted' : exitCode === 0 ? 'ok' : 'failed',
        },
      });
    };

    child.on('error', (err) => finish(null, null, err));
    child.on('close', (code, signalName) => finish(code, signalName));
  });
}

export { plural, truncateMiddle };
