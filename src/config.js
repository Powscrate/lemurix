import fs from 'node:fs';
import path from 'node:path';
import { configDir, configFile, ensureDir } from './paths.js';
import { deepMerge, getByPath, setByPath } from './util/misc.js';

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

export const DEFAULT_CONFIG = {
  model: 'auto',
  mode: 'ask',
  fallback: true,
  maxSteps: 40,
  temperature: 0.2,
  // Providers tried, in order, when model is "auto" or when a provider fails.
  autoOrder: [
    'openrouter',
    'kilo',
    'vaaya',
    'requesty',
    'zai',
    'opencode-zen',
    'gemini',
    'groq',
    'cerebras',
    'sambanova',
    'ovh',
    'novita',
    'modelscope',
    'chatanywhere',
    'aihubmix',
    'puter',
    'llm7',
    'tokenhub',
    'volcengine',
    'bytez',
    'gonka',
    'ai302',
    'ollama-cloud',
    'mistral',
    'cohere',
    'nvidia',
    'siliconflow',
    'deepinfra',
    'fireworks',
    'scaleway',
    'vercel',
    'huggingface',
    'qwen',
    'mimo',
    'stepfun',
    'hyperbolic',
    'upstage',
    'deepseek',
    'moonshot',
    'minimax',
    'cloudflare',
    'lmstudio',
    'ollama',
    'llamacpp',
    'localai',
    'vllm',
    'sglang',
    'aphrodite',
    'koboldcpp',
    'textgen',
    'gpt4all',
    'jan',
    'xinference',
    'lmdeploy',
    'litellm',
    'pollinations',
  ],
  providers: {},
  // Model specs pinned by the user, e.g. ["openrouter/z-ai/glm-5.3:free"].
  favorites: [],
  ui: {
    ascii: false,
    showReasoning: false,
    animations: true,
    mouse: true,
  },
  permissions: {
    allowOutsideWorkspace: false,
  },
};

export function loadConfig() {
  const file = configFile();
  let raw = {};
  if (fs.existsSync(file)) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      throw new ConfigError(`Could not read ${file}: ${err.message}`);
    }
    try {
      raw = text.trim() ? JSON.parse(text) : {};
    } catch (err) {
      throw new ConfigError(`Invalid JSON in ${file}: ${err.message}`);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ConfigError(`${file} must contain a JSON object.`);
    }
  }
  const merged = deepMerge(DEFAULT_CONFIG, raw);
  // Migrate existing autoOrder without changing the user's order or keys: insert
  // newly added free providers right after OpenRouter so they are tried before
  // providers whose free quota is already exhausted.
  if (Array.isArray(raw.autoOrder)) {
    const order = merged.autoOrder.filter((id) => typeof id === 'string');
    let anchor = order.indexOf('openrouter');
    for (const id of ['kilo', 'vaaya', 'requesty', 'aihubmix', 'puter', 'llm7', 'zai', 'opencode-zen', 'ovh', 'novita', 'modelscope', 'tokenhub', 'volcengine', 'bytez', 'gonka', 'ai302', 'ollama-cloud']) {
      if (order.includes(id)) continue;
      anchor = anchor >= 0 ? anchor + 1 : order.length;
      order.splice(anchor, 0, id);
    }
    merged.autoOrder = order;
  }
  // Keep custom provider definitions intact, but ensure defaults for UI/permissions.
  merged.ui = { ...DEFAULT_CONFIG.ui, ...(raw.ui || {}) };
  merged.permissions = { ...DEFAULT_CONFIG.permissions, ...(raw.permissions || {}) };
  merged.providers = raw.providers && typeof raw.providers === 'object' ? raw.providers : {};
  return merged;
}

export function saveConfig(config) {
  ensureDir(configDir(), 0o700);
  const file = configFile();
  const tmp = path.join(configDir(), `.config.${process.pid}.tmp`);
  const body = JSON.stringify(config, null, 2) + '\n';
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
  return file;
}

export function coerceConfigValue(key, rawValue) {
  const value = String(rawValue);
  if (key === 'mode') {
    if (!['ask', 'auto', 'plan'].includes(value)) throw new ConfigError('mode must be one of: ask, auto, plan');
    return value;
  }
  if (key === 'model') {
    if (!value.trim()) throw new ConfigError('model cannot be empty');
    return value.trim();
  }
  if (key === 'fallback') {
    if (['true', '1', 'yes', 'on'].includes(value)) return true;
    if (['false', '0', 'no', 'off'].includes(value)) return false;
    throw new ConfigError('fallback must be true or false');
  }
  if (key === 'maxSteps') {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 500) throw new ConfigError('maxSteps must be an integer between 1 and 500');
    return n;
  }
  if (key === 'temperature') {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 2) throw new ConfigError('temperature must be a number between 0 and 2');
    return n;
  }
  if (key === 'autoOrder' || key === 'favorites') {
    if (value.startsWith('[')) {
      let arr;
      try {
        arr = JSON.parse(value);
      } catch {
        throw new ConfigError(`${key} must be a comma-separated list or a JSON array`);
      }
      if (!Array.isArray(arr)) throw new ConfigError(`${key} must be a list`);
      return [...new Set(arr.map((s) => String(s).trim()).filter(Boolean))];
    }
    return [...new Set(value.split(',').map((s) => s.trim()).filter(Boolean))];
  }
  if (key.startsWith('ui.')) {
    if (['true', '1', 'yes', 'on'].includes(value)) return true;
    if (['false', '0', 'no', 'off'].includes(value)) return false;
    throw new ConfigError(`${key} must be true or false`);
  }
  if (key.startsWith('permissions.') && key !== 'permissions.allowOutsideWorkspace') {
    throw new ConfigError(`Unknown permission setting: ${key}`);
  }
  if (key === 'permissions.allowOutsideWorkspace') {
    if (['true', '1', 'yes', 'on'].includes(value)) return true;
    if (['false', '0', 'no', 'off'].includes(value)) return false;
    throw new ConfigError(`${key} must be true or false`);
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith('{') || value.startsWith('[')) {
    try {
      return JSON.parse(value);
    } catch {
      /* fall through to string */
    }
  }
  return value;
}

export function setConfigValue(key, rawValue, config = loadConfig()) {
  const allowedRoots = ['model', 'mode', 'fallback', 'maxSteps', 'temperature', 'autoOrder', 'favorites', 'ui', 'permissions', 'providers'];
  const root = String(key).split('.')[0];
  if (!allowedRoots.includes(root)) {
    throw new ConfigError(`Unknown config key: ${key}. Try: model, mode, fallback, maxSteps, temperature, autoOrder, ui.*, permissions.allowOutsideWorkspace, providers.*`);
  }
  const value = coerceConfigValue(key, rawValue);
  setByPath(config, key, value);
  saveConfig(config);
  return value;
}

export function getConfigValue(key, config = loadConfig()) {
  return getByPath(config, key);
}

export function effectiveMode(config, overrides = {}) {
  if (overrides.mode) return overrides.mode;
  if (overrides.plan) return 'plan';
  if (overrides.auto) return 'auto';
  if (overrides.ask) return 'ask';
  return config.mode || 'ask';
}
