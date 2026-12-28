// Structured task list for the model (TodoWrite-style). The list lives on
// the session (`session.todos`) so it survives resume, and renders as a
// checklist in the transcript. `set` replaces the whole list (the common
// planning call); `update` patches one item by index; `clear` empties it.

import { ToolError } from './tool-error.js';

export const TODO_STATUSES = ['pending', 'in_progress', 'completed'];

function cleanItem(t) {
  if (!t || typeof t !== 'object') return null;
  const text = String(t.text ?? '').trim().slice(0, 200);
  if (!text) return null;
  return { text, status: TODO_STATUSES.includes(t.status) ? t.status : 'pending' };
}

/** Pure reducer for task-list actions; throws ToolError on bad input. */
export function applyTodoAction(list, args = {}) {
  const current = Array.isArray(list) ? list.map((t) => ({ ...t })) : [];
  const action = String(args.action ?? '').trim().toLowerCase();
  if (action === 'clear') return [];
  if (action === 'set') {
    if (!Array.isArray(args.items)) throw new ToolError('todo set requires "items" (array of {text, status}).');
    return args.items.map(cleanItem).filter(Boolean).slice(0, 50);
  }
  if (action === 'update') {
    const i = Number(args.index);
    if (!Number.isInteger(i) || i < 0 || i >= current.length) {
      throw new ToolError(`todo index ${args.index} is out of range (list has ${current.length} item${current.length === 1 ? '' : 's'}).`);
    }
    if (args.status !== undefined) {
      if (!TODO_STATUSES.includes(args.status)) {
        throw new ToolError(`Invalid todo status "${args.status}" — use pending, in_progress, or completed.`);
      }
      current[i].status = args.status;
    }
    if (typeof args.text === 'string' && args.text.trim()) current[i].text = args.text.trim().slice(0, 200);
    return current;
  }
  throw new ToolError('todo action must be "set", "update", or "clear".');
}

export function formatTodos(list) {
  if (!Array.isArray(list) || !list.length) return 'Task list is empty.';
  return list
    .map((t, i) => `${i}. ${t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[~]' : '[ ]'} ${t.text}`)
    .join('\n');
}

export async function todoTool(args, ctx = {}) {
  const session = ctx.session;
  if (!session || typeof session !== 'object') throw new ToolError('todo requires an active session.');
  const next = applyTodoAction(session.todos, args);
  session.todos = next;
  const done = next.filter((t) => t.status === 'completed').length;
  return {
    output: `${formatTodos(next)}\n\n${done}/${next.length} completed.`,
    meta: { kind: 'todo', todos: next },
  };
}
