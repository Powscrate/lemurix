// Raw-mode keyboard parser: turns stdin chunks into semantic key events.
// Handles arrow/function keys, Home/End, PgUp/PgDn, Shift+Tab, Alt+Enter,
// word movement, SGR mouse wheel and bracketed paste.

const CSI_KEYS = new Map(
  Object.entries({
    '\x1b[A': 'up',
    '\x1b[B': 'down',
    '\x1b[C': 'right',
    '\x1b[D': 'left',
    '\x1bOA': 'up',
    '\x1bOB': 'down',
    '\x1bOC': 'right',
    '\x1bOD': 'left',
    '\x1b[H': 'home',
    '\x1b[F': 'end',
    '\x1bOH': 'home',
    '\x1bOF': 'end',
    '\x1b[1~': 'home',
    '\x1b[4~': 'end',
    '\x1b[7~': 'home',
    '\x1b[8~': 'end',
    '\x1b[2~': 'insert',
    '\x1b[3~': 'delete',
    '\x1b[5~': 'pageup',
    '\x1b[6~': 'pagedown',
    '\x1b[Z': 'shift-tab',
    '\x1b[1;2A': 'shift-up',
    '\x1b[1;2B': 'shift-down',
    '\x1b[1;3D': 'word-left',
    '\x1b[1;3C': 'word-right',
    '\x1b[1;5D': 'word-left',
    '\x1b[1;5C': 'word-right',
    '\x1b[1;3A': 'up',
    '\x1b[1;3B': 'down',
    '\x1b\x7f': 'word-backspace',
    '\x1b\b': 'word-backspace',
    '\x1b\r': 'newline',
    '\x1b\n': 'newline',
    '\x1bOP': 'f1',
    '\x1b[11~': 'f1',
    '\x1bOQ': 'f2',
    '\x1b[12~': 'f2',
    '\x1br': 'alt-r',
    '\x1bm': 'alt-m',
    '\x1bs': 'alt-s',
    '\x1bl': 'alt-l',
    '\x1bc': 'alt-c',
    '\x1by': 'alt-y',
    '\x1b1': 'alt-1',
    '\x1b2': 'alt-2',
    '\x1b3': 'alt-3',
    '\x1bq': 'alt-q',
  }),
);

const CSI_SEQS = [...CSI_KEYS.keys()].sort((a, b) => b.length - a.length);

const CONTROL_KEYS = new Map([
  ['\r', 'enter'],
  ['\n', 'newline'],
  ['\x03', 'ctrl-c'],
  ['\x04', 'ctrl-d'],
  ['\x7f', 'backspace'],
  ['\b', 'backspace'],
  ['\t', 'tab'],
  ['\x01', 'ctrl-a'],
  ['\x02', 'ctrl-b'],
  ['\x05', 'end'],
  ['\x06', 'ctrl-f'],
  ['\x0b', 'ctrl-k'],
  ['\x15', 'ctrl-u'],
  ['\x17', 'ctrl-w'],
  ['\x0c', 'ctrl-l'],
  // Ctrl+P / Ctrl+N are dedicated history keys; plain Up/Down are used for
  // scrolling the transcript when the composer is empty.
  ['\x0e', 'history-next'],
  ['\x10', 'history-prev'],
  ['\x12', 'ctrl-r'],
  ['\x14', 'ctrl-t'],
  ['\x0f', 'ctrl-o'],
  ['\x07', 'ctrl-g'],
  ['\x18', 'ctrl-x'],
  ['\x16', 'ctrl-v'],
  ['\x1a', 'ctrl-z'],
]);

export class KeyStream {
  constructor({ onKey, escDelayMs = 35 } = {}) {
    // Last SGR left-button press, used to synthesize a click when the
    // matching release lands on the same cell.
    this._sgrPress = null;
    this.onKey = onKey;
    this.escDelayMs = escDelayMs;
    this.buf = '';
    this.pasting = false;
    this.pasteBuf = '';
    this.escTimer = null;
  }

  destroy() {
    if (this.escTimer) clearTimeout(this.escTimer);
    this.escTimer = null;
  }

  feed(chunk) {
    if (this.escTimer) {
      clearTimeout(this.escTimer);
      this.escTimer = null;
    }
    this.buf += chunk;
    this._drain();
  }

  _emit(key) {
    this.onKey?.(key);
  }

  _scheduleEscape() {
    if (this.escTimer) clearTimeout(this.escTimer);
    this.escTimer = setTimeout(() => {
      this.escTimer = null;
      if (this.buf === '\x1b') {
        this.buf = '';
        this._emit({ name: 'escape' });
      } else if (this.buf) {
        this._drain();
      }
    }, this.escDelayMs);
    this.escTimer.unref?.();
  }

  _drain() {
    if (this.pasting) {
      const end = this.buf.indexOf('\x1b[201~');
      if (end === -1) {
        // Keep the last 5 chars in case the end marker is split across chunks.
        if (this.buf.length > 6) {
          this.pasteBuf += this.buf.slice(0, -6);
          this.buf = this.buf.slice(-6);
        }
        return;
      }
      this.pasteBuf += this.buf.slice(0, end);
      this.buf = this.buf.slice(end + 6);
      this.pasting = false;
      const text = this.pasteBuf;
      this.pasteBuf = '';
      this._emit({ name: 'paste', text });
      if (!this.buf) return;
    }

    // Bracketed paste start.
    const startIdx = this.buf.indexOf('\x1b[200~');
    if (startIdx !== -1) {
      // Process anything before the paste marker first.
      const before = this.buf.slice(0, startIdx);
      if (before) {
        this.buf = before;
        this._drainNormal();
        if (!this.buf) this.buf = '';
      }
      if (this.buf.startsWith('\x1b[200~')) {
        this.buf = this.buf.slice(6);
        this.pasting = true;
        this.pasteBuf = '';
        this._drain();
        return;
      }
    }
    this._drainNormal();
  }

  _drainNormal() {
    let guard = 0;
    while (this.buf.length && guard++ < 20_000) {
      if (this.buf.startsWith('\x1b')) {
        if (this.buf === '\x1b') {
          this._scheduleEscape();
          return;
        }
        // Known key sequences (longest first).
        let matched = false;
        for (const seq of CSI_SEQS) {
          if (this.buf.startsWith(seq)) {
            this.buf = this.buf.slice(seq.length);
            this._emit({ name: CSI_KEYS.get(seq) });
            matched = true;
            break;
          }
        }
        if (matched) continue;
        // Incomplete known sequence: wait for more bytes.
        if (CSI_SEQS.some((seq) => seq.startsWith(this.buf))) {
          this._scheduleEscape();
          return;
        }
        // SGR mouse report: ESC [ < b ; x ; y M/m — wheel + left-button
        // press/drag/release for transcript text selection (coords 0-based).
        const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(this.buf);
        if (mouse) {
          this.buf = this.buf.slice(mouse[0].length);
          const button = Number(mouse[1]);
          const mx = Math.max(0, Number(mouse[2]) - 1);
          const my = Math.max(0, Number(mouse[3]) - 1);
          // Button byte: low 2 bits = button (0 left, 1 middle, 2 right),
          // 32 = motion, 64 = wheel; 4/8/16 are shift/meta/ctrl modifiers.
          // Wheel reports must be decoded by the wheel bit alone: a
          // modified wheel tick (e.g. shift+wheel = 68) or a wheel
          // release must never masquerade as a left press/release.
          if (button & 64) {
            if (mouse[4] === 'M') this._emit({ name: (button & 3) === 1 ? 'wheel-down' : 'wheel-up' });
          } else if ((button & 3) === 0) {
            if (mouse[4] === 'm') {
              this._emit({ name: 'mouse-up', x: mx, y: my });
              // Press+release on the same cell = a true click (SGR terminals
              // never send one natively), so click-to-toggle works here too.
              if (this._sgrPress && this._sgrPress.x === mx && this._sgrPress.y === my) {
                this._emit({ name: 'mouse-click', x: mx, y: my });
              }
              this._sgrPress = null;
            } else if (button & 32) {
              this._emit({ name: 'mouse-drag', x: mx, y: my });
              if (this._sgrPress && (this._sgrPress.x !== mx || this._sgrPress.y !== my)) this._sgrPress = null;
            } else {
              this._emit({ name: 'mouse-down', x: mx, y: my });
              this._sgrPress = { x: mx, y: my };
            }
          }
          continue;
        }
        // Legacy X10 mouse report: ESC [ M + 3 bytes (some terminals still send
        // this instead of SGR). Only the wheel buttons 64/65 matter to us.
        if (this.buf.startsWith('\x1b[M')) {
          if (this.buf.length < 6) return; // wait for the three payload bytes
          const button = this.buf.charCodeAt(3) - 32;
          this.buf = this.buf.slice(6);
          if (button === 64) this._emit({ name: 'wheel-up' });
          else if (button === 65) this._emit({ name: 'wheel-down' });
          else if (button === 0) this._emit({ name: 'mouse-click' }); // Left click (X10 code 0)
          continue;
        }
        // Other CSI / SS3 sequence: consume through its final byte.
        if (this.buf.startsWith('\x1b[') || this.buf.startsWith('\x1bO')) {
          let end = -1;
          for (let i = 2; i < this.buf.length; i++) {
            const c = this.buf.charCodeAt(i);
            if (c >= 0x40 && c <= 0x7e) {
              end = i;
              break;
            }
          }
          if (end === -1) return; // incomplete
          // Unknown sequence: ignore it.
          this.buf = this.buf.slice(end + 1);
          continue;
        }
        // Unknown two-byte escape (e.g. Alt+key): drop the ESC and process the rest.
        this.buf = this.buf.slice(1);
        continue;
      }

      const code = this.buf.codePointAt(0);
      const ch = String.fromCodePoint(code);
      const ctrl = CONTROL_KEYS.get(ch);
      if (ctrl) {
        this.buf = this.buf.slice(ch.length);
        this._emit({ name: ctrl });
        continue;
      }
      if (code < 0x20 || code === 0x7f) {
        this.buf = this.buf.slice(ch.length);
        continue;
      }
      // Gather a run of printable characters.
      let end = 0;
      let text = '';
      while (end < this.buf.length) {
        const c = this.buf.codePointAt(end);
        if (c === 0x1b || c < 0x20 || c === 0x7f) break;
        const s = String.fromCodePoint(c);
        text += s;
        end += s.length;
      }
      if (!end) {
        this.buf = this.buf.slice(ch.length);
        continue;
      }
      this.buf = this.buf.slice(end);
      this._emit({ name: 'text', text });
    }
  }
}
