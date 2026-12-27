import { loadConfig } from '../config.js';
import { getCredential, getCredentials, listStoredCredentials, providerConfigured } from '../auth.js';
import { getProviders } from '../providers/registry.js';
import { getCatalog } from '../providers/catalog.js';
import { THEME, providerColor, tierColor } from '../ui/theme.js';
import { wraps } from '../ui/log.js';
import { withSpinner } from './util.js';

export function providerState(provider, res) {
  const cred = getCredential(provider);
  const credentials = getCredentials(provider);
  const stored = listStoredCredentials(provider);
  const configured = providerConfigured(provider);
  const keyInfo = {
    credential: cred,
    credentialCount: credentials.length,
    storedKeyCount: stored.length,
    activeKeyId: cred.credentialId || null,
    activeKeyLabel: cred.label || null,
  };
  if (provider.local) {
    const online = res?.models?.length > 0 && res?.source !== 'offline';
    return { state: online ? 'connected' : 'offline', ...keyInfo, sourceLabel: online ? (res.source === 'live' ? 'local server' : 'local server (cached)') : 'not running' };
  }
  if (!configured) return { state: 'unconfigured', ...keyInfo, sourceLabel: 'not connected' };
  if (!provider.requiresKey) return { state: 'connected', ...keyInfo, sourceLabel: 'no key needed' };
  const label = cred.source === 'stored' && cred.label ? String(cred.label) : '';
  const labelIsGeneric = !label || label === 'Default key' || /^Key \d+$/.test(label);
  const labelPart = label && (!labelIsGeneric || stored.length > 1) ? ` (${label})` : '';
  const src = cred.source === 'stored' ? `stored key${labelPart}${stored.length > 1 ? ` · ${stored.length} stored` : ''}` : `env ${cred.envVar}`;
  return { state: 'connected', ...keyInfo, sourceLabel: src };
}

export async function cmdProviders(parsed, ui) {
  const { P } = ui;
  const config = loadConfig();
  const providers = getProviders(config);
  const catalog = await withSpinner(ui, 'Checking providers', () => getCatalog(config, { refresh: Boolean(parsed.flags.refresh) }));

  const rows = providers.map((p) => {
    const res = catalog.byProvider[p.id] || { models: [], configured: false, source: 'static' };
    const st = providerState(p, res);
    return { provider: p, res, ...st };
  });

  if (parsed.flags.json) {
    ui.out(
      JSON.stringify(
        rows.map((r) => ({
          id: r.provider.id,
          name: r.provider.name,
          tier: r.provider.tier,
          tierLabel: r.provider.tierLabel,
          state: r.state,
          configured: providerConfigured(r.provider),
          credentialSource: r.credential.source,
          credentialCount: r.credentialCount,
          storedKeyCount: r.storedKeyCount,
          activeKeyId: r.activeKeyId,
          activeKeyLabel: r.activeKeyLabel,
          baseUrl: r.provider.baseUrl,
          models: { count: r.res.models?.length || 0, source: r.res.source, error: r.res.error || null },
          keysUrl: r.provider.keysUrl || null,
          envKeys: r.provider.envKeys || [],
          freeNote: r.provider.freeNote || '',
        })),
        null,
        2,
      ),
    );
    return;
  }

  ui.out('');
  ui.out('  ' + ui.gradient('Providers', { span: 14 }) + P.fg(THEME.textFaint, '  ·  all speak one OpenAI-compatible protocol; auto mode fails over between them'));
  ui.out('');

  const width = Math.min(ui.width() - 6, 96);
  const draw = (r) => {
    const p = r.provider;
    const connected = r.state === 'connected';
    const dot = connected ? P.fg(THEME.green, ui.glyphs.bullet) : P.fg(THEME.textFaint, ui.glyphs.circle);
    const name = P.fg(connected ? providerColor(p.id) : THEME.text, p.name, { bold: connected });
    const id = P.fg(THEME.textFaint, `(${p.id})`);
    const tier = P.fg(tierColor(p.tier), p.tierLabel);
    ui.out(`  ${dot} ${name} ${id} ${P.fg(THEME.textFaint, '·')} ${tier}`);
    if (p.invalid) {
      ui.out('    ' + P.fg(THEME.red, `Invalid config: ${p.invalidReason}`));
      ui.out('');
      return;
    }
    let status;
    if (r.state === 'connected') {
      const count = r.res.models?.length || 0;
      const src = r.res.source === 'live' ? 'live' : r.res.source === 'cache' ? 'cached' : r.res.source === 'static' ? 'curated' : r.res.source;
      status = P.fg(THEME.green, `ready`) + P.fg(THEME.textDim, ` · ${r.sourceLabel} · ${count} model${count === 1 ? '' : 's'} (${src})`);
    } else if (r.state === 'offline') {
      status = P.fg(THEME.textDim, 'not running') + P.fg(THEME.textFaint, p.id === 'ollama' ? ' · start with: ollama serve' : ' · start the local server in LM Studio');
    } else {
      const need = p.needsAccountId ? `${p.envKeys?.[0] || 'API key'} + ${p.accountIdEnv || 'Account ID'}` : (p.envKeys && p.envKeys[0]) || 'API key';
      status = P.fg(THEME.textDim, 'not connected') + P.fg(THEME.textFaint, ` · uses ${need}`);
    }
    ui.out('    ' + status);
    if (r.res.error && r.state !== 'offline') ui.out('    ' + P.fg(THEME.yellow, `! ${r.res.error}`));
    for (const line of wraps(p.freeNote || '', width)) ui.out('    ' + P.fg(THEME.textDim, line));
    if (!connected) {
      const url = p.keysUrl ? ` · ${p.keysUrl}` : p.homepage ? ` · ${p.homepage}` : '';
      ui.out('    ' + P.fg(THEME.accent, p.local ? `http://localhost:${new URL(p.baseUrl).port || '80'}` : `lemurix login ${p.id}`) + P.fg(THEME.textFaint, url));
    } else if (p.keysUrl) {
      ui.out('    ' + P.fg(THEME.textFaint, `manage: ${p.keysUrl}`));
    }
    ui.out('');
  };

  const ready = rows.filter((r) => r.state === 'connected');
  const rest = rows.filter((r) => r.state !== 'connected');
  if (ready.length) {
    ui.out('  ' + P.fg(THEME.green, 'READY'));
    ui.out('');
    ready.forEach(draw);
  }
  if (rest.length) {
    ui.out('  ' + P.fg(THEME.textFaint, 'AVAILABLE TO CONNECT'));
    ui.out('');
    rest.forEach(draw);
  }
}
