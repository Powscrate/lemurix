import { readFile, writeFile, editFile, listDir, globFiles, grepFiles } from './files.js';
import { runCommand } from './shell.js';
import { ToolError } from './tool-error.js';

const pathProp = { type: 'string', description: 'File or directory path, absolute or relative to the workspace. ~ is expanded.' };

export const TOOLS = {
  read_file: {
    name: 'read_file',
    description:
      'Read a text file from disk. Returns numbered lines. Use offset (1-based line) and limit to page through large files. Read a file before editing it.',
    parameters: {
      type: 'object',
      properties: {
        path: pathProp,
        offset: { type: 'integer', description: 'First line to read (1-based). Default 1.' },
        limit: { type: 'integer', description: 'Maximum number of lines to read. Default 2000, max 5000.' },
      },
      required: ['path'],
    },
    execute: readFile,
  },
  write_file: {
    name: 'write_file',
    description:
      'Create a new file or completely overwrite an existing file. Parent directories are created automatically. Prefer edit_file for small changes to existing files.',
    parameters: {
      type: 'object',
      properties: {
        path: pathProp,
        content: { type: 'string', description: 'The complete new content of the file.' },
      },
      required: ['path', 'content'],
    },
    execute: writeFile,
  },
  edit_file: {
    name: 'edit_file',
    description:
      'Replace exact text in an existing file. old_string must match the file exactly (including whitespace and indentation) and be unique unless replace_all is true. Read the file first.',
    parameters: {
      type: 'object',
      properties: {
        path: pathProp,
        old_string: { type: 'string', description: 'Exact text to find.' },
        new_string: { type: 'string', description: 'Replacement text.' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring a unique match.' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
    execute: editFile,
  },
  list_dir: {
    name: 'list_dir',
    description: 'List a directory tree (names and sizes), skipping build/VCS/dependency folders and .gitignore entries.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory to list. Defaults to the workspace root.' },
        depth: { type: 'integer', description: 'How many levels deep to show (1-3). Default 1.' },
        limit: { type: 'integer', description: 'Maximum entries to show. Default 250.' },
      },
    },
    execute: listDir,
  },
  glob: {
    name: 'glob',
    description:
      'Find files by glob pattern, e.g. "**/*.ts", "src/**/*.{js,jsx}", "*.json". Respects .gitignore and skips node_modules/.git/build output. Returns workspace-relative paths.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern.' },
        path: { type: 'string', description: 'Directory to search. Defaults to workspace root.' },
        hidden: { type: 'boolean', description: 'Include hidden files/directories. Default false.' },
        max_results: { type: 'integer', description: 'Maximum results (default 200, max 1000).' },
      },
      required: ['pattern'],
    },
    execute: globFiles,
  },
  grep: {
    name: 'grep',
    description:
      'Search file contents with a regular expression (or literal string). Returns matching lines grouped by file with line numbers. Respects .gitignore, skips binaries, huge files and credential files.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regular expression (JavaScript syntax) or literal text when literal=true.' },
        path: { type: 'string', description: 'File or directory to search. Defaults to workspace root.' },
        glob: { type: 'string', description: 'Only search files matching this glob, e.g. "*.js" or "src/**/*.ts".' },
        ignore_case: { type: 'boolean', description: 'Case-insensitive search.' },
        literal: { type: 'boolean', description: 'Treat pattern as literal text, not a regex.' },
        context_lines: { type: 'integer', description: 'Lines of context around matches (0-3). Default 0.' },
        max_results: { type: 'integer', description: 'Maximum matching lines (default 80, max 400).' },
        hidden: { type: 'boolean', description: 'Search inside hidden directories like .github. Default false.' },
      },
      required: ['pattern'],
    },
    execute: grepFiles,
  },
  run_command: {
    name: 'run_command',
    description:
      'Run a shell command in the workspace (bash -c) and return its exit code and output. Use for builds, tests, git, package managers and inspection. stdin is closed (no interactive prompts). Set timeout_ms for long builds (default 120000, max 600000). Prefer read_file/glob/grep over cat/find/grep for reading files.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute.' },
        cwd: { type: 'string', description: 'Working directory, relative to workspace root. Defaults to workspace root.' },
        timeout_ms: { type: 'integer', description: 'Timeout in milliseconds. Default 120000.' },
      },
      required: ['command'],
    },
    execute: runCommand,
  },
};

export const TOOL_NAMES = Object.keys(TOOLS);

/** Tool definitions in OpenAI function-calling format. */
export function getToolSchemas() {
  return TOOL_NAMES.map((name) => {
    const t = TOOLS[name];
    return {
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    };
  });
}

/** Short human summary of tool args for cards/logs. */
export function summarizeToolCall(name, args = {}) {
  switch (name) {
    case 'read_file':
      return `${args.path || '.'}${args.offset ? `:${args.offset}` : ''}`;
    case 'write_file':
      return `${args.path || '?'} · ${typeof args.content === 'string' ? `${args.content.split('\n').length} lines` : ''}`;
    case 'edit_file':
      return `${args.path || '?'}${args.replace_all ? ' · all occurrences' : ''}`;
    case 'list_dir':
      return args.path || '.';
    case 'glob':
      return `${args.pattern || ''}${args.path ? ` in ${args.path}` : ''}`;
    case 'grep':
      return `/${args.pattern || ''}/${args.path ? ` in ${args.path}` : ''}`;
    case 'run_command':
      return `$ ${args.command || ''}`;
    default:
      return '';
  }
}

/**
 * Execute one tool call through the permission layer.
 * Returns { ok, content, meta, isError, denied? }.
 */
export async function executeTool(name, args, ctx) {
  const tool = TOOLS[name];
  if (!tool) return { ok: false, content: `Error: unknown tool "${name}".`, isError: true };
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, content: 'Error: tool arguments must be a JSON object.', isError: true };
  }
  if (ctx.permissions) {
    const decision = await ctx.permissions.authorize(name, args, { signal: ctx.signal });
    if (decision.decision === 'deny') {
      return { ok: false, content: `Error: ${decision.message}`, isError: true, denied: true };
    }
  }
  try {
    const res = await tool.execute(args, ctx);
    if (typeof res === 'string') return { ok: true, content: res, meta: {}, isError: false };
    const isError = Boolean(res.isError);
    const meta = res.meta || {};
    let content = res.output || '';
    // The model only receives tool content, not the result object's flags.
    // Make nonzero exits, timeouts and start failures explicit to the model.
    if (isError && !/^Error:/.test(content)) {
      const reason = meta.failedToStart
        ? 'command could not be started'
        : meta.timedOut
          ? 'command timed out'
          : meta.aborted
            ? 'command was cancelled'
            : meta.exitCode != null
              ? `command exited with code ${meta.exitCode}`
              : 'tool failed';
      content = `Error: ${reason}.\n${content}`;
    }
    return { ok: !isError, content, meta, isError };
  } catch (err) {
    if (err instanceof ToolError) return { ok: false, content: `Error: ${err.message}`, isError: true };
    if (err?.name === 'AbortError' || err?.code === 'aborted' || ctx.signal?.aborted) {
      return { ok: false, content: 'Error: Cancelled by user.', isError: true };
    }
    return { ok: false, content: `Error: ${err?.message || String(err)}`, isError: true };
  }
}
