import { loadConfig, effectiveMode } from '../config.js';
import { SessionStore, newSession } from '../session.js';
import { runAgent } from '../agent/loop.js';
import { PermissionManager, MODES } from '../permissions.js';
import { THEME, MODE_COLORS } from '../ui/theme.js';
import { renderMarkdown } from '../ui/markdown.js';
import { displayPath, shortPath } from '../paths.js';
import { sanitizeTerminal, truncateAnsi, stringWidth, wrapAnsi } from '../util/ansi.js';
import { firstLine, formatDuration, formatTokens, truncate } from '../util/misc.js';
import { expandFileMentions } from '../util/mentions.js';
import { CliError, promptLine, readStdin, resolveWorkspace, resumeArg } from './util.js';

class StatusSpinner {
  constructor(ui, enabled) {
    this.ui = ui;
    this.enabled = Boolean(enabled);
    this.active = false;
    this.timer = null;
    this.i = 0;
    this.label = '';
  }
  start(label) {
    this.label = label;
    if (!this.enabled) return;
    if (!this.active) {
      this.active = true;
      this.i = 0;
      this.draw();
      this.timer = setInterval(() => this.draw(), 90);
      this.timer.unref?.();
    } else this.draw();
  }
  setLabel(label) {
    if (label === this.label) return;
    this.label = label;
    if (this.active) this.draw();
  }
  draw() {
    const { E, glyphs, theme } = this.ui;
    const frames = glyphs.spinner;
    const frame = frames[this.i++ % frames.length];
    this.ui.stderr.write(`\r\x1b[2K${E.fg(theme.accent, frame)} ${E.fg(theme.textDim, this.label)}`);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.active) {
      this.ui.stderr.write('\r\x1b[2K');
      this.active = false;
    }
    this.label = '';
  }
}

function stylePreviewLine(E, theme, line) {
  const text = sanitizeTerminal(line.text);
  switch (line.type) {
    case 'add':
      return E.fg(theme.green, text);
    case 'del':
      return E.fg(theme.red, text);
    case 'ctx':
      return E.fg(theme.textDim, text);
    case 'info':
      return E.fg(theme.blue, text);
    case 'cmd':
      return E.fg(theme.accent, text, { bold: true });
    default:
      return E.fg(theme.text, text);
  }
}

/** Ask the user to approve a tool call in one-shot / print mode (prompt on stderr). */
export async function promptApprovalCli(req, ui) {
  if (!process.stdin.isTTY) return 'deny';
  const { E, theme, glyphs } = ui;
  const width = Math.max(50, Math.min(process.stderr.columns || 100, 120));
  const pv = req.preview || { title: req.tool, target: '', lines: [] };
  const write = (s) => ui.stderr.write(s);
  write('\n');
  write(`  ${E.fg(theme.accent, glyphs.brand)} ${E.fg(theme.text, sanitizeTerminal(pv.title), { bold: true })} ${E.fg(theme.textDim, sanitizeTerminal(pv.target || ''))}${pv.meta ? E.fg(theme.textFaint, '  ' + sanitizeTerminal(pv.meta)) : ''}\n`);
  for (const line of pv.lines || []) {
    const styled = stylePreviewLine(E, theme, line);
    const rows = wrapAnsi(styled, width - 6);
    for (const row of rows) write('    ' + (stringWidth(row) > width - 4 ? truncateAnsi(row, width - 4) : row) + '\n');
  }
  if (pv.truncated) write('    ' + E.fg(theme.textFaint, '… preview truncated') + '\n');
  if (req.warning) write('  ' + E.fg(theme.red, '! ' + sanitizeTerminal(req.warning), { bold: true }) + '\n');
  if (req.reason) {
    for (const row of wrapAnsi(E.fg(theme.textDim, sanitizeTerminal(req.reason)), width - 4)) write('  ' + row + '\n');
  }
  const question =
    E.fg(theme.accent, glyphs.pointer) +
    ' ' +
    E.fg(theme.text, 'Allow?') +
    ' ' +
    E.fg(theme.textDim, '[y] once  [a] always this session  [N] deny: ');
  let answer;
  try {
    answer = await promptLine(question, { stdout: process.stderr });
  } catch {
    return 'deny';
  }
  const a = String(answer || '').trim().toLowerCase();
  if (a === 'y' || a === 'yes' || a === 'once') return 'once';
  if (a === 'a' || a === 'always' || a === 's' || a === 'session') return 'session';
  return 'deny';
}

export function toolResultSummary(ev, cwd) {
  const meta = ev.meta || {};
  if (!ev.ok) return firstLine(String(ev.content || 'failed').replace(/^Error:\s*/, ''), 110);
  switch (meta.kind) {
    case 'write':
      return `${meta.created ? 'created' : 'updated'} ${meta.rel || shortPath(meta.path || '', cwd)}${meta.unchanged ? ' (unchanged)' : ` (+${meta.additions || 0} −${meta.deletions || 0})`}`;
    case 'edit':
      return `${meta.rel || shortPath(meta.path || '', cwd)} (+${meta.additions || 0} −${meta.deletions || 0}${meta.replacements > 1 ? `, ${meta.replacements} replacements` : ''})`;
    case 'read':
      return `${meta.lines || 0} line${meta.lines === 1 ? '' : 's'}${meta.truncated ? ` of ${meta.totalLines || '?'} (more available)` : ''}`;
    case 'list':
      return `${meta.entries || 0} entr${meta.entries === 1 ? 'y' : 'ies'}`;
    case 'glob':
      return `${meta.count || 0} file${meta.count === 1 ? '' : 's'}`;
    case 'grep':
      return `${meta.matches || 0} match${meta.matches === 1 ? '' : 'es'} in ${meta.files || 0} file${meta.files === 1 ? '' : 's'}`;
    case 'command': {
      if (meta.timedOut) return `timed out after ${formatDuration(meta.durationMs || 0)}`;
      if (meta.aborted) return 'cancelled';
      return `exit ${meta.exitCode ?? '?'} in ${formatDuration(meta.durationMs || 0)}`;
    }
    default:
      return formatDuration(ev.durationMs || 0);
  }
}

/**
 * One-shot / print mode: `lemurix "prompt"`, `lemurix run "prompt"`, piped stdin, or --json.
 */
export async function cmdRun(parsed, ui) {
  const { P, E, theme, glyphs } = ui;
  const flags = parsed.flags;
  const config = loadConfig();
  if (flags.mode !== undefined && flags.mode !== true && !MODES.includes(String(flags.mode))) {
    throw new CliError(`Invalid --mode "${flags.mode}". Use: ask, auto, plan.`, 2);
  }
  const mode = effectiveMode(config, { mode: flags.mode && flags.mode !== true ? String(flags.mode) : undefined, auto: flags.auto, ask: flags.ask, plan: flags.plan });
  if (!MODES.includes(mode)) throw new CliError(`Invalid mode "${mode}" in config. Use: ask, auto, plan.`, 2);
  const cwd = resolveWorkspace(flags.cwd);

  let prompt = parsed.positionals.join(' ').trim();
  if (!prompt) {
    if (!process.stdin.isTTY) prompt = (await readStdin()).trim();
    if (!prompt) throw new CliError('No prompt provided. Usage: lemurix "your prompt" (or start the TUI with `lemurix`).', 2);
  }

  const resume = resumeArg(flags);
  const resumeId = (typeof flags.session === 'string' && flags.session) || resume.id;
  const store = new SessionStore();
  let session;
  if (resumeId) {
    session = store.load(resumeId);
  } else if (resume.requested || flags.continue) {
    const latest = store.latest({ cwd });
    if (!latest) throw new CliError(`No previous session found for ${displayPath(cwd)}.`);
    session = store.load(latest.id);
  } else {
    session = newSession({ cwd, model: flags.model || config.model || 'auto' });
  }
  session.cwd = cwd;

  const modelSpec = (typeof flags.model === 'string' && flags.model) || config.model || 'auto';
  const maxSteps = flags.maxSteps !== undefined ? Number(flags.maxSteps) : undefined;
  if (maxSteps !== undefined && (!Number.isFinite(maxSteps) || maxSteps < 1)) throw new CliError('--max-steps must be a positive integer.', 2);
  const temperature = flags.temperature !== undefined ? Number(flags.temperature) : undefined;
  if (temperature !== undefined && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) throw new CliError('--temperature must be a number between 0 and 2.', 2);
  // One-run CLI overrides do not mutate the saved config.
  if (flags.noFallback) config.fallback = false;

  const ac = new AbortController();
  let sigints = 0;
  const onSigint = () => {
    sigints++;
    if (sigints === 1) ac.abort();
    else process.exit(130);
  };
  process.on('SIGINT', onSigint);

  const extraRoots = [...(config.additionalDirs || [])];
  const permissions = new PermissionManager({
    cwd,
    mode,
    extraRoots,
    allowOutsideWorkspace: Boolean(config.permissions?.allowOutsideWorkspace || flags.allowOutside),
    approve: process.stdin.isTTY
      ? async (req) => {
          // The approval prompt owns stderr while it is open; pause the spinner
          // so it never redraws over the prompt, then resume while the tool runs.
          spinner.stop();
          const answer = await promptApprovalCli(req, ui);
          if (answer === 'once' || answer === 'session') spinner.start(`Running ${req.tool}…`);
          return answer;
        }
      : null,
  });

  const jsonMode = Boolean(flags.json);
  const ttyOut = Boolean(process.stdout.isTTY) && ui.outLevel > 0;
  const activity = !jsonMode && (Boolean(process.stderr.isTTY) || Boolean(flags.verbose)) && !flags.quiet;
  const spinner = new StatusSpinner(ui, !jsonMode && Boolean(process.stderr.isTTY) && Boolean(process.stdout.isTTY) && ui.errLevel > 0 && !flags.quiet);
  const outWidth = Math.max(40, Math.min(process.stdout.columns || 100, 120) - 2);
  const errWidth = Math.max(50, Math.min(process.stderr.columns || 100, 120));

  const startedAt = Date.now();
  let rawWrote = false;
  let rawEndedWithNewline = true;
  let lastSpec = modelSpec;

  const errLine = (s = '') => {
    spinner.stop();
    process.stderr.write(s + '\n');
  };

  if (!jsonMode && activity) {
    const modeColor = MODE_COLORS[mode]?.bg || theme.accent;
    errLine(
      `  ${E.fg(theme.accent, glyphs.brand)} ${E.fg(theme.text, 'Lemurix', { bold: true })} ${E.fg(theme.textFaint, '·')} ${E.fg(theme.textDim, 'model ' + modelSpec)} ${E.fg(theme.textFaint, '·')} ${E.fg(modeColor, mode.toUpperCase() + ' mode', { bold: true })} ${E.fg(theme.textFaint, '·')} ${E.fg(theme.textFaint, displayPath(cwd))}`,
    );
    errLine('');
  }

  const emit = (ev) => {
    if (jsonMode) {
      process.stdout.write(JSON.stringify(ev) + '\n');
      return;
    }
    switch (ev.type) {
      case 'notice': {
        if (ev.level === 'warn') {
          for (const row of wrapAnsi(E.fg(theme.yellow, '! ' + sanitizeTerminal(ev.message)), errWidth)) errLine(row);
        } else if (activity) {
          for (const row of wrapAnsi(E.fg(theme.textFaint, '  ' + sanitizeTerminal(ev.message)), errWidth)) errLine(row);
        }
        break;
      }
      case 'request_start': {
        lastSpec = ev.spec;
        spinner.start(`Thinking with ${ev.spec}…`);
        break;
      }
      case 'reasoning_delta': {
        spinner.setLabel(`Thinking with ${lastSpec}…`);
        break;
      }
      case 'text_delta': {
        if (ttyOut) {
          spinner.setLabel('Writing…');
        } else {
          process.stdout.write(ev.delta);
          rawWrote = true;
          rawEndedWithNewline = ev.delta.endsWith('\n');
        }
        break;
      }
      case 'request_reset': {
        spinner.stop();
        break;
      }
      case 'assistant_done': {
        spinner.stop();
        const msg = ev.message;
        if (!msg?.content) break;
        if (ttyOut) {
          const lines = renderMarkdown(msg.content, { width: outWidth, P, theme, glyphs });
          if (lines.length) {
            process.stdout.write(lines.join('\n') + '\n\n');
            rawWrote = true;
            rawEndedWithNewline = true;
          }
        } else if (msg.tool_calls?.length && rawWrote && !rawEndedWithNewline) {
          process.stdout.write('\n');
          rawEndedWithNewline = true;
        }
        break;
      }
      case 'tool_start': {
        spinner.stop();
        if (activity) {
          const summary = sanitizeTerminal(ev.summary || '');
          errLine(`  ${E.fg(theme.tool, glyphs.tool)} ${E.fg(theme.text, ev.name, { bold: true })} ${E.fg(theme.textDim, truncate(summary, Math.max(20, errWidth - 16 - ev.name.length)))}`);
        }
        spinner.start(`Running ${ev.name}…`);
        break;
      }
      case 'tool_output': {
        // Output is captured in the tool result; the spinner keeps the line quiet.
        break;
      }
      case 'tool_end': {
        spinner.stop();
        const summary = toolResultSummary(ev, cwd);
        if (activity) {
          const icon = ev.ok ? E.fg(theme.green, glyphs.check) : E.fg(theme.red, glyphs.cross);
          const dur = ev.meta?.kind === 'command' ? '' : E.fg(theme.textFaint, '  ' + formatDuration(ev.durationMs || 0));
          errLine(`    ${icon} ${E.fg(ev.ok ? theme.textDim : theme.red, truncate(summary, errWidth - 10))}${dur}`);
        } else if (!ev.ok) {
          errLine(E.fg(theme.red, `  ${glyphs.cross} ${ev.name}: ${truncate(summary, errWidth - 14)}`));
        }
        break;
      }
      case 'error': {
        spinner.stop();
        const rows = wrapAnsi(E.fg(theme.red, `${glyphs.cross} `) + E.fg(theme.text, sanitizeTerminal(ev.message)), errWidth - 2);
        for (const row of rows) errLine('  ' + row);
        break;
      }
      case 'done': {
        spinner.stop();
        if (!ttyOut && rawWrote && !rawEndedWithNewline) {
          process.stdout.write('\n');
          rawEndedWithNewline = true;
        }
        if (activity && ev.reason !== 'error') {
          const u = ev.usage || {};
          const parts = [
            `${u.requests || 0} request${u.requests === 1 ? '' : 's'}`,
            `${formatTokens((u.promptTokens || 0) + (u.completionTokens || 0))} tokens`,
            formatDuration(Date.now() - startedAt),
          ];
          errLine('');
          errLine(`  ${E.fg(theme.accent, glyphs.brand)} ${E.fg(theme.textDim, lastSpec)} ${E.fg(theme.textFaint, '·')} ${E.fg(theme.textFaint, parts.join(' · '))}`);
        }
        break;
      }
      default:
        break;
    }
  };

  // @file mentions attach workspace files to the prompt (same rules as the TUI).
  let promptImages = null;
  if (prompt.includes('@')) {
    const expanded = expandFileMentions(prompt, { cwd, roots: permissions.roots() });
    if (expanded.attached.length || expanded.skipped.length || expanded.images?.length) {
      prompt = expanded.text;
      if (expanded.images?.length) promptImages = expanded.images;
      if (!jsonMode) {
        if (expanded.attached.length) errLine(E.fg(theme.textFaint, `  Attached ${expanded.attached.length} file${expanded.attached.length === 1 ? '' : 's'}: ${expanded.attached.map((a) => a.path).join(', ')}`));
        if (expanded.images?.length) errLine(E.fg(theme.textFaint, `  Attached ${expanded.images.length} image${expanded.images.length === 1 ? '' : 's'}: ${expanded.images.map((a) => a.path).join(', ')} (vision model required)`));
        for (const skipped of expanded.skipped) errLine(E.fg(theme.yellow, `  @${skipped.path} not attached (${skipped.reason})`));
      }
    }
  }

  const { McpManager } = await import('../mcp/client.js');
  const mcp = McpManager.fromConfig(config);
  if (mcp.configuredCount) await mcp.connectAll().catch(() => {});
  let res;
  try {
    res = await runAgent({
      prompt,
      images: promptImages,
      session,
      store,
      config,
      permissions,
      workspace: cwd,
      emit,
      signal: ac.signal,
      modelSpec,
      maxSteps,
      temperature,
      mcp: mcp.configuredCount ? mcp : null,
    });
  } finally {
    try { await mcp.dispose(); } catch { /* ignore */ }
    spinner.stop();
    process.removeListener('SIGINT', onSigint);
  }

  if (res.finishReason === 'cancelled') process.exitCode = 130;
  else if (!res.ok) process.exitCode = 1;
  return res;
}
