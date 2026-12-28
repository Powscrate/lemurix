export const TUI_COMMANDS = [
  { name: 'help', args: '', desc: 'Commands, shortcuts and modes' },
  { name: 'model', args: '[spec]', desc: 'Pick a model, or set e.g. /model groq/openai/gpt-oss-120b' },
  { name: 'retry', args: '', desc: 'Retry the last prompt after an error or cancellation' },
  { name: 'undo', args: '', desc: 'Remove the last exchange and restore its prompt in the composer' },
  { name: 'rewind', args: '', desc: 'Restore tracked files to a checkpoint taken before a turn (git)' },
  { name: 'btw', args: '<question>', desc: 'Ask a side question without polluting the main conversation' },
  { name: 'login', args: '[provider]', desc: 'Connect a free AI provider' },
  { name: 'logout', args: '[provider] [key]', desc: 'Remove one stored key, or all keys for a provider' },
  { name: 'keys', args: '[provider] [add|list|use|rm]', desc: 'Add a provider key, list masked credentials, or choose the active key' },
  { name: 'mode', args: '[ask|auto|plan]', desc: 'Change permission mode (cycles with no argument)' },
  { name: 'new', args: '', desc: 'Start a fresh session' },
  { name: 'resume', args: '[id]', desc: 'Resume a saved session from this folder' },
  { name: 'sessions', args: '', desc: 'Open saved sessions for this folder' },
  { name: 'compact', args: '', desc: 'Summarize the conversation to free up context' },
  { name: 'init', args: '', desc: 'Create LEMURIX.md with project conventions' },
  { name: 'prime', args: '', desc: 'Load repo tree + instruction files into context' },
  { name: 'export', args: '[file]', desc: 'Save this conversation as Markdown' },
  { name: 'add-dir', args: '<path>', desc: 'Allow tools to access another folder this session' },
  { name: 'providers', args: '', desc: 'Show provider status and setup hints' },
  { name: 'health', args: '', desc: 'Provider health dashboard — cooldowns, degraded models, offline locals' },
  { name: 'limits', args: '', desc: 'Show live OpenRouter usage and free daily quota' },
  { name: 'status', args: '', desc: 'Show session, model, mode and usage' },
  { name: 'usage', args: '', desc: 'Token usage this session, broken down by model' },
  { name: 'audit', args: '', desc: 'Show this session approval and tool-activity trail' },
  { name: 'trust', args: '[approve|reject|reset]', desc: 'Approve, reject, or reset trust for repo instruction files' },
  { name: 'verbose', args: '', desc: 'Toggle expanded tool output' },
  { name: 'think', args: '', desc: 'Toggle expanded model reasoning' },
  { name: 'theme', args: '[name]', desc: 'Switch color theme: night | paper | ocean' },
  { name: 'copy', args: '', desc: 'Copy the last answer (or open copy viewer with Alt+C)' },
  { name: 'queue', args: '', desc: 'Manage queued messages — reorder, edit or remove them' },
  { name: 'diff', args: '', desc: 'Show working-tree changes (git diff + untracked files)' },
  { name: 'edit', args: '', desc: 'Edit the current prompt in your $EDITOR (Ctrl+X)' },
  { name: 'context', args: '', desc: 'Context window breakdown — system prompt, tools, messages, memory' },
  { name: 'tasks', args: '', desc: 'Background tasks — inspect output, kill, clear finished' },
  { name: 'remember', args: '<note>', desc: 'Save a note to project memory (LEMURIX.md) for future sessions' },
  { name: 'memory', args: '', desc: 'Show project instruction files and the active one' },
  { name: 'commit', args: '[message]', desc: 'Ask the agent to commit the current changes' },
  { name: 'pr', args: '[title]', desc: 'Push the branch and open a pull request (needs gh)' },
  { name: 'fork', args: '[title]', desc: 'Fork this session into a new one (original untouched)' },
  { name: 'mcp', args: '', desc: 'Show connected MCP servers and their tools' },
  { name: 'plan', args: '', desc: 'Toggle Plan mode (read-only exploration)' },
  { name: 'quit', args: '', desc: 'Exit Lemurix' },
];

export const COMMAND_ALIASES = { exit: 'quit', clear: 'new', models: 'model', 'add_dir': 'add-dir', folder: 'add-dir' };

export function findCommand(name) {
  const key = String(name || '').toLowerCase();
  const resolved = COMMAND_ALIASES[key] || key;
  return TUI_COMMANDS.find((c) => c.name === resolved) || null;
}

/** Parse a slash input into {name, args, rawArgs}. */
export function parseSlash(value) {
  const raw = String(value || '').trim();
  if (!raw.startsWith('/')) return null;
  const body = raw.slice(1);
  const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(body);
  if (!m) return null;
  return { name: m[1].toLowerCase(), rawArgs: (m[2] || '').trim() };
}

/** Matching commands for the autocomplete menu; null when the menu should be hidden. */
export function slashMenuMatches(value, extras = null) {
  const s = String(value || '');
  if (!s.startsWith('/') || /\s/.test(s)) return null;
  const q = s.slice(1).toLowerCase();
  const pool = extras?.length
    ? [...TUI_COMMANDS, ...extras.filter((e) => e?.name && !TUI_COMMANDS.some((c) => c.name === e.name))]
    : TUI_COMMANDS;
  const matches = pool.filter((c) => c.name.startsWith(q));
  if (!matches.length) return null;
  return matches;
}
