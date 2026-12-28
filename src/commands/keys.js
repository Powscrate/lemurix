import { loadConfig } from '../config.js';
import {
  addStoredCredential,
  getCredentials,
  listStoredCredentials,
  removeStoredCredential,
  setActiveCredential,
} from '../auth.js';
import { getProviders } from '../providers/registry.js';
import { maskKey } from '../util/misc.js';
import { THEME } from '../ui/theme.js';
import { CliError, findProvider, promptLine, promptSecret, readStdin } from './util.js';

function accountIdFromEnv(provider) {
  return (process.env[provider.accountIdEnv || ''] || '').trim();
}

function providerFor(parsed, providers) {
  const requested = parsed.positionals[0];
  if (!requested) throw new CliError('Specify a provider: lemurix keys <provider> [list|use|rm|add]', 2);
  const provider = findProvider(providers, requested);
  if (!provider) throw new CliError(`Unknown provider "${requested}". Available: ${providers.map((p) => p.id).join(', ')}`);
  return provider;
}

function safeEnvironmentCredentials(provider) {
  return getCredentials(provider)
    .filter((credential) => credential.source.startsWith('env:'))
    .map((credential) => ({
      id: credential.credentialId,
      label: credential.label,
      maskedKey: maskKey(credential.key),
      accountId: credential.accountId || '',
      active: false,
      source: credential.source,
      envVar: credential.envVar,
      lastUsedAt: null,
      cooldownUntil: 0,
      lastErrorCode: null,
    }));
}

function metadata(provider) {
  return [...listStoredCredentials(provider).map((entry) => ({ ...entry, source: 'stored' })), ...safeEnvironmentCredentials(provider)];
}

function printMetadata(ui, provider, entries, json) {
  if (json) {
    ui.out(JSON.stringify({ provider: provider.id, credentials: entries }, null, 2));
    return;
  }
  const { P } = ui;
  ui.out('');
  ui.out(`  ${P.fg(THEME.accent, provider.name)} ${P.fg(THEME.textFaint, `· ${entries.length} credential${entries.length === 1 ? '' : 's'}`)}`);
  if (!entries.length) {
    ui.out(P.fg(THEME.textDim, '  No stored or environment keys.'));
    ui.out('');
    return;
  }
  for (const entry of entries) {
    const active = entry.active ? P.fg(THEME.green, 'active') : P.fg(THEME.textFaint, entry.source === 'stored' ? 'stored' : 'environment');
    const cooling = entry.cooldownUntil > Date.now() ? P.fg(THEME.yellow, ` · cooling until ${new Date(entry.cooldownUntil).toLocaleString()}`) : '';
    ui.out(`  ${P.fg(THEME.text, entry.label || entry.id)} ${P.fg(THEME.textFaint, `(${entry.id})`)} · ${active}`);
    ui.out(`    ${P.fg(THEME.textDim, entry.maskedKey || '(account ID only)')}${entry.accountId ? P.fg(THEME.textFaint, ` · account ${entry.accountId}`) : ''}${cooling}`);
  }
  ui.out('');
  ui.out(P.fg(THEME.textFaint, 'Keys are shown masked. Use `lemurix keys <provider> use <id-or-label>` to choose the active key.'));
  ui.out('');
}

export async function cmdKeys(parsed, ui) {
  const providers = getProviders(loadConfig());
  const provider = providerFor(parsed, providers);
  const action = parsed.positionals[1] || 'list';
  const selector = parsed.positionals[2] || parsed.flags.id || null;

  if (action === 'list') {
    printMetadata(ui, provider, metadata(provider), Boolean(parsed.flags.json));
    return;
  }

  if (action === 'use') {
    if (!selector) throw new CliError('Specify a key ID or label: lemurix keys <provider> use <id-or-label>');
    const entry = setActiveCredential(provider.id, selector);
    if (parsed.flags.json) ui.out(JSON.stringify({ provider: provider.id, id: entry.id, label: entry.label, active: true }, null, 2));
    else ui.out(`${ui.P.fg(THEME.green, ui.glyphs.check)} Active ${provider.name} key: ${entry.label} (${entry.id})`);
    return;
  }

  if (action === 'rm' || action === 'remove') {
    if (!selector) throw new CliError('Specify a key ID or label to remove. Use `lemurix logout <provider>` to remove all stored keys.');
    const removed = removeStoredCredential(provider.id, selector);
    if (!removed) throw new CliError(`No stored key matching that ID or label for ${provider.id}.`);
    if (parsed.flags.json) ui.out(JSON.stringify({ provider: provider.id, removed: true }, null, 2));
    else ui.out(`${ui.P.fg(THEME.green, ui.glyphs.check)} Removed the selected stored key from ${provider.name}.`);
    return;
  }

  if (action === 'add') {
    let key = typeof parsed.flags.key === 'string' ? parsed.flags.key.trim() : '';
    if (!key && !process.stdin.isTTY) key = (await readStdin()).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0] || '';
    if (!key && process.stdin.isTTY) {
      // Interactive terminal: prompt for the key (hidden input) instead of
      // forcing the user to put the secret in shell history via --key.
      const { P } = ui;
      if (provider.keysUrl) ui.out('  ' + P.fg(THEME.textFaint, 'Get a key: ') + P.fg(THEME.blue, provider.keysUrl));
      key = await promptSecret(P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.text, `Paste your ${provider.name} API key`) + P.fg(THEME.textFaint, ' (input hidden): '));
      if (!key && provider.needsAccountId) {
        key = await promptLine(P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.textDim, 'API key (account-only providers may leave this blank): '));
      }
    }
    if (!key && !provider.needsAccountId) throw new CliError('Pass --key <key>, pipe a key on stdin, or run in a terminal to paste one.');
    let accountId = typeof parsed.flags.accountId === 'string' ? parsed.flags.accountId.trim() : accountIdFromEnv(provider);
    if (provider.needsAccountId && !accountId && process.stdin.isTTY) {
      const { P } = ui;
      accountId = await promptLine(P.fg(THEME.accent, `${ui.glyphs.pointer} `) + P.fg(THEME.textDim, 'Account ID: '));
    }
    const entry = addStoredCredential(provider.id, {
      key,
      ...(accountId ? { accountId } : {}),
      label: typeof parsed.flags.label === 'string' ? parsed.flags.label : undefined,
    });
    const saved = listStoredCredentials(provider).find((item) => item.id === entry.id);
    if (parsed.flags.json) ui.out(JSON.stringify({ provider: provider.id, credential: saved }, null, 2));
    else ui.out(`${ui.P.fg(THEME.green, ui.glyphs.check)} Added ${provider.name} key ${saved?.maskedKey || ''} (${entry.id}).`);
    return;
  }

  throw new CliError(`Unknown keys action "${action}". Use list, add, use, or rm.`);
}
