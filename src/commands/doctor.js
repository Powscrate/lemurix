import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { VERSION } from '../version.js';
import { loadConfig } from '../config.js';
import { authFilePermissions, getCredential, getCredentials, providerConfigured, recordCredentialFailure, recordCredentialSuccess } from '../auth.js';
import { configDir, configFile, dataDir, sessionsDir } from '../paths.js';
import { scrubEnv, URL_WITH_PASSWORD_RE } from '../tools/shell.js';
import { instructionFingerprint } from '../agent/prompt.js';
import { getProviders } from '../providers/registry.js';
import { validateCredential, streamChat } from '../providers/client.js';
import { getCatalog } from '../providers/catalog.js';
import { recordModelSuccess, recordModelFailure } from '../health.js';
import { truncate } from '../util/misc.js';
import { THEME } from '../ui/theme.js';
import { wraps } from '../ui/log.js';

const ICONS = { ok: '✓', warn: '!', fail: '✗', info: '○' };


function loadConfigQuiet() {
  try { return loadConfig(); } catch { return null; }
}

function addSecurityChecks(add, { env, cwd, config }) {
  const scrubbed = scrubEnv(env);
  const removed = Object.keys(env || {}).filter((k) => !(k in scrubbed));
  if (removed.length) {
    add('Shell env scrubbing', 'ok', `${removed.length} credential-shaped variable${removed.length === 1 ? '' : 's'} hidden from agent commands: ${removed.slice(0, 6).join(', ')}${removed.length > 6 ? ` +${removed.length - 6} more` : ''}`, 'Names only — values are never shown. Inline a token in the command itself if a task needs one.');
  } else {
    add('Shell env scrubbing', 'ok', 'no credential-shaped variables found in this environment');
  }
  const urlNames = Object.keys(env || {}).filter((k) => URL_WITH_PASSWORD_RE.test(String(env[k] ?? '')));
  if (urlNames.length) {
    add('Credential URLs in env', 'warn', `${urlNames.slice(0, 6).join(', ')} embed${urlNames.length === 1 ? 's' : ''} a password — scrubbed from agent shell commands`, 'Rename or split the credential out if the agent needs unprivileged access.');
  } else {
    add('Credential URLs in env', 'ok', 'no credential-bearing URLs found');
  }
  try {
    const dir = sessionsDir();
    if (fs.existsSync(dir)) {
      const st = fs.statSync(dir);
      const mode = (st.mode & 0o777).toString(8).padStart(3, '0');
      const secure = (st.mode & 0o077) === 0;
      add('Session storage', secure ? 'ok' : 'warn', `${dir} (mode ${mode})`, secure ? '' : 'Sessions hold transcripts; chmod 700 the sessions directory.');
    } else {
      add('Session storage', 'info', 'no sessions directory yet (created on first session)');
    }
  } catch (err) {
    add('Session storage', 'warn', `could not inspect ${sessionsDir()}: ${err.message}`);
  }
  try {
    const file = configFile();
    if (fs.existsSync(file)) {
      const st = fs.statSync(file);
      const mode = (st.mode & 0o777).toString(8).padStart(3, '0');
      const secure = (st.mode & 0o077) === 0;
      add('Config permissions', secure ? 'ok' : 'warn', `${file} (mode ${mode})`, secure ? '' : 'chmod 600 config.json if it ever holds secrets.');
    }
  } catch { /* best effort */ }
  add('Transcript redaction', 'ok', 'credential-shaped strings are masked in saved sessions and /export output');
  try {
    const trust = instructionFingerprint(cwd);
    if (!trust.fingerprint) {
      add('Project instructions', 'info', 'no LEMURIX.md / AGENTS.md in this workspace');
    } else {
      const recorded = config?.ui?.instructionTrust?.[cwd];
      if (recorded === trust.fingerprint) {
        add('Project instructions', 'ok', `${trust.files.join(', ')} trusted (fingerprint ${trust.fingerprint})`);
      } else if (recorded === `blocked:${trust.fingerprint}`) {
        add('Project instructions', 'warn', `${trust.files.join(', ')} REJECTED — held back from the agent prompt`, 'Approve any time with /trust approve in the TUI.');
      } else {
        add('Project instructions', 'warn', `${trust.files.join(', ')} not yet approved — held back from the agent prompt`, 'Review with /prime; approve with /trust approve in the TUI.');
      }
    }
  } catch (err) {
    add('Project instructions', 'warn', `could not inspect instruction files: ${err.message}`);
  }
}

/** Pure security-posture checks (also used by `lemurix doctor --security`). */
export function buildSecurityChecks({ env = process.env, cwd = process.cwd(), config = null } = {}) {
  const checks = [];
  addSecurityChecks((name, status, detail, hint = '') => checks.push({ name, status, detail, hint, group: 'security' }), { env, cwd, config });
  return checks;
}

export async function runChecks({ deep = false, securityOnly = false } = {}) {
  const checks = [];
  const add = (name, status, detail, hint = '', group = 'system') => checks.push({ name, status, detail, hint, group });

  if (securityOnly) {
    addSecurityChecks(add, { env: process.env, cwd: process.cwd(), config: loadConfigQuiet() });
    return { checks, ok: !checks.some((c) => c.status === 'fail') };
  }

  // Node version
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 20) add('Node.js', 'ok', `v${process.versions.node}`);
  else add('Node.js', 'fail', `v${process.versions.node} is too old`, 'Lemurix needs Node.js 20 or newer.');
  add('Lemurix', 'ok', `v${VERSION}`, '', 'system');
  // Update hint: compare against the npm registry latest (read-only; never installs).
  try {
    const resp = await fetch('https://registry.npmjs.org/lemurix/latest', { signal: AbortSignal.timeout(4000) });
    if (resp.ok) {
      const body = await resp.json().catch(() => null);
      const latest = body && typeof body.version === 'string' ? body.version : '';
      const cmp = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); } return 0; };
      if (latest && cmp(latest, VERSION) > 0) add('Lemurix update', 'warn', `v${latest} is available (you have v${VERSION})`, 'Run: npm install -g lemurix');
      else if (latest) add('Lemurix update', 'ok', `up to date (v${VERSION})`);
    }
  } catch { /* offline — skip the hint silently */ }

  // Config
  let config = null;
  try {
    config = loadConfig();
    if (fs.existsSync(configFile())) add('Config', 'ok', configFile());
    else add('Config', 'ok', `using defaults (no ${configFile()} yet)`, 'Run `lemurix config set model auto` to create one, or just start using Lemurix.');
  } catch (err) {
    add('Config', 'fail', err.message, 'Fix the JSON in config.json or delete it to use defaults.');
  }
  try {
    fs.accessSync(configDir(), fs.constants.W_OK);
    add('Config dir', 'ok', `${configDir()} (writable)`);
  } catch {
    fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
    add('Config dir', 'warn', `${configDir()} did not exist (created now)`);
  }
  try {
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    fs.accessSync(dataDir(), fs.constants.W_OK);
    add('Data dir', 'ok', `${dataDir()} (sessions)`);
  } catch (err) {
    add('Data dir', 'fail', `Cannot write ${dataDir()}: ${err.message}`, 'Check folder permissions.');
  }

  // Auth file permissions
  const perms = authFilePermissions();
  if (!perms.exists) add('Credentials', 'info', 'no auth.json yet (no stored keys)', 'Log in with `lemurix login <provider>`.');
  else if (perms.secure) add('Credentials', 'ok', `auth.json permissions ${perms.mode}`);
  else add('Credentials', 'warn', `auth.json is readable by others (mode ${perms.mode})`, `Run: chmod 600 ${configFile().replace(/config\.json$/, 'auth.json')}`);

  // External tools
  const bash = fs.existsSync('/bin/bash') ? '/bin/bash' : process.env.SHELL || '';
  if (bash) add('Shell', 'ok', bash);
  else add('Shell', 'warn', 'no bash found; run_command falls back to /bin/sh');
  const git = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 2000 });
  if (git.status === 0) add('Git', 'ok', git.stdout.trim());
  else add('Git', 'info', 'not found (optional)', 'Agents can still edit files, but git workflows need git installed.');
  const which = spawnSync('which', ['lemurix'], { encoding: 'utf8', timeout: 1000 });
  if (which.status === 0) add('CLI on PATH', 'ok', which.stdout.trim());
  else add('CLI on PATH', 'warn', '`lemurix` is not on your PATH', 'Link it: npm link  (or add the project bin/ folder to PATH).');

  // Providers
  if (config) {
    const providers = getProviders(config).filter((p) => !p.invalid);
    // --deep also sends a tiny real chat request per connected provider and
    // records the result in the model health cache.
    const deepCatalog = deep ? await getCatalog(config, { refresh: false }) : null;
    const results = await Promise.all(
      providers.map(async (provider) => {
        let credential = getCredential(provider);
        const configured = providerConfigured(provider);
        const base = { provider: provider.id };
        if (provider.local) {
          const v = await validateCredential(provider, credential, { timeoutMs: 3500 });
          if (v.ok) return { ...base, status: 'ok', detail: `local server reachable · ${v.modelCount} model${v.modelCount === 1 ? '' : 's'}${providerConfigured(provider) ? '' : ''}` };
          return { ...base, status: 'info', detail: `not running at ${provider.baseUrl.replace(/\/v1$/, '')} (optional)`, hint: provider.startHint || 'Start the local server.' };
        }
        if (provider.requiresKey && !configured) {
          return { ...base, status: 'info', detail: `not connected · ${provider.tierLabel}${provider.keysUrl ? ' · ' + provider.keysUrl : ''}`, hint: `Connect with \`lemurix login ${provider.id}\`.` };
        }
        // Validate every stored/env key so a bad key hiding behind a good
        // one (or vice versa) is visible. Labels only — never key material.
        const credentials = getCredentials(provider);
        const keyLabel = (c) => (c.envVar ? `env ${c.envVar}` : c.keyCount > 1 ? `key ${c.keyIndex}${c.label ? ` (${c.label})` : ''}` : 'stored key');
        const keyResults = [];
        for (const cred of credentials) {
          const rv = await validateCredential(provider, cred, { timeoutMs: 10_000 });
          if (rv.ok) recordCredentialSuccess(provider, cred);
          else if (rv.code === 'auth_error' || rv.code === 'rate_limited') recordCredentialFailure(provider, cred, { code: rv.code });
          keyResults.push({ cred, v: rv });
        }
        const okResults = keyResults.filter((r) => r.v.ok);
        const first = okResults[0] || keyResults[0];
        const v = first?.v || { ok: false, code: 'config_error', error: 'no usable key' };
        credential = first?.cred || credential;
        const multi = credentials.length > 1;
        const src = multi ? `${keyLabel(credential)} (${okResults.length}/${credentials.length} keys valid)` : keyLabel(credential);
        const keyFailures = keyResults
          .filter((r) => !r.v.ok)
          .map((r) => `${keyLabel(r.cred)}: ${truncate(String(r.v.error || r.v.code || 'failed'), 80)}`)
          .join('; ');
        const okStatus = okResults.length === keyResults.length ? 'ok' : 'warn';
        const badKeysHint = multi && keyFailures ? `Bad keys: ${keyFailures}. Manage them with \`lemurix keys ${provider.id}\`.` : '';
        if (v.ok) {
          const apiNote = provider.id === 'mistral' ? ' · API usage needs credits/plan' : '';
          const baseDetail = `connected via ${src} · ${v.modelCount} model${v.modelCount === 1 ? '' : 's'} · ${Math.round(v.latencyMs)}ms${apiNote}`;
          if (!deep) return { ...base, status: okStatus, detail: baseDetail, hint: badKeysHint || undefined };
          // Deep probe: one tiny real chat completion using the configured
          // model (when it belongs to this provider) or the recommended model.
          const models = deepCatalog?.byProvider?.[provider.id]?.models || [];
          let pickId = null;
          if (config.model && config.model !== 'auto' && config.model.startsWith(`${provider.id}/`)) pickId = config.model.slice(provider.id.length + 1);
          if (!pickId) pickId = (models.find((m) => m.recommended) || models[0])?.id || null;
          if (!pickId) return { ...base, status: okStatus, detail: `${baseDetail} · deep chat skipped (no model in catalog)`, hint: badKeysHint || undefined };
          const spec = `${provider.id}/${pickId}`;
          const t0 = Date.now();
          try {
            await streamChat({
              provider,
              credential,
              model: pickId,
              messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
              maxTokens: 16,
              temperature: 0,
              connectTimeoutMs: 15_000,
            });
            const ms = Date.now() - t0;
            recordModelSuccess(spec, { latencyMs: ms });
            recordCredentialSuccess(provider, credential);
            return { ...base, status: okStatus, detail: `${baseDetail} · deep chat OK (${pickId}, ${ms}ms)`, hint: badKeysHint || undefined };
          } catch (err) {
            recordModelFailure(spec, err);
            recordCredentialFailure(provider, credential, err);
            const reason = truncate(err?.message || String(err), 150);
            const status = ['rate_limited', 'tier_not_allowed', 'payment_required', 'oauth_timeout'].includes(err?.code) ? 'warn' : 'fail';
            return {
              ...base,
              status,
              detail: `${baseDetail} · deep chat failed (${pickId}): ${reason}`,
              hint:
                err?.code === 'payment_required'
                  ? provider.id === 'mistral'
                    ? 'The key is valid but Mistral Free mode has no API budget. Add credits/plan or use a free provider.'
                    : 'Add credits with this provider or rely on another free provider.'
                  : err?.code === 'rate_limited'
                    ? 'Rate-limited right now — Lemurix will use another model/provider. Try again later.'
                    : 'Check the model list with `lemurix models --provider ' + provider.id + '` or pick another model.',
            };
          }
        }
        if (v.code === 'auth_error' || v.code === 'config_error') {
          return { ...base, status: 'fail', detail: `${src}: ${v.error}`, hint: `Update the key with \`lemurix login ${provider.id}\`${provider.keysUrl ? ' (' + provider.keysUrl + ')' : ''}.` };
        }
        if (v.code === 'payment_required') {
          return { ...base, status: 'warn', detail: `${src}: key works, but the account needs API credits (HTTP 402)`, hint: provider.id === 'mistral' ? 'Mistral Free mode does not include API usage; add credits or use another provider.' : 'Add credits or use another provider.' };
        }
        if (v.code === 'rate_limited') return { ...base, status: 'warn', detail: `${src}: key works but is rate-limited right now`, hint: 'Try again shortly or rely on failover to another provider.' };
        return { ...base, status: 'warn', detail: `${src}: ${v.error}`, hint: `Check your network, or run \`lemurix login ${provider.id}\` to re-enter the key.` };
      }),
    );
    for (const r of results) {
      const provider = providers.find((p) => p.id === r.provider);
      add(provider.name, r.status, r.detail, r.hint || '', 'providers');
    }
  }
  return { checks, ok: !checks.some((c) => c.status === 'fail') };
}

export function statusIcon(ui, status, P = ui.P) {
  const sym = ICONS[status] || '·';
  const color = status === 'ok' ? THEME.green : status === 'warn' ? THEME.yellow : status === 'fail' ? THEME.red : THEME.textFaint;
  return P.fg(color, sym);
}

export async function cmdDoctor(parsed, ui) {
  const { P } = ui;
  const deep = Boolean(parsed.flags.deep);
  const securityOnly = Boolean(parsed.flags.security);
  const { checks, ok } = await runChecks({ deep, securityOnly });
  if (parsed.flags.json) {
    ui.out(JSON.stringify({ ok, deep, security: securityOnly, checks }, null, 2));
    if (!ok) process.exitCode = 1;
    return;
  }
  ui.out('');
  ui.out('  ' + ui.gradient('Doctor', { span: 12 }) + P.fg(THEME.textFaint, `  ·  Lemurix v${VERSION} · Node ${process.versions.node} · ${process.platform}${deep ? ' · deep probes' : ''}${securityOnly ? ' · security audit' : ''}`));
  ui.out('');

  const groups = [
    ['system', 'System'],
    ['providers', 'Providers'],
    ['security', 'Security'],
  ];
  const width = Math.min(ui.width() - 6, 94);
  for (const [key, label] of groups) {
    const list = checks.filter((c) => c.group === key);
    if (!list.length) continue;
    ui.out('  ' + P.fg(THEME.textFaint, label.toUpperCase()));
    for (const c of list) {
      const prefix = `  ${statusIcon(ui, c.status)} ${P.fg(THEME.text, c.name.padEnd(20))} `;
      const detailRows = wraps(P.fg(THEME.textDim, c.detail), Math.max(40, width - 24));
      detailRows.forEach((row, idx) => ui.out((idx === 0 ? prefix : ' '.repeat(25)) + row));
      if (c.hint) {
        for (const line of wraps(c.hint, width - 4)) ui.out(`      ${P.fg(THEME.textFaint, '→ ' + line)}`);
      }
    }
    ui.out('');
  }
  const count = (s) => checks.filter((c) => c.status === s).length;
  const summary = [
    P.fg(THEME.green, `${count('ok')} ok`),
    P.fg(THEME.yellow, `${count('warn')} warning${count('warn') === 1 ? '' : 's'}`),
    P.fg(THEME.red, `${count('fail')} failed`),
    P.fg(THEME.textFaint, `${count('info')} info`),
  ].join(P.fg(THEME.textFaint, ' · '));
  ui.out('  ' + summary);
  if (!ok) ui.out('  ' + P.fg(THEME.yellow, 'Fix the failed checks above and run `lemurix doctor` again.'));
  ui.out('');
  if (!ok) process.exitCode = 1;
}
