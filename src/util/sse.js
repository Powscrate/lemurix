// Server-Sent Events parsing for OpenAI-compatible streaming endpoints.

/**
 * Incremental SSE parser. Feed it text chunks; it invokes onEvent({event, data, id})
 * for every complete event. `data` is the joined data lines (without the prefix).
 */
export class SSEParser {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.buffer = '';
    this.dataLines = [];
    this.event = '';
    this.id = undefined;
  }

  feed(chunk) {
    this.buffer += chunk;
    // Normalize CRLF/CR to LF without splitting a trailing CR pair incorrectly.
    let idx;
    while ((idx = this.indexOfNewline()) !== -1) {
      const line = this.buffer.slice(0, idx);
      const sepLen = this.buffer[idx] === '\r' && this.buffer[idx + 1] === '\n' ? 2 : 1;
      this.buffer = this.buffer.slice(idx + sepLen);
      this.processLine(line);
    }
  }

  indexOfNewline() {
    const a = this.buffer.indexOf('\n');
    const b = this.buffer.indexOf('\r');
    if (a === -1) return b;
    if (b === -1) return a;
    return Math.min(a, b);
  }

  processLine(line) {
    if (line === '') {
      this.dispatch();
      return;
    }
    if (line.startsWith(':')) return; // comment / keep-alive
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') this.dataLines.push(value);
    else if (field === 'event') this.event = value;
    else if (field === 'id') this.id = value;
  }

  dispatch() {
    if (this.dataLines.length) {
      const evt = { event: this.event || 'message', data: this.dataLines.join('\n'), id: this.id };
      this.dataLines = [];
      this.event = '';
      this.onEvent(evt);
    } else {
      this.event = '';
    }
  }

  end() {
    if (this.buffer.length) {
      this.processLine(this.buffer);
      this.buffer = '';
    }
    this.dispatch();
  }
}

/** Async iterator over SSE events from a fetch Response body. */
export async function* readSSE(body) {
  const decoder = new TextDecoder();
  const queue = [];
  const parser = new SSEParser((evt) => queue.push(evt));
  const reader = body.getReader();
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      parser.feed(decoder.decode(value, { stream: true }));
      while (queue.length) yield queue.shift();
    }
    parser.feed(decoder.decode());
    parser.end();
    while (queue.length) yield queue.shift();
  } finally {
    if (!finished) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
    }
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}
