import { estimateMessageTokens, estimateTokens } from '../util/misc.js';

/** Convert stored session messages to the wire format for a provider. */
export function toApiMessages(rawMessages, provider) {
  const out = [];
  for (const m of rawMessages) {
    if (!m) continue;
    if (m.role === 'user') {
      const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
      if (Array.isArray(m.images) && m.images.length) {
        // Multimodal user turn: text first, then image parts (OpenAI shape;
        // the native Ollama transport translates parts back to base64).
        const parts = [];
        if (text) parts.push({ type: 'text', text });
        for (const img of m.images) {
          if (img?.data) parts.push({ type: 'image_url', image_url: { url: `data:${img.mediaType || 'image/png'};base64,${img.data}` } });
        }
        out.push({ role: 'user', content: parts.length ? parts : text });
      } else {
        out.push({ role: 'user', content: text });
      }
    } else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: typeof m.content === 'string' ? m.content : '' };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        msg.tool_calls = m.tool_calls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.function?.name || '', arguments: tc.function?.arguments || '{}' },
        }));
      }
      // OpenRouter reasoning models need their reasoning_details echoed back
      // when the conversation continues after a tool call.
      if (provider?.id === 'openrouter' && Array.isArray(m.reasoning_details) && m.reasoning_details.length) {
        msg.reasoning_details = m.reasoning_details;
      }
      out.push(msg);
    } else if (m.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: m.tool_call_id,
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
      });
    } else if (m.role === 'system') {
      out.push({ role: 'system', content: m.content });
    }
  }
  return out;
}

export function messagesTokens(messages) {
  let n = 0;
  for (const m of messages) n += estimateMessageTokens(m);
  return n;
}

function cloneMessages(messages) {
  return messages.map((m) => ({ ...m }));
}

/**
 * Fit raw session messages into a token budget. Strategy:
 *  1. Truncate older tool outputs (keeping the most recent ones intact).
 *  2. Drop the oldest message groups (user turn or assistant+tool chain),
 *     never orphaning tool results.
 * Returns { messages, trimmed, dropped, truncatedTools, tokensBefore, tokensAfter }.
 */
export function trimMessages(rawMessages, { budgetTokens, keepRecentTools = 6 } = {}) {
  const tokensBefore = messagesTokens(rawMessages);
  const messages = cloneMessages(rawMessages);
  if (!budgetTokens || tokensBefore <= budgetTokens) {
    return { messages, trimmed: false, dropped: 0, truncatedTools: 0, tokensBefore, tokensAfter: tokensBefore };
  }

  // 1) Trim old tool outputs.
  let truncatedTools = 0;
  const toolIdxs = [];
  for (let i = 0; i < messages.length; i++) if (messages[i].role === 'tool') toolIdxs.push(i);
  const recentCut = Math.max(0, toolIdxs.length - keepRecentTools);
  for (let k = 0; k < recentCut; k++) {
    if (messagesTokens(messages) <= budgetTokens) break;
    const m = messages[toolIdxs[k]];
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    if (text.length > 700) {
      const head = text.slice(0, 450);
      const tail = text.slice(-150);
      const omitted = text.length - head.length - tail.length;
      m.content = `${head}\n… [${omitted} characters of earlier tool output trimmed for context] …\n${tail}`;
      m.meta = { ...(m.meta || {}), trimmedForContext: true };
      truncatedTools++;
    }
  }

  // 2) Drop oldest groups while still valid.
  let dropped = 0;
  while (messages.length > 1 && messagesTokens(messages) > budgetTokens) {
    const first = messages[0];
    let groupSize = 1;
    if (first.role === 'assistant' && Array.isArray(first.tool_calls) && first.tool_calls.length) {
      groupSize = 1;
      while (groupSize < messages.length && messages[groupSize].role === 'tool') groupSize++;
    } else if (first.role === 'tool') {
      groupSize = 0;
      while (groupSize < messages.length && messages[groupSize].role === 'tool') groupSize++;
    }
    // Never drop the entire remaining conversation; keep at least one full group.
    if (groupSize === 0 || groupSize >= messages.length) break;
    messages.splice(0, groupSize);
    dropped += groupSize;
    // If trimming left an orphaned tool at the front, drop those too.
    while (messages.length > 1 && messages[0].role === 'tool') {
      messages.shift();
      dropped++;
    }
  }

  // If the first message is an assistant message that has tool_calls, that is
  // still valid (it is followed by all of its tool results).
  let trimmed = dropped > 0 || truncatedTools > 0;
  // Even trimming long recent tool outputs is better than failing, if needed.
  if (messagesTokens(messages) > budgetTokens) {
    const lastToolKeeps = 2;
    const idxs = [];
    for (let i = 0; i < messages.length; i++) if (messages[i].role === 'tool') idxs.push(i);
    for (let k = 0; k < Math.max(0, idxs.length - lastToolKeeps); k++) {
      if (messagesTokens(messages) <= budgetTokens) break;
      const m = messages[idxs[k]];
      const text = typeof m.content === 'string' ? m.content : '';
      if (text.length > 1800) {
        m.content = `${text.slice(0, 1200)}\n… [${text.length - 1400} characters trimmed for context] …\n${text.slice(-150)}`;
        m.meta = { ...(m.meta || {}), trimmedForContext: true };
        truncatedTools++;
        trimmed = true;
      }
    }
  }

  const tokensAfter = messagesTokens(messages);
  return { messages, trimmed, dropped, truncatedTools, tokensBefore, tokensAfter };
}

export function totalPromptTokens(messages, systemPrompt, toolSchemas) {
  return estimateTokens(systemPrompt) + estimateTokens(toolSchemas || []) + messagesTokens(messages);
}
