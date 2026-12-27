import { loadConfig } from '../config.js';
import { getProviders, isFreeModel } from '../providers/registry.js';
import { getCatalog } from '../providers/catalog.js';
import { getCredentials } from '../auth.js';
import { THEME, modelBadge, providerColor, tierColor } from '../ui/theme.js';
import { wraps } from '../ui/log.js';
import { CliError, findProvider, formatContext, parseLimit, withSpinner } from './util.js';

export function describeSource(res) {
  if (res.source === 'live') return 'live catalog';
  if (res.source === 'cache') return res.stale ? 'cached (refresh failed)' : 'cached';
  if (res.source === 'offline') return 'not reachable';
  return 'curated list';
}

export function modelLine(ui, provider, model, cols, { dim = false } = {}) {
  const { P } = ui;
  const badge = modelBadge(provider, model);
  const idPlain = model.id.length > cols.idW ? model.id.slice(0, cols.idW - 1) + '…' : model.id.padEnd(cols.idW);
  const idStyled = model.recommended ? P.fg(dim ? THEME.textDim : THEME.accent, idPlain, { bold: !dim }) : P.fg(dim ? THEME.textFaint : THEME.text, idPlain);
  const star = model.recommended ? P.fg(THEME.accent, '★') : ' ';
  const badgePlain = badge.text.padEnd(cols.badgeW);
  const badgeStyled = P.fg(dim ? THEME.textFaint : badge.color, badgePlain);
  const ctxPlain = formatContext(model.context).padStart(cols.ctxW);
  const ctxStyled = P.fg(THEME.textFaint, ctxPlain);
  const used = 2 + cols.idW + 2 + cols.badgeW + 2 + cols.ctxW + 2;
  const labelMax = Math.max(12, ui.width() - used);
  const tags = (model.tags || []).filter((t) => t !== 'local' || provider.tier !== 'local').slice(0, 3);
  let label = model.name + (tags.length ? ` · ${tags.join(', ')}` : '');
  if (label.length > labelMax) label = label.slice(0, labelMax - 1) + '…';
  const labelStyled = P.fg(dim ? THEME.textFaint : THEME.text, model.name) + (tags.length && model.name.length + 4 < labelMax ? P.fg(THEME.textFaint, label.slice(model.name.length)) : '');
  return `  ${star} ${idStyled}  ${badgeStyled}  ${ctxStyled}  ${labelStyled}`;
}

export function computeModelCols(models) {
  return {
    idW: Math.min(36, Math.max(18, ...models.map((m) => m.id.length))),
    badgeW: 9,
    ctxW: 8,
  };
}

export async function cmdModels(parsed, ui) {
  const { P } = ui;
  const config = loadConfig();
  const flags = parsed.flags;
  const all = Boolean(flags.all);
  const freeOnly = Boolean(flags.free);
  const limit = parseLimit(flags.limit, 40);
  const refresh = Boolean(flags.refresh);
  const filter = flags.provider ? String(flags.provider) : null;
  const allProviders = getProviders(config);

  let providers = allProviders;
  if (filter) {
    const found = findProvider(allProviders, filter);
    if (!found) throw new CliError(`Unknown provider "${filter}". Try: ${allProviders.map((p) => p.id).join(', ')}`);
    providers = [found];
  }

  let catalog;
  try {
    catalog = await withSpinner(ui, 'Refreshing model catalogs', () => getCatalog(config, { refresh, providerIds: providers.map((p) => p.id) }));
  } catch (err) {
    throw new CliError(`Could not load models: ${err.message}`);
  }
  const byId = new Map(providers.map((p) => [p.id, p]));

  // --free keeps only models marked genuinely free (or local) across all providers.
  if (freeOnly) {
    for (const p of providers) {
      const res = catalog.byProvider[p.id];
      if (!res) continue;
      const freeModels = (res.models || []).filter((m) => isFreeModel(p, m));
      catalog.byProvider[p.id] = { ...res, models: freeModels };
    }
  }

  const connected = [];
  const unavailable = [];
  for (const p of providers) {
    const res = catalog.byProvider[p.id];
    if (!res) continue;
    if (freeOnly && !res.models.length) continue;
    const isConnected = res.configured && res.source !== 'offline' && res.models.length > 0;
    if (isConnected) connected.push({ provider: p, res });
    else unavailable.push({ provider: p, res });
  }

  if (flags.json) {
    const entries = [];
    const push = (p, res, models) => {
      for (const m of models) {
        entries.push({
          provider: p.id,
          providerName: p.name,
          tier: p.tier,
          tierLabel: p.tierLabel,
          configured: res.configured,
          source: res.source,
          recommended: Boolean(m.recommended),
          free: m.free,
          id: m.id,
          name: m.name,
          context: m.context,
          tags: m.tags || [],
          note: m.note || '',
        });
      }
    };
    for (const { provider, res } of connected) push(provider, res, limit ? res.models.slice(0, limit) : res.models);
    if (all || filter) for (const { provider, res } of unavailable) push(provider, res, limit ? res.models.slice(0, limit) : res.models);
    ui.out(JSON.stringify(entries, null, 2));
    return;
  }

  ui.out('');
  ui.out('  ' + ui.gradient('Models', { span: 12 }) + P.fg(THEME.textFaint, `  ·  ${freeOnly ? 'free models only · ' : ''}auto tries each connected provider in this order:`));
  const order = (config.autoOrder || []).filter((id) => byId.has(id) || !filter);
  const orderLine = order.map((id) => {
    const p = providers.find((x) => x.id === id) || allProviders.find((x) => x.id === id);
    const isOn = p && (connected.some((c) => c.provider.id === id) || (catalog.byProvider[id]?.configured && catalog.byProvider[id]?.source !== 'offline'));
    return isOn ? P.fg(providerColor(id), id) : P.fg(THEME.textFaint, id);
  });
  for (const line of wraps(orderLine.join(P.fg(THEME.textFaint, ' → ')), ui.width() - 4)) ui.out('  ' + line);
  ui.out('');

  if (freeOnly && !connected.length && !unavailable.length) {
    ui.out('  ' + P.fg(THEME.yellow, `No free models found${filter ? ' for that provider' : ''}.`));
    ui.out('  ' + P.fg(THEME.textDim, 'Connect a free-API provider (OpenRouter, Groq, Gemini, …) or check `lemurix providers`.'));
    ui.out('');
    return;
  }

  if (connected.length) {
    ui.out('  ' + P.fg(THEME.green, ui.glyphs.bullet) + ' ' + P.fg(THEME.text, 'Connected'));
    for (const { provider, res } of connected) {
      const shown = limit ? res.models.slice(0, limit) : res.models;
      const cols = computeModelCols(shown);
      ui.out('');
      const keyCount = getCredentials(provider).length;
      const keyNote = keyCount > 1 ? ` · ${keyCount} keys (auto-rotates)` : '';
      ui.out(
        `  ${P.fg(providerColor(provider.id), ui.glyphs.brand)} ${P.fg(providerColor(provider.id), provider.name, { bold: true })} ${P.fg(THEME.textFaint, '·')} ${P.fg(tierColor(provider.tier), provider.tierLabel)} ${P.fg(THEME.textFaint, '·')} ${P.fg(THEME.textDim, `${res.models.length} model${res.models.length === 1 ? '' : 's'}, ${describeSource(res)}${keyNote}`)}`,
      );
      if (res.error) ui.out('    ' + P.fg(THEME.yellow, `! ${res.error}`));
      for (const m of shown) ui.out(modelLine(ui, provider, m, cols));
      if (shown.length < res.models.length) {
        ui.out('    ' + P.fg(THEME.textFaint, `… and ${res.models.length - shown.length} more — use --limit 0 to show everything`));
      }
    }
    ui.out('');
  } else if (!filter) {
    ui.out('  ' + P.fg(THEME.yellow, 'No providers are connected yet.'));
    ui.out('  ' + P.fg(THEME.textDim, 'Connect a free provider to get started: ') + P.fg(THEME.accent, 'lemurix login openrouter'));
    ui.out('');
  }

  if ((unavailable.length && !filter) || (filter && unavailable.length)) {
    if (!filter) {
      ui.out('  ' + P.fg(THEME.textFaint, ui.glyphs.circle) + ' ' + P.fg(THEME.text, all ? 'Not connected' : 'Not connected') + P.fg(THEME.textFaint, all ? '' : '  —  lemurix models --all to preview their models'));
      for (const { provider, res } of unavailable) {
        const keyVar = provider.envKeys?.[0];
        const offline = provider.local;
        const dot = P.fg(THEME.textFaint, ui.glyphs.circle);
        const name = P.fg(THEME.textDim, provider.id.padEnd(11));
        const tierLabel = P.fg(tierColor(provider.tier), provider.tierLabel);
        let extra;
        if (offline) {
          extra = P.fg(THEME.textFaint, res.source === 'offline' ? `not reachable at ${provider.baseUrl.replace(/\/v1$/, '')} — start it to use local models` : 'no models loaded');
        } else if (res.configured && res.models.length) {
          extra = P.fg(THEME.yellow, res.error ? `setup issue: ${res.error}` : 'no models available');
        } else {
          const need = provider.needsAccountId ? `${keyVar || 'API key'} + ${provider.accountIdEnv || 'Account ID'}` : keyVar || 'custom endpoint';
          extra = P.fg(THEME.textFaint, `key: ${need}`);
        }
        const hint = offline ? P.fg(THEME.textFaint, provider.id === 'ollama' ? 'https://ollama.com' : provider.homepage || '') : P.fg(THEME.textFaint, `→ lemurix login ${provider.id}${provider.keysUrl ? '  ·  ' + provider.keysUrl : ''}`);
        ui.out(`  ${dot} ${name} ${tierLabel}  ${extra}`);
        ui.out(`    ${' '.repeat(11)} ${hint}`);
        if (all) {
          const shown = limit ? res.models.slice(0, limit) : res.models;
          const cols = computeModelCols(shown);
          for (const m of shown) ui.out(modelLine(ui, provider, m, cols, { dim: true }));
          if (shown.length < res.models.length) ui.out('    ' + P.fg(THEME.textFaint, `… and ${res.models.length - shown.length} more`));
        }
      }
      ui.out('');
    } else {
      for (const { provider, res } of unavailable) {
        const shown = limit ? res.models.slice(0, limit) : res.models;
        const cols = computeModelCols(shown);
        let notice;
        if (!res.configured && (res.source === 'live' || res.source === 'cache')) {
          notice = `${provider.name} is not connected — showing ${res.models.length} free model${res.models.length === 1 ? '' : 's'} from its ${res.source === 'live' ? 'live' : 'cached'} catalog. ${res.error ? '(' + res.error + ')' : ''}`.trim();
        } else if (!res.configured) {
          notice = `${provider.name} is not connected — showing its curated models as a preview.`;
        } else {
          notice = res.error || `${provider.name} has no models available right now.`;
        }
        ui.out('  ' + P.fg(THEME.yellow, notice));
        if (!res.configured) {
          if (provider.keysUrl) ui.out('  ' + P.fg(THEME.textFaint, 'Get a key: ') + P.fg(THEME.blue, provider.keysUrl) + P.fg(THEME.textFaint, `  ·  then: lemurix login ${provider.id}`));
          if (provider.local) ui.out('  ' + P.fg(THEME.textFaint, 'Start the local server, then run ') + P.fg(THEME.accent, `lemurix login ${provider.id}`) + P.fg(THEME.textFaint, ' to check it.'));
        }
        ui.out('');
        for (const m of shown) ui.out(modelLine(ui, provider, m, cols, { dim: true }));
        if (shown.length < res.models.length) ui.out('    ' + P.fg(THEME.textFaint, `… and ${res.models.length - shown.length} more — use --limit 0 to show everything`));
        if (!shown.length) ui.out('    ' + P.fg(THEME.textFaint, provider.local ? `Not reachable at ${provider.baseUrl.replace(/\/v1$/, '')}.` : 'No live models found; connect to refresh.'));
        ui.out('');
      }
    }
  }

  ui.out('  ' + P.fg(THEME.textFaint, '★ recommended  ·  FREE = no-cost model/tier  ·  LIVE = listed by the provider, eligibility varies'));
  ui.out('');
}
