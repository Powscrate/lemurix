import { spawn } from 'node:child_process';

// Clipboard payloads are capped to keep terminal OSC 52 sequences and pipe
// writes bounded even with very large tool outputs.
export const MAX_CLIPBOARD_CHARS = 512_000;

/**
 * Build the OSC 52 escape sequence that asks the terminal to store text in the
 * system clipboard. Wraps it in the passthrough DCS expected by tmux and GNU
 * screen so copying also works inside multiplexers.
 */
export function clipboardSequence(text, env = process.env) {
  const payload = Buffer.from(String(text ?? ''), 'utf8').toString('base64');
  const osc = `\x1b]52;c;${payload}\x1b\\`;
  if (env.TMUX) return `\x1bPtmux;\x1b${osc}\x1b\\`;
  if (env.STY && String(env.TERM || '').startsWith('screen')) return `\x1bP${osc}\x1b\\`;
  return osc;
}

/** Detect a native clipboard helper available on this machine. */
export function clipboardCommand(env = process.env, platform = process.platform) {
  if (platform === 'darwin') return { cmd: 'pbcopy', args: [] };
  if (env.WAYLAND_DISPLAY) return { cmd: 'wl-copy', args: [] };
  if (env.DISPLAY) return { cmd: 'xclip', args: ['-selection', 'clipboard'] };
  return null;
}

/**
 * Copy text to the clipboard.
 * - Always emits OSC 52 (works over SSH and inside tmux/screen when supported).
 * - Best-effort native helper as a fallback/companion for local terminals.
 * Returns { chars, osc52, native }.
 */
export async function writeClipboard(text, { env = process.env, platform = process.platform, write, run } = {}) {
  const value = String(text ?? '').slice(0, MAX_CLIPBOARD_CHARS);
  const emit = write || ((s) => process.stdout.write(s));
  const exec = run || defaultRun;
  let osc52 = false;
  let native = false;

  try {
    emit(clipboardSequence(value, env));
    osc52 = true;
  } catch {
    /* terminal went away */
  }

  const helper = clipboardCommand(env, platform);
  if (helper && value) {
    try {
      native = Boolean(await exec(helper.cmd, helper.args, value));
    } catch {
      /* helper missing or clipboard unavailable — OSC 52 still applies */
    }
  }
  return { chars: value.length, osc52, native };
}

function defaultRun(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], shell: false });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      resolve(false);
    }, 1200);
    timer.unref?.();
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
    try {
      child.stdin.end(input);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}
