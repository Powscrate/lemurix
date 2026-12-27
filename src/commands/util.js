import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { expandHome, displayPath } from '../paths.js';
import { formatTokens } from '../util/misc.js';

export class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

const ALIASES = {
  google: 'gemini',
  'google-gemini': 'gemini',
  gemini: 'gemini',
  'open-router': 'openrouter',
  openrouter: 'openrouter',
  or: 'openrouter',
  mistral: 'mistral',
  mistralai: 'mistral',
  groq: 'groq',
  cerebras: 'cerebras',
  sambanova: 'sambanova',
  samba: 'sambanova',
  cohere: 'cohere',
  nvidia: 'nvidia',
  nim: 'nvidia',
  cloudflare: 'cloudflare',
  cf: 'cloudflare',
  ollama: 'ollama',
  lmstudio: 'lmstudio',
  'lm-studio': 'lmstudio',
  requesty: 'requesty',
  zen: 'opencode-zen',
  opencode: 'opencode-zen',
  opencodezen: 'opencode-zen',
  novita: 'novita',
  modelscope: 'modelscope',
  ms: 'modelscope',
  chatanywhere: 'chatanywhere',
  pollinations: 'pollinations',
  puter: 'puter',
  llm7: 'llm7',
  llm7io: 'llm7',
  aihubmix: 'aihubmix',
  hubmix: 'aihubmix',
  tokenhub: 'tokenhub',
  tencent: 'tokenhub',
  volcengine: 'volcengine',
  ark: 'volcengine',
  volcano: 'volcengine',
  bytez: 'bytez',
  gonka: 'gonka',
  ai302: 'ai302',
  '302': 'ai302',
  '302ai': 'ai302',
  'ollama-cloud': 'ollama-cloud',
  ollamacloud: 'ollama-cloud',
  siliconflow: 'siliconflow',
  sf: 'siliconflow',
  deepinfra: 'deepinfra',
  di: 'deepinfra',
  fireworks: 'fireworks',
  scaleway: 'scaleway',
  scw: 'scaleway',
  vercel: 'vercel',
  huggingface: 'huggingface',
  hf: 'huggingface',
  qwen: 'qwen',
  dashscope: 'qwen',
  mimo: 'mimo',
  xiaomi: 'mimo',
  xiaomimimo: 'mimo',
  stepfun: 'stepfun',
  step: 'stepfun',
  hyperbolic: 'hyperbolic',
  upstage: 'upstage',
  solar: 'upstage',
  deepseek: 'deepseek',
  ds: 'deepseek',
  moonshot: 'moonshot',
  kimi: 'moonshot',
  minimax: 'minimax',
  llamacpp: 'llamacpp',
  'llama.cpp': 'llamacpp',
  'llama-cpp': 'llamacpp',
  localai: 'localai',
  vllm: 'vllm',
  sglang: 'sglang',
  aphrodite: 'aphrodite',
  koboldcpp: 'koboldcpp',
  kobold: 'koboldcpp',
  textgen: 'textgen',
  oobabooga: 'textgen',
  tgwui: 'textgen',
  gpt4all: 'gpt4all',
  jan: 'jan',
  xinference: 'xinference',
  lmdeploy: 'lmdeploy',
  litellm: 'litellm',
};

export function findProvider(providers, input) {
  if (!input) return null;
  const raw = String(input).trim().toLowerCase();
  const id = ALIASES[raw] || raw;
  return providers.find((p) => p.id === id || p.name.toLowerCase() === raw) || null;
}

export function resolveWorkspace(cwdFlag) {
  const cwd = path.resolve(expandHome(cwdFlag || process.cwd()));
  let st;
  try {
    st = fs.statSync(cwd);
  } catch {
    throw new CliError(`Workspace not found: ${cwd}`);
  }
  if (!st.isDirectory()) throw new CliError(`Workspace is not a directory: ${cwd}`);
  return cwd;
}

export function formatContext(n) {
  if (!n) return '—';
  return `${formatTokens(n)} ctx`;
}

export function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

/** Prompt for a visible line of input (TTY). */
export async function promptLine(question, { defaultValue = '', stdout = process.stdout, stdin = process.stdin } = {}) {
  const rl = readline.createInterface({ input: stdin, output: stdout, terminal: true });
  try {
    const answer = await new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      rl.question(question, (a) => done(a));
      rl.once('SIGINT', () => done(null));
      rl.once('close', () => done(''));
    });
    if (answer === null) throw new CliError('Cancelled.', 130);
    return answer.trim() || defaultValue;
  } finally {
    rl.close();
  }
}

/** Prompt for a secret without echoing it (TTY raw mode). */
export async function promptSecret(question, { stdout = process.stdout, stdin = process.stdin } = {}) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    const line = (await readStdin()).split(/\r?\n/)[0] || '';
    return line.trim();
  }
  return await new Promise((resolve, reject) => {
    let value = '';
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const cleanup = () => {
      stdin.removeListener('data', onData);
      try {
        stdin.setRawMode(false);
      } catch {
        /* ignore */
      }
      stdin.pause();
    };
    const finish = (err) => {
      cleanup();
      stdout.write('\n');
      if (err) reject(err);
      else resolve(value.trim());
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\x03') return finish(new CliError('Cancelled.', 130));
        if (ch === '\x7f' || ch === '\b') {
          if (value.length) {
            value = value.slice(0, -1);
            stdout.write('\b \b');
          }
          continue;
        }
        if (ch === '\x15') {
          // Ctrl+U clears the line.
          stdout.write('\b \b'.repeat(value.length));
          value = '';
          continue;
        }
        if (ch === '\x1b') continue; // ignore escape sequences / pasted arrows
        if (ch >= ' ') {
          value += ch;
          stdout.write('•');
        }
      }
    };
    stdin.on('data', onData);
  });
}

export async function confirm(question, { stdout = process.stdout, stdin = process.stdin } = {}) {
  if (!stdin.isTTY) return false;
  const answer = await promptLine(`${question} [y/N] `, { stdout, stdin });
  return /^y(es)?$/i.test(answer);
}

/** Run an async task with a one-line spinner on stderr (TTY only). */
export async function withSpinner(ui, label, fn) {
  const enabled = ui.stderr.isTTY && ui.errLevel > 0;
  if (!enabled) return await fn();
  const frames = ui.glyphs.spinner;
  let i = 0;
  const started = Date.now();
  ui.stderr.write(`\r\x1b[2K${ui.E.fg(ui.theme.accent, frames[0])} ${ui.E.fg(ui.theme.textDim, label)}`);
  const timer = setInterval(() => {
    i = (i + 1) % frames.length;
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    ui.stderr.write(`\r\x1b[2K${ui.E.fg(ui.theme.accent, frames[i])} ${ui.E.fg(ui.theme.textDim, label)} ${ui.E.fg(ui.theme.textFaint, secs + 's')}`);
  }, 90);
  timer.unref?.();
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    ui.stderr.write('\r\x1b[2K');
  }
}

export function describeCwd(cwd) {
  return displayPath(cwd);
}

export function parseLimit(v, fallback = 50) {
  if (v === undefined || v === true) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

/** Parse a --resume flag that may carry an id. */
export function resumeArg(flags) {
  const r = flags.resume;
  if (r === undefined || r === false) return { requested: false, id: null };
  if (r === true) return { requested: true, id: null };
  return { requested: true, id: String(r) };
}
