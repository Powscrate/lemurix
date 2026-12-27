import { loadConfig } from '../config.js';
import { getCredentials, providerConfigured } from '../auth.js';
import { getProvider, getProviders, resolveBaseUrl } from '../providers/registry.js';
import { fetchOpenRouterKeyInfo } from '../providers/client.js';
import { THEME } from '../ui/theme.js';
import { wraps } from '../ui/log.js';
import { CliError, withSpinner } from './util.js';

export function formatOpenRouterLimits(info) {
  const lines = [];
  lines.push(`Plan: ${info.isFreeTier ? 'Free tier (no credits purchased)' : 'Credits / paid account'}`);
  lines.push(`Usage: $${info.usage.toFixed(2)} total · $${info.usageDaily.toFixed(2)} today · $${info.usageWeekly.toFixed(2)} this week · $${info.usageMonthly.toFixed(2)} this month`);
  if (info.freeDaily) {
    const used = info.freeDaily.used;
    const limit = info.freeDaily.limit;
    const remaining = info.freeDaily.remaining != null ? info.freeDaily.remaining : limit != null ? Math.max(0, limit - used) : null;
    const reached = limit != null && remaining != null && remaining <= 0;
    lines.push(`Free model requests: ${used} / ${limit ?? '?'} used today · ${remaining ?? '?'} remaining${reached ? ' · LIMIT REACHED' : ''}`);
  } else {
    lines.push('Free model requests: no daily counter reported for this key');
  }
  if (info.limit != null) {
    lines.push(`Key spending limit: $${info.limit.toFixed(2)}${info.limitRemaining != null ? ` · $${info.limitRemaining.toFixed(2)} remaining` : ''}`);
  } else {
    lines.push('Key spending limit: none set');
  }
  if (info.rateLimit && info.rateLimit.requests != null && info.rateLimit.requests >= 0) {
    lines.push(`Rate limit: ${info.rateLimit.requests} requests / ${info.rateLimit.interval || 'interval'}`);
  }
  return lines;
}

export function openRouterLimitsWarning(info) {
  const fd = info?.freeDaily;
  if (!fd || fd.limit == null) return '';
  const remaining = fd.remaining != null ? fd.remaining : fd.limit - fd.used;
  if (remaining <= 0) {
    return `OpenRouter's free daily request cap is reached (${fd.used}/${fd.limit}). It resets daily — add credits to raise the cap, or connect another free provider (/login groq, cerebras, gemini, ...).`;
  }
  if (remaining <= 5) return `Only ${remaining} OpenRouter free request${remaining === 1 ? '' : 's'} left today (${fd.used}/${fd.limit} used). Consider connecting another free provider as backup.`;
  return '';
}

export async function cmdLimits(parsed, ui) {
  const { P } = ui;
  const config = loadConfig();
  const provider = getProvider('openrouter', config) || getProviders(config).find((p) => p.id === 'openrouter');
  if (!provider) throw new CliError('OpenRouter is disabled in your config.');
  const credentials = getCredentials(provider).filter((credential) => credential.key);
  if (!providerConfigured(provider) || !credentials.length) {
    throw new CliError('OpenRouter is not connected. Run `lemurix login openrouter` first.', 2);
  }

  const attempts = [];
  for (const credential of credentials) {
    try {
      const info = await withSpinner(ui, `Fetching OpenRouter limits for ${credential.label || credential.credentialId}`, () =>
        fetchOpenRouterKeyInfo(credential, { baseUrl: resolveBaseUrl(provider, credential) }),
      );
      attempts.push({ credential, info });
    } catch (err) {
      attempts.push({ credential, error: err });
    }
  }
  const successful = attempts.filter((attempt) => attempt.info);
  if (!successful.length) {
    const detail = attempts.map((attempt) => `${attempt.credential.label || attempt.credential.credentialId}: ${attempt.error?.message || 'unknown error'}`).join('; ');
    throw new CliError(`Could not fetch OpenRouter limits: ${detail}`);
  }

  if (parsed.flags.json) {
    if (attempts.length === 1 && attempts[0].info) {
      const { credential, info } = attempts[0];
      ui.out(JSON.stringify({ provider: 'openrouter', credential: { id: credential.credentialId, label: credential.label }, ...info }, null, 2));
    } else {
      ui.out(
        JSON.stringify(
          {
            provider: 'openrouter',
            credentials: attempts.map((attempt) => ({
              credential: { id: attempt.credential.credentialId, label: attempt.credential.label },
              ...(attempt.info ? attempt.info : { error: attempt.error?.message || 'unknown error' }),
            })),
          },
          null,
          2,
        ),
      );
    }
    return;
  }

  ui.out('');
  ui.out('  ' + ui.gradient('OpenRouter limits', { span: 20 }) + P.fg(THEME.textFaint, '  ·  live from /api/v1/key'));
  ui.out('');
  for (const attempt of attempts) {
    const name = attempt.credential.label || attempt.credential.credentialId;
    if (!attempt.info) {
      ui.out('  ' + P.fg(THEME.yellow, `! ${name}: ${attempt.error?.message || 'could not fetch limits'}`));
      continue;
    }
    if (attempts.length > 1) ui.out('  ' + P.fg(THEME.text, `${name} (${attempt.credential.credentialId})`));
    for (const line of formatOpenRouterLimits(attempt.info)) {
      const idx = line.indexOf(':');
      const label = idx > 0 ? line.slice(0, idx + 1) : '';
      const value = idx > 0 ? line.slice(idx + 1) : line;
      const reached = /LIMIT REACHED/.test(line);
      for (const row of wraps((label ? P.fg(THEME.textDim, label) : '') + P.fg(reached ? THEME.yellow : THEME.text, value), Math.min(ui.width() - 4, 100))) {
        ui.out('  ' + row);
      }
    }
    const warning = openRouterLimitsWarning(attempt.info);
    if (warning) {
      ui.out('');
      for (const row of wraps(P.fg(THEME.yellow, warning), Math.min(ui.width() - 4, 100))) ui.out('  ' + P.fg(THEME.yellow, '! ') + row);
    }
    ui.out('');
  }
  ui.out('  ' + P.fg(THEME.textFaint, 'Only OpenRouter exposes live quota info via API; other providers show usage in their dashboards.'));
  ui.out('');
}
