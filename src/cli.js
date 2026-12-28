import { VERSION, APP_NAME, TAGLINE, BIN_NAME } from './version.js';
import { migrateLegacyDirs } from './paths.js';
import { createLogUi, wraps } from './ui/log.js';
import { THEME } from './ui/theme.js';
import { gradientText } from './ui/logo.js';
import { sanitizeTerminal, wrapAnsi } from './util/ansi.js';
import { CliError, resolveWorkspace } from './commands/util.js';
import { ConfigError, loadConfig } from './config.js';
import { SessionError } from './session.js';
import { AuthError } from './auth.js';
import { MODES } from './permissions.js';

const SUBCOMMANDS = new Set(['run', 'chat', 'tui', 'resume', 'models', 'providers', 'login', 'logout', 'keys', 'config', 'sessions', 'doctor', 'update', 'limits', 'help', 'version']);
const VALUE_FLAGS = {
  model: 'model',
  mode: 'mode',
  cwd: 'cwd',
  session: 'session',
  provider: 'provider',
  key: 'key',
  id: 'id',
  label: 'label',
  'account-id': 'accountId',
  'max-steps': 'maxSteps',
  temperature: 'temperature',
  limit: 'limit',
};
const BOOL_FLAGS = {
  auto: 'auto',
  ask: 'ask',
  plan: 'plan',
  'allow-outside': 'allowOutside',
  continue: 'continue',
  json: 'json',
  'no-color': 'noColor',
  ascii: 'ascii',
  verbose: 'verbose',
  quiet: 'quiet',
  refresh: 'refresh',
  check: 'check',
  all: 'all',
  force: 'force',
  help: 'help',
  version: 'version',
  print: 'print',
  'no-tui': 'noTui',
  'no-fallback': 'noFallback',
  'skip-validate': 'skipValidate',
  here: 'here',
  oauth: 'oauth',
  headless: 'headless',
  free: 'free',
  deep: 'deep',
};
const SHORT_FLAGS = { m: 'model', C: 'cwd', c: 'continue', h: 'help', V: 'version', v: 'verbose', q: 'quiet', p: 'print' };

export function parseArgv(argv) {
  const flags = {};
  const positionals = [];
  let command = null;
  let i = 0;
  const needValue = (name, inline) => {
    if (inline !== undefined) return inline;
    const next = argv[i + 1];
    if (next === undefined || (next.startsWith('-') && next !== '-')) throw new CliError(`Option --${name} needs a value.`, 2);
    i++;
    return next;
  };
  for (; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const rawName = eq === -1 ? tok.slice(2) : tok.slice(2, eq);
      const inline = eq === -1 ? undefined : tok.slice(eq + 1);
      if (rawName === 'resume') {
        if (inline !== undefined) flags.resume = inline;
        else if (argv[i + 1] && argv[i + 1].startsWith('ses_')) flags.resume = argv[++i];
        else flags.resume = true;
        continue;
      }
      if (VALUE_FLAGS[rawName]) {
        flags[VALUE_FLAGS[rawName]] = needValue(rawName, inline);
        continue;
      }
      if (BOOL_FLAGS[rawName]) {
        if (inline !== undefined) flags[BOOL_FLAGS[rawName]] = !['0', 'false', 'no', 'off'].includes(inline.toLowerCase());
        else flags[BOOL_FLAGS[rawName]] = true;
        continue;
      }
      throw new CliError(`Unknown option --${rawName}. Run \`${BIN_NAME} --help\` for usage.`, 2);
    }
    if (tok.length > 1 && tok.startsWith('-') && !/^-\d/.test(tok)) {
      const ch = tok.slice(1);
      if (SHORT_FLAGS[ch]) {
        const long = SHORT_FLAGS[ch];
        if (VALUE_FLAGS[long]) flags[VALUE_FLAGS[long]] = needValue(long, undefined);
        else flags[BOOL_FLAGS[long]] = true;
        continue;
      }
      throw new CliError(`Unknown option -${ch}. Run \`${BIN_NAME} --help\` for usage.`, 2);
    }
    if (command === null && positionals.length === 0 && SUBCOMMANDS.has(tok)) command = tok;
    else positionals.push(tok);
  }
  if (command === null) command = positionals.length ? 'run' : 'tui';
  return { command, flags, positionals };
}

function helpText(ui) {
  const { P } = ui;
  const lines = [];
  const sec = (title) => lines.push('', '  ' + P.fg(THEME.accent, title, { bold: true }));
  const row = (cmd, desc) => lines.push('    ' + P.fg(THEME.text, cmd.padEnd(34)) + P.fg(THEME.textDim, desc));
  const opt = (flag, desc) => lines.push('    ' + P.fg(THEME.accent, flag.padEnd(34)) + P.fg(THEME.textDim, desc));

  for (const l of ui.logo()) lines.push(l);
  lines.push('  ' + ui.gradient(TAGLINE, { span: 40 }) + P.fg(THEME.textFaint, `  ·  v${VERSION}`));
  lines.push('');
  lines.push('  ' + P.fg(THEME.textDim, 'Usage: ') + P.fg(THEME.text, `${BIN_NAME} [options] [prompt...]`) + P.fg(THEME.textFaint, '   or   ') + P.fg(THEME.text, `${BIN_NAME} <command> [options]`));

  sec('Commands');
  row(`${BIN_NAME}`, 'Start the interactive TUI in the current folder');
  row(`${BIN_NAME} "prompt..."`, 'One-shot answer with tools (print mode); reads piped stdin too');
  row(`${BIN_NAME} run [prompt...]`, 'Same as above; supports --json for NDJSON events');
  row(`${BIN_NAME} models [--free] [--all]`, 'List models; --free shows only genuinely free models; refreshes live');
  row(`${BIN_NAME} providers`, 'Show providers, status, free notes and signup links');
  row(`${BIN_NAME} login [provider]`, 'Connect a provider or add another key (validates the key)');
  row(`${BIN_NAME} keys <provider> [list|use|rm|add]`, 'Manage masked provider credentials and active key');
  row(`${BIN_NAME} logout <provider> [key]`, 'Remove one stored key, or all keys for the provider');
  row(`${BIN_NAME} config [list|get|set|path]`, 'View or change settings (e.g. mode, model, autoOrder)');
  row(`${BIN_NAME} sessions [list|show|rm]`, 'List, inspect or delete saved sessions');
  row(`${BIN_NAME} doctor [--deep|--security]`, 'Diagnose setup and keys; --deep sends a tiny live chat probe per provider; --security audits env scrubbing, permissions and instruction trust; also hints when a newer Lemurix is available on GitHub');
  row(`${BIN_NAME} update [--check]`, 'Update Lemurix to the latest GitHub release — downloads the new binary, verifies its SHA256, then swaps it in');
  row(`${BIN_NAME} limits`, 'Show live OpenRouter usage and free daily request quota');
  row(`${BIN_NAME} resume [id]`, 'Open the TUI with a saved session (latest if no id)');
  row(`${BIN_NAME} help`, 'Show this help');

  sec('Options');
  opt('-m, --model <spec>', 'Model, e.g. "auto", "groq/openai/gpt-oss-120b", "ollama/qwen3-coder"');
  opt('--mode <ask|auto|plan>', 'ask = approve edits/commands · auto = approve risky only · plan = read-only');
  opt('--auto / --ask / --plan', 'Shortcuts for --mode');
  opt('-C, --cwd <dir>', 'Workspace folder to work in (default: current folder)');
  opt('--allow-outside', 'Allow tools to touch files outside the workspace (secrets still ask)');
  opt('-c, --continue', 'Continue the most recent session for this folder');
  opt('--resume [id]', 'Resume a saved session (latest for this folder if no id)');
  opt('--max-steps <n>', 'Maximum agent steps per prompt (default 40)');
  opt('--json', 'With run: emit NDJSON events (text deltas, tool calls, done)');
  opt('--no-color / --ascii', 'Disable colors / use ASCII-only glyphs');
  opt('-q, --quiet / -v, --verbose', 'Less progress output / more detail');
  opt('--version / --help', 'Show version / this help');

  sec('Examples');
  for (const ex of [
    `${BIN_NAME} login openrouter`,
    `${BIN_NAME} "add input validation to src/app.js and run the tests"`,
    `${BIN_NAME} --auto "fix the failing tests in this repo"`,
    `${BIN_NAME} --plan "map out how authentication works here"`,
    `${BIN_NAME} run --json --auto "summarize README.md" > events.ndl`,
    `${BIN_NAME} -m mistral/mistral-small-latest "review my error handling"`,
  ]) {
    lines.push('    ' + P.fg(THEME.textFaint, '$ ') + P.fg(THEME.text, ex));
  }

  sec('Free-first providers');
  for (const l of wraps('47 built-in providers: free-model gateways (OpenRouter, Kilo, Vaaya, Requesty, OpenCode Zen), free tiers (Gemini, Groq, Cerebras, SambaNova, OVH, Novita, ModelScope, ChatAnywhere), keyless Pollinations, credit-based hosts (SiliconFlow, DeepInfra, Fireworks, Scaleway, Vercel, Hugging Face, Qwen, MiMo, StepFun…), cheap PAYG (DeepSeek, Kimi, MiniMax), Cohere trial keys, Cloudflare Workers AI, Mistral (fully supported; may need credits), and 14 local servers (Ollama native transport, LM Studio, llama.cpp, vLLM, LocalAI, SGLang, Jan…). Run `lemurix providers` for the full list. Free tiers change often — verify limits with each provider; Lemurix refreshes live model lists and fails over automatically.', Math.min(96, ui.width() - 4))) {
    lines.push('    ' + P.fg(THEME.textDim, l));
  }
  lines.push('');
  lines.push('  ' + P.fg(THEME.textFaint, 'TUI: ') + P.fg(THEME.textDim, '/help for slash commands · Shift+Tab cycles Plan → Ask → Auto · Esc cancels a run'));
  lines.push('');
  return lines.join('\n');
}

async function dispatch(parsed, ui) {
  const flags = parsed.flags;
  if (flags.version || parsed.command === 'version') {
    ui.out(`${APP_NAME} v${VERSION}`);
    return;
  }
  if (flags.help || parsed.command === 'help') {
    ui.out(helpText(ui));
    return;
  }
  // Reject an invalid mode before touching the workspace, catalogs, or network.
  if (flags.mode !== undefined && flags.mode !== true && !MODES.includes(String(flags.mode))) {
    throw new CliError(`Invalid --mode "${flags.mode}". Use: ask, auto, plan.`, 2);
  }
  switch (parsed.command) {
    case 'login': {
      const { cmdLogin } = await import('./commands/login.js');
      await cmdLogin(parsed, ui);
      return;
    }
    case 'logout': {
      const { cmdLogout } = await import('./commands/login.js');
      await cmdLogout(parsed, ui);
      return;
    }
    case 'keys': {
      const { cmdKeys } = await import('./commands/keys.js');
      await cmdKeys(parsed, ui);
      return;
    }
    case 'models': {
      const { cmdModels } = await import('./commands/models.js');
      await cmdModels(parsed, ui);
      return;
    }
    case 'providers': {
      const { cmdProviders } = await import('./commands/providers.js');
      await cmdProviders(parsed, ui);
      return;
    }
    case 'config': {
      const { cmdConfig } = await import('./commands/config.js');
      await cmdConfig(parsed, ui);
      return;
    }
    case 'sessions': {
      const { cmdSessions } = await import('./commands/sessions.js');
      await cmdSessions(parsed, ui);
      return;
    }
    case 'doctor': {
      const { cmdDoctor } = await import('./commands/doctor.js');
      await cmdDoctor(parsed, ui);
      return;
    }
    case 'update': {
      const { cmdUpdate } = await import('./commands/update.js');
      await cmdUpdate(parsed, ui);
      return;
    }
    case 'limits': {
      const { cmdLimits } = await import('./commands/limits.js');
      await cmdLimits(parsed, ui);
      return;
    }
    case 'run': {
      const { cmdRun } = await import('./commands/run.js');
      await cmdRun(parsed, ui);
      return;
    }
    case 'resume': {
      flags.resume = parsed.positionals[0] || true;
      parsed = { ...parsed, command: 'tui', positionals: [] };
      // fall through to TUI
    }
    // eslint-disable-next-line no-fallthrough
    case 'tui':
    case 'chat': {
      const wantsTui = !flags.noTui && !flags.print && Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
      if (!wantsTui) {
        // Piped stdin with no prompt (or explicit --print/--no-tui): behave like `lemurix run`.
        if (
          flags.noTui ||
          flags.print ||
          ((parsed.command === 'tui' || parsed.command === 'chat') && parsed.positionals.length === 0 && !process.stdin.isTTY)
        ) {
          const { cmdRun } = await import('./commands/run.js');
          await cmdRun({ ...parsed, command: 'run' }, ui);
          return;
        }
        throw new CliError('The interactive TUI needs a terminal. Use `lemurix "prompt"` or `lemurix run "prompt"` instead.', 2);
      }
      if (flags.mode !== undefined && !MODES.includes(String(flags.mode))) throw new CliError(`Invalid --mode "${flags.mode}". Use: ask, auto, plan.`, 2);
      const cwd = resolveWorkspace(flags.cwd);
      const config = loadConfig();
      const { startTui } = await import('./ui/tui.js');
      await startTui({ parsed, ui, config, cwd });
      return;
    }
    default:
      throw new CliError(`Unknown command "${parsed.command}". Run \`${BIN_NAME} --help\`.`, 2);
  }
}

export async function main(argv) {
  // First Lemurix run after the rename: copy legacy FuseCode config, sessions
  // and caches into the new folders (never overwrites or deletes anything).
  migrateLegacyDirs();
  // Piping into `head`, `less`, etc. closes stdout early; exit quietly instead
  // of crashing with an unhandled EPIPE error.
  const onPipeError = (err) => {
    if (err?.code === 'EPIPE') process.exit(0);
    throw err;
  };
  process.stdout.on('error', onPipeError);
  process.stderr.on('error', (err) => {
    if (err?.code === 'EPIPE') process.exit(0);
  });
  let parsed;
  try {
    parsed = parseArgv(argv);
  } catch (err) {
    const msg = err instanceof CliError ? err.message : String(err?.message || err);
    process.stderr.write(`\x1b[31m✗\x1b[0m ${msg}\n`);
    process.exitCode = err?.exitCode || 2;
    return;
  }
  const ui = createLogUi({ color: parsed.flags.noColor ? false : null, ascii: Boolean(parsed.flags.ascii) });
  try {
    await dispatch(parsed, ui);
  } catch (err) {
    const known = err instanceof CliError || err instanceof ConfigError || err instanceof SessionError || err instanceof AuthError;
    const raw = known ? err.message : `Unexpected error: ${err?.message || err}`;
    const errLines = sanitizeTerminal(String(raw)).split('\n');
    ui.err('');
    ui.err(ui.E.fg(THEME.red, `  ${ui.glyphs.cross} `) + ui.E.fg(THEME.text, errLines[0], { bold: true }));
    for (const extra of errLines.slice(1)) {
      for (const row of wrapAnsi(ui.E.fg(THEME.textDim, extra), Math.max(50, ui.width() - 6))) ui.err('    ' + row);
    }
    if (!known && parsed.flags.verbose) ui.err(ui.E.fg(THEME.textFaint, (err?.stack || '').split('\n').slice(1, 6).join('\n')));
    ui.err('');
    process.exitCode = err instanceof CliError ? err.exitCode || 1 : 1;
  }
}

export { helpText };
void gradientText;
