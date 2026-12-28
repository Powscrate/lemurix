import { loadConfig } from '../config.js';
import { getProviders, resolveBaseUrl } from '../providers/registry.js';
import { addStoredCredential, getCredential, listStoredCredentials, providerConfigured, removeStoredCredential } from '../auth.js';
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
      ui.out(P.fg(THEME.textDim, 'Usage: lemurix login <provider> [--key <key>] [--account-id <id>]'));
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
        throw new CliError(`${provider.name} is not reachable at ${resolveBaseUrl(provider, credential)}.\n${provider.startHint || result.error}`);
      }
      throw new CliError(`${provider.name} is not reachable: ${result.error}`);
    }
    if (!parsed.flags.key) {
      ui.out(P.fg(THEME.green, `  ${ui.glyphs.check} ${provider.name} is ready`) + P.fg(THEME.textDim, ` — ${result.modelCount} model${result.modelCount === 1 ? '' : 's'} available.`));
      ui.out(P.fg(THEME.textFaint, `  Try: lemurix --model ${provider.id}/<model> "hello"`) + (provider.local ? '' : P.fg(THEME.textFaint, `  (add an optional key with: lemurix keys ${provider.id} add)`)));
      return;
    }
    // --key given for a keyless provider: validate it, then store it below
    // (falls through to the shared save path instead of dropping the key).
    const keyResult = await withSpinner(ui, `Checking your ${provider.name} key`, () => validateCredential(provider, { key: String(parsed.flags.key).trim(), accountId: '' }));
    if (!keyResult.ok && (keyResult.code === 'auth_error' || keyResult.code === 'config_error')) {
      throw new CliError(`${keyResult.error}${provider.keysUrl ? `\nCreate or copy a key from ${provider.keysUrl}` : ''}`);
    }
    addStoredCredential(provider.id, { key: String(parsed.flags.key).trim(), label: parsed.flags.label || undefined });
    ui.out(P.fg(THEME.green, `  ${ui.glyphs.check} Saved ${provider.name} key`) + P.fg(THEME.textDim, ' (stored locally with 0600 permissions).'));
    if (!keyResult.ok) {
      ui.out(P.fg(THEME.yellow, `  ! Saved, but the key could not be verified right now: ${keyResult.error}`));
    }
    return;
  }

  // OpenRouter browser sign-in (OAuth PKCE) — no key copying needed.
  if (provider.id === 'openrouter' && !parsed.flags.key) {
    let useOAuth = Boolean(parsed.flags.oauth);
    if (!useOAuth && process.stdin.isTTY) {
      const answer = await promptLine(
        P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.text, 'Sign in with your browser?') + P.fg(THEME.textDim, ' [B]rowser (recommended) / [k]ey paste [B]: '),
      );
      useOAuth = !/^k(ey)?$/i.test(answer.trim());
    }
    if (useOAuth) {
      const { makePkce, buildOpenRouterAuthUrl, exchangeOpenRouterCode, openRouterOAuth } = await import('../providers/oauth.js');
      const canUseBrowser = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY || process.platform === 'darwin' || process.platform === 'win32');
      const headless = Boolean(parsed.flags.headless) || !canUseBrowser;
      let key;
      try {
        if (headless) {
          const { verifier, challenge } = makePkce();
          const url = buildOpenRouterAuthUrl({ challenge, keyLabel: 'Lemurix' });
          ui.out('');
          ui.out('  ' + P.fg(THEME.text, 'Open this URL in a browser (on any device):'));
          ui.out('    ' + P.fg(THEME.blue, url));
          ui.out('');
          if (!process.stdin.isTTY) throw new CliError('Headless OAuth needs a terminal to paste the authorization code. Use --key <key> or run in a TTY.', 2);
          const code = await promptLine(P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.textDim, 'Paste the authorization code: '));
          if (!code) throw new CliError('No authorization code provided.');
          ({ key } = await exchangeOpenRouterCode({ code, verifier }));
        } else {
          ui.out('  ' + P.fg(THEME.textDim, 'Opening your browser to sign in to OpenRouter…'));
          ui.out('  ' + P.fg(THEME.textFaint, 'If it does not open, visit:'));
          ({ key } = await openRouterOAuth({ keyLabel: 'Lemurix', launchBrowser: true, onUrl: (url) => ui.out('    ' + P.fg(THEME.blue, url)) }));
        }
      } catch (err) {
        if (err instanceof CliError) throw err;
        throw new CliError(`OpenRouter browser sign-in failed: ${err.message}`);
      }
      addStoredCredential(provider.id, { key, label: parsed.flags.label || 'OpenRouter key' });
      const validation = await withSpinner(ui, 'Checking your OpenRouter key', () => validateCredential(provider, { key, accountId: '' }));
      ui.out('');
      ui.out(P.fg(THEME.green, `  ${ui.glyphs.check} Signed in to OpenRouter`) + P.fg(THEME.textDim, ' — key stored locally with 0600 permissions.'));
      if (!validation.ok) ui.out(P.fg(THEME.yellow, `  ! Saved, but verification failed: ${validation.error}`));
      else ui.out(P.fg(THEME.textDim, `    Verified · ${validation.modelCount || 0} models visible · ${Math.round(validation.latencyMs || 0)}ms.`));
      ui.out('');
      ui.out(P.fg(THEME.text, '  Next steps'));
      ui.out('    ' + P.fg(THEME.accent, 'lemurix') + P.fg(THEME.textDim, '                         start the TUI (auto picks a concrete free model)'));
      ui.out('    ' + P.fg(THEME.accent, 'lemurix limits') + P.fg(THEME.textDim, '                  check free daily request quotas'));
      ui.out('');
      return;
    }
  }

  let key = typeof parsed.flags.key === 'string' ? parsed.flags.key.trim() : '';
  let accountId = typeof parsed.flags.accountId === 'string' ? parsed.flags.accountId.trim() : '';
  // Read piped input exactly once. In particular, providers that also require
  // an account ID must not consume stdin a second time while looking for a key.
  const stdinLines = !process.stdin.isTTY
    ? (await readStdin()).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    : [];
  let keyFromStdin = false;
  let keyFromEnvironment = false;
  const envKey = (provider.envKeys || []).map((name) => (process.env[name] || '').trim()).find(Boolean) || '';

  if (provider.needsAccountId) {
    if (!accountId) accountId = (process.env[provider.accountIdEnv || ''] || '').trim();
    if (!accountId && process.stdin.isTTY) {
      accountId = await promptLine(P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.textDim, 'Account ID: '));
    }
    if (!process.stdin.isTTY) {
      // Non-TTY: key on line 1 and account ID on line 2. With --key, one line
      // is the account ID; with --account-id, one line is the key.
      if (stdinLines.length >= 2) {
        key = key || stdinLines[0];
        accountId = accountId || stdinLines[1];
        keyFromStdin = !key || stdinLines[0] === key;
      } else if (stdinLines.length === 1) {
        if (key && !accountId) accountId = stdinLines[0];
        else if (accountId && !key) {
          key = stdinLines[0];
          keyFromStdin = true;
        } else if (!key && !accountId && envKey) {
          // An environment key can be paired with an account ID without
          // asking the user to paste the same environment secret again.
          accountId = stdinLines[0];
          keyFromEnvironment = true;
        } else {
          key = stdinLines[0];
          keyFromStdin = true;
        }
      }
      if (!accountId) throw new CliError(`An Account ID is required for ${provider.name}. Pass --account-id <id> or set ${provider.accountIdEnv || 'the account id env var'}.`);
    }
  }

  if (!key) {
    if (!process.stdin.isTTY) {
      if (keyFromEnvironment) key = envKey;
      else if (!keyFromStdin && stdinLines.length) key = stdinLines[0];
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

  addStoredCredential(provider.id, { key, ...(accountId ? { accountId } : {}), label: parsed.flags.label || undefined });
  ui.out(P.fg(THEME.green, `  ${ui.glyphs.check} Saved ${provider.name} key`) + P.fg(THEME.textDim, ' (stored locally with 0600 permissions).'));
  if (!validation.ok) {
    ui.out(P.fg(THEME.yellow, `  ! Saved, but the key could not be verified right now: ${validation.error}`));
    ui.out(P.fg(THEME.textFaint, "    Run 'lemurix doctor' to check it later."));
  } else if (!validation.skipped) {
    const count = validation.modelCount ? ` · ${validation.modelCount} model${validation.modelCount === 1 ? '' : 's'} visible` : '';
    const latency = validation.latencyMs ? ` · ${Math.round(validation.latencyMs)}ms` : '';
    ui.out(P.fg(THEME.textDim, `    Verified${count}${latency}.`));
  }
  ui.out('');
  ui.out(P.fg(THEME.text, '  Next steps'));
  ui.out('    ' + P.fg(THEME.accent, `lemurix`) + P.fg(THEME.textDim, '                         start the TUI (auto mode picks the best free model)'));
  ui.out('    ' + P.fg(THEME.accent, `lemurix models --provider ${provider.id}`) + P.fg(THEME.textDim, '   browse models'));
  ui.out('    ' + P.fg(THEME.accent, `lemurix "explain this repo"`) + P.fg(THEME.textDim, '        one-shot prompt'));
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
    const configured = providers.filter((p) => listStoredCredentials(p).length > 0);
    if (!configured.length) {
      ui.out(P.fg(THEME.textDim, 'No stored provider keys to remove. (Keys from environment variables are not touched.)'));
      return;
    }
    ui.out('Stored keys: ' + configured.map((p) => p.id).join(', '));
    throw new CliError('Specify a provider: lemurix logout <provider> [key-id-or-label]', 2);
  }
  const provider = findProvider(providers, requested);
  if (!provider) throw new CliError(`Unknown provider "${requested}".`);
  const selector = parsed.positionals[1] || null;
  const had = removeStoredCredential(provider.id, selector);
  const remaining = getCredential(provider);
  if (!had) {
    ui.out(P.fg(THEME.yellow, selector ? `No stored key matching the selector for ${provider.id}.` : `No stored key for ${provider.id}.`));
  } else {
    ui.out(P.fg(THEME.green, `${ui.glyphs.check} Removed ${selector ? 'the selected stored key' : 'all stored keys'} for ${provider.name}.`));
  }
  if (remaining.source.startsWith('env:')) {
    ui.out(P.fg(THEME.textDim, `Note: ${remaining.envVar} is still set in your environment and will be used.`));
  }
}

export { renderBox };
