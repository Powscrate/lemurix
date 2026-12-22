import { SessionStore, sessionToMarkdown, SessionError } from '../session.js';
import { displayPath } from '../paths.js';
import { relativeTime, truncate } from '../util/misc.js';
import { THEME } from '../ui/theme.js';
import { CliError, parseLimit, resolveWorkspace } from './util.js';

export async function cmdSessions(parsed, ui) {
  const { P } = ui;
  const store = new SessionStore();
  const [action = 'list', id] = parsed.positionals;
  const flags = parsed.flags;
  try {
    if (action === 'list' || action === 'ls') {
      const cwd = flags.here ? resolveWorkspace(flags.cwd) : null;
      const limit = parseLimit(flags.limit, 20);
      const list = store.list({ cwd, limit: limit || 1000 });
      if (flags.json) {
        ui.out(JSON.stringify(list, null, 2));
        return;
      }
      if (!list.length) {
        ui.out(P.fg(THEME.textDim, 'No sessions yet. Start one with ') + P.fg(THEME.accent, 'lemurix') + P.fg(THEME.textDim, ' or ') + P.fg(THEME.accent, 'lemurix "your prompt"') + P.fg(THEME.textDim, '.'));
        return;
      }
      ui.out('');
      ui.out('  ' + ui.gradient('Sessions', { span: 12 }) + P.fg(THEME.textFaint, flags.here ? '  ·  in this workspace' : '  ·  newest first'));
      ui.out('');
      const titleW = Math.min(40, Math.max(12, ...list.map((s) => Math.min(40, s.title.length))));
      for (const s of list) {
        const title = truncate(s.title, titleW);
        const idText = s.id.length > 18 ? s.id.slice(0, 18) + '…' : s.id;
        const when = relativeTime(s.updatedAt).padStart(9);
        const cwdText = truncate(displayPath(s.cwd || ''), 22);
        ui.out(
          `  ${P.fg(THEME.accent, title.padEnd(titleW))}  ${P.fg(THEME.textDim, idText)}  ${P.fg(THEME.textFaint, when)}  ${P.fg(THEME.textFaint, cwdText.padEnd(22))}  ${P.fg(THEME.textFaint, `${s.messageCount} msg`)}`,
        );
      }
      ui.out('');
      ui.out('  ' + P.fg(THEME.textFaint, 'Resume: ') + P.fg(THEME.accent, 'lemurix --resume <id>') + P.fg(THEME.textFaint, '  ·  inspect: ') + P.fg(THEME.accent, 'lemurix sessions show <id>') + P.fg(THEME.textFaint, '  ·  delete: ') + P.fg(THEME.accent, 'lemurix sessions rm <id>'));
      ui.out('');
      return;
    }
    if (action === 'show') {
      if (!id) throw new CliError('Usage: lemurix sessions show <id>', 2);
      const session = store.load(id);
      if (flags.json) {
        ui.out(JSON.stringify(session, null, 2));
        return;
      }
      ui.out(sessionToMarkdown(session));
      return;
    }
    if (action === 'rm' || action === 'delete' || action === 'remove') {
      if (!id) throw new CliError('Usage: lemurix sessions rm <id>', 2);
      const removed = store.delete(id);
      ui.out(P.fg(THEME.green, `${ui.glyphs.check} Deleted session ${removed}`));
      return;
    }
    throw new CliError(`Unknown sessions action "${action}". Use: list, show <id>, rm <id>.`, 2);
  } catch (err) {
    if (err instanceof SessionError) throw new CliError(err.message, 2);
    throw err;
  }
}
