import { configFile, authFile, configDir } from '../paths.js';
import { loadConfig, setConfigValue, getConfigValue, ConfigError } from '../config.js';
import { THEME } from '../ui/theme.js';
import { CliError } from './util.js';

export async function cmdConfig(parsed, ui) {
  const { P } = ui;
  const [action = 'list', key, ...rest] = parsed.positionals;
  try {
    if (action === 'path') {
      ui.out(P.fg(THEME.textDim, 'config  ') + P.fg(THEME.text, configFile()));
      ui.out(P.fg(THEME.textDim, 'auth    ') + P.fg(THEME.text, authFile()) + P.fg(THEME.textFaint, '  (keys are stored here, chmod 600)'));
      ui.out(P.fg(THEME.textDim, 'dir     ') + P.fg(THEME.text, configDir()));
      return;
    }
    if (action === 'list') {
      const config = loadConfig();
      ui.out(JSON.stringify(config, null, 2));
      return;
    }
    if (action === 'get') {
      if (!key) throw new CliError('Usage: lemurix config get <key>', 2);
      const config = loadConfig();
      const value = getConfigValue(key, config);
      if (value === undefined) throw new CliError(`Config key not set: ${key}`);
      ui.out(typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value));
      return;
    }
    if (action === 'set') {
      if (!key || rest.length === 0) throw new CliError('Usage: lemurix config set <key> <value>', 2);
      const raw = rest.join(' ');
      const value = setConfigValue(key, raw);
      ui.out(P.fg(THEME.green, `${ui.glyphs.check} ${key} = ${typeof value === 'object' ? JSON.stringify(value) : value}`));
      if (key === 'mode' && !['ask', 'auto', 'plan'].includes(String(value))) throw new CliError('Invalid mode');
      return;
    }
    throw new CliError(`Unknown config action "${action}". Use: list, get, set, path.`, 2);
  } catch (err) {
    if (err instanceof ConfigError) throw new CliError(err.message, 2);
    throw err;
  }
}
