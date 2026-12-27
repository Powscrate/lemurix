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

/**
 * Native clipboard helper candidates, best first. More than one is tried
 * because the "obvious" one is often missing (Wayland without wl-clipboard,
 * X11 without xclip but with xsel, tmux on a headless box...). `which`
 * existence is verified by actually running the helper and checking its
 * exit code — a missing binary simply fails and the next candidate runs.
 */
export function clipboardCommands(env = process.env, platform = process.platform) {
  if (platform === 'darwin') return [{ cmd: 'pbcopy', args: [] }];
  if (platform === 'win32') return [{ cmd: 'clip', args: [] }];
  const out = [];
  if (env.WAYLAND_DISPLAY) out.push({ cmd: 'wl-copy', args: [] });
  if (env.DISPLAY) {
    out.push({ cmd: 'xclip', args: ['-selection', 'clipboard'] });
    out.push({ cmd: 'xsel', args: ['--clipboard', '--input'] });
  }
  if (env.TMUX) out.push({ cmd: 'tmux', args: ['load-buffer', '-'] });
  if (env.WSL_DISTRO_NAME) out.push({ cmd: 'clip.exe', args: [] });
  return out;
}

/** Best single native clipboard helper (first candidate), or null. */
export function clipboardCommand(env = process.env, platform = process.platform) {
  return clipboardCommands(env, platform)[0] || null;
}

/**
 * Copy text to the clipboard.
 * - Always emits OSC 52 (works over SSH and inside tmux/screen when supported).
 * - Native helpers are tried in order until one succeeds; `method` names the
 *   winner so callers can report honestly instead of claiming success.
 * Returns { chars, osc52, native, method }.
 */
export async function writeClipboard(text, { env = process.env, platform = process.platform, write, run } = {}) {
  const value = String(text ?? '').slice(0, MAX_CLIPBOARD_CHARS);
  const emit = write || ((s) => process.stdout.write(s));
  const exec = run || defaultRun;
  let osc52 = false;
  let method = null;

  try {
    emit(clipboardSequence(value, env));
    osc52 = true;
  } catch {
    /* terminal went away */
  }

  if (value) {
    for (const helper of clipboardCommands(env, platform)) {
      try {
        if (await exec(helper.cmd, helper.args, value)) { method = helper.cmd; break; }
      } catch {
        /* helper missing — try the next candidate */
      }
    }
  }
  return { chars: value.length, osc52, native: Boolean(method), method };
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
