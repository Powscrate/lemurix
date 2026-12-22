import { loadConfig } from '../config.js';
import { getProviders, resolveBaseUrl } from '../providers/registry.js';
import { getCredential, providerConfigured, removeStoredCredential, setStoredCredential } from '../auth.js';
import { validateCredential } from '../providers/client.js';
import { THEME, tierColor } from '../ui/theme.js';
import { renderBox, wraps } from '../ui/log.js';
import { CliError, findProvider, promptLine, promptSecret, readStdin, withSpinner } from './util.js';

export async function cmdLogin(parsed, ui) {
  const { P } = ui;
  const config = loadConfig();
  const providers = getProviders(config);
  let requested = parsed.positionals[0];

  if (!requested) {
    if (!process.stdin.isTTY) {
      ui.out(P.fg(THEME.textDim, 'Usage: fuse login <provider> [--key <key>] [--account-id <id>]'));
      ui.out('');
      ui.out('Providers: ' + providers.map((p) => p.id).join(', '));
      throw new CliError('Specify a provider to log in to.', 2);
    }
    ui.out('');
    ui.out('  ' + ui.gradient('Connect a provider'));
    ui.out('');
    providers.forEach((p, i) => {
      const configured = providerConfigured(p) && (p.requiresKey || p.needsAccountId || p.tier !== 'local');
      const dot = configured ? P.fg(THEME.green, ui.glyphs.bullet) : P.fg(THEME.textFaint, ui.glyphs.circle);
      const num = P.fg(THEME.textFaint, String(i + 1).padStart(2) + '.');
      const name = P.fg(THEME.text, p.name.padEnd(24));
      const tier = P.fg(tierColor(p.tier), p.tierLabel);
      ui.out(`  ${num} ${dot} ${name} ${tier}`);
    });
    ui.out('');
    const answer = await promptLine(P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.textDim, 'Select a provider (number or id): '));
    requested = answer;
  }

  let provider = findProvider(providers, requested);
  if (!provider && /^\d+$/.test(String(requested))) provider = providers[Number(requested) - 1] || null;
  if (!provider) {
    throw new CliError(`Unknown provider "${requested}". Available: ${providers.map((p) => p.id).join(', ')}`);
  }

  const tier = P.fg(tierColor(provider.tier), provider.tierLabel);
  ui.out('');
  ui.out(`  ${P.fg(THEME.accent, ui.glyphs.brand)} ${P.fg(THEME.text, provider.name)} ${P.fg(THEME.textFaint, '·')} ${tier}`);
  for (const line of wraps(provider.freeNote || '', Math.min(94, ui.width() - 6))) ui.out('    ' + P.fg(THEME.textDim, line));
  if (provider.homepage) ui.out('    ' + P.fg(THEME.textFaint, 'Docs: ') + P.fg(THEME.blue, provider.homepage));
  if (provider.keysUrl) ui.out('    ' + P.fg(THEME.textFaint, 'Get a key: ') + P.fg(THEME.blue, provider.keysUrl));
  if (provider.needsAccountId && provider.accountIdEnv) ui.out('    ' + P.fg(THEME.textFaint, `Account ID env var: ${provider.accountIdEnv}`));
  ui.out('');

  // Local / no-key endpoints just need a reachability check.
  if (!provider.requiresKey && !provider.needsAccountId) {
    const credential = { key: '', accountId: '' };
    const result = await withSpinner(ui, `Checking ${provider.name} at ${resolveBaseUrl(provider, credential)}`, () => validateCredential(provider, credential));
    if (!result.ok) {
      if (provider.local) {
        throw new CliError(`${provider.name} is not reachable at ${resolveBaseUrl(provider, credential)}.\n${provider.id === 'ollama' ? 'Start it with: ollama serve  (then: ollama pull qwen3-coder)' : provider.id === 'lmstudio' ? 'Open LM Studio, load a model and start the local server.' : result.error}`);
      }
      throw new CliError(`${provider.name} is not reachable: ${result.error}`);
    }
    if (!parsed.flags.key) {
      ui.out(P.fg(THEME.green, `  ${ui.glyphs.check} ${provider.name} is ready`) + P.fg(THEME.textDim, ` — ${result.modelCount} model${result.modelCount === 1 ? '' : 's'} available.`));
      ui.out(P.fg(THEME.textFaint, `  Try: fuse --model ${provider.id}/<model> "hello"`) + (provider.local ? '' : P.fg(THEME.textFaint, `  (custom endpoints can also store a key: fuse login ${provider.id} --key …)`)));
      return;
    }
  }

  let key = typeof parsed.flags.key === 'string' ? parsed.flags.key.trim() : '';
  let accountId = typeof parsed.flags.accountId === 'string' ? parsed.flags.accountId.trim() : '';

  if (provider.needsAccountId) {
    if (!accountId) accountId = (process.env[provider.accountIdEnv || ''] || '').trim();
    if (!accountId && process.stdin.isTTY) {
      accountId = await promptLine(P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.textDim, 'Account ID: '));
    }
    if (!process.stdin.isTTY || (!accountId && process.env[provider.accountIdEnv] === undefined)) {
      // Non-TTY: read piped lines once (key on line 1, account id on line 2,
      // or just the account id when --key was supplied).
      let lines = [];
      if (!process.stdin.isTTY) {
        lines = (await readStdin()).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      }
      if (lines.length === 1) {
        if (key) accountId = accountId || lines[0];
        else {
          key = key || lines[0];
        }
      } else if (lines.length >= 2) {
        key = key || lines[0];
        accountId = accountId || lines[1];
      }
      if (!accountId) throw new CliError(`An Account ID is required for ${provider.name}. Pass --account-id <id> or set ${provider.accountIdEnv || 'the account id env var'}.`);
    }
  }

  if (!key) {
    if (!process.stdin.isTTY) {
      key = (await readStdin()).trim();
    } else {
      const hint = provider.keysUrl ? P.fg(THEME.textFaint, ` (paste it here — input is hidden)`) : '';
      key = await promptSecret(P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.text, `Paste your ${provider.name} API key`) + hint + P.fg(THEME.textFaint, ': '));
    }
  }
  if (!key) throw new CliError('No API key provided.');

  const credential = { key, accountId };
  let validation = { ok: true, skipped: true };
  if (!parsed.flags.skipValidate) {
    validation = await withSpinner(ui, `Checking key with ${provider.name}`, () => validateCredential(provider, credential));
    if (!validation.ok && (validation.code === 'auth_error' || validation.code === 'config_error')) {
      throw new CliError(`${validation.error}${provider.keysUrl ? `\nCreate or copy a key from ${provider.keysUrl}` : ''}`);
    }
  }

  setStoredCredential(provider.id, { key, ...(accountId ? { accountId } : {}) });
  ui.out(P.fg(THEME.green, `  ${ui.glyphs.check} Saved ${provider.name} key`) + P.fg(THEME.textDim, ' (stored locally with 0600 permissions).'));
  if (!validation.ok) {
    ui.out(P.fg(THEME.yellow, `  ! Saved, but the key could not be verified right now: ${validation.error}`));
    ui.out(P.fg(THEME.textFaint, "    Run 'fuse doctor' to check it later."));
  } else if (!validation.skipped) {
    const count = validation.modelCount ? ` · ${validation.modelCount} model${validation.modelCount === 1 ? '' : 's'} visible` : '';
    const latency = validation.latencyMs ? ` · ${Math.round(validation.latencyMs)}ms` : '';
    ui.out(P.fg(THEME.textDim, `    Verified${count}${latency}.`));
  }
  ui.out('');
  ui.out(P.fg(THEME.text, '  Next steps'));
  ui.out('    ' + P.fg(THEME.accent, `fuse`) + P.fg(THEME.textDim, '                         start the TUI (auto mode picks the best free model)'));
  ui.out('    ' + P.fg(THEME.accent, `fuse models --provider ${provider.id}`) + P.fg(THEME.textDim, '   browse models'));
  ui.out('    ' + P.fg(THEME.accent, `fuse "explain this repo"`) + P.fg(THEME.textDim, '        one-shot prompt'));
  if (provider.id === 'mistral') {
    ui.out('');
    ui.out(P.fg(THEME.yellow, "  Note: Mistral Free mode may not include API usage — add credits or use another provider if requests return HTTP 402."));
  }
  ui.out('');
}

export async function cmdLogout(parsed, ui) {
  const { P } = ui;
  const config = loadConfig();
  const providers = getProviders(config);
  const requested = parsed.positionals[0];
  if (!requested) {
    const configured = providers.filter((p) => p.requiresKey || p.needsAccountId).filter((p) => getCredential(p).source === 'stored');
    if (!configured.length) {
      ui.out(P.fg(THEME.textDim, 'No stored provider keys to remove. (Keys from environment variables are not touched.)'));
      return;
    }
    ui.out('Stored keys: ' + configured.map((p) => p.id).join(', '));
    throw new CliError('Specify a provider: fuse logout <provider>', 2);
  }
  const provider = findProvider(providers, requested);
  if (!provider) throw new CliError(`Unknown provider "${requested}".`);
  const had = removeStoredCredential(provider.id);
  const remaining = getCredential(provider);
  if (!had) {
    ui.out(P.fg(THEME.yellow, `No stored key for ${provider.id}.`));
  } else {
    ui.out(P.fg(THEME.green, `${ui.glyphs.check} Removed the stored key for ${provider.name}.`));
  }
  if (remaining.source.startsWith('env:')) {
    ui.out(P.fg(THEME.textDim, `Note: ${remaining.envVar} is still set in your environment and will be used.`));
  }
}

export { renderBox };
