// Shared helpers for the GitHub-Releases distribution channel: version
// comparison, per-platform asset naming, latest-release parsing and
// SHA256 verification. Used by `lemurix update`, the doctor update hint,
// and the installers' naming convention (install.sh / install.ps1 mirror
// assetFileName exactly — keep the three in sync).

import { createHash } from 'node:crypto';

export const RELEASE_REPO = 'Powscrate/lemurix';
export const RELEASES_LATEST_URL = `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${RELEASE_REPO}/releases`;
export const CHECKSUMS_FILE = 'SHA256SUMS';

/** Strip a leading "v" and surrounding whitespace from a version string. */
export function normalizeVersion(v) {
  return String(v ?? '').trim().replace(/^v/i, '');
}

/** Numeric triple comparison: -1 when a<b, 0 equal, 1 when a>b. Pre-release/build suffixes ignored. */
export function compareVersions(a, b) {
  const pa = normalizeVersion(a).split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = normalizeVersion(b).split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

// Platform/arch → asset suffix. Windows ARM64 deliberately maps to the
// x64 build: it runs correctly under Windows-on-ARM emulation, and there
// is no reliable free windows-11-arm CI runner to build a native one.
const PLATFORM_ASSETS = {
  linux: { x64: 'linux_x64', arm64: 'linux_arm64' },
  darwin: { x64: 'macos_x64', arm64: 'macos_arm64' },
  win32: { x64: 'windows_x64', arm64: 'windows_x64' },
};

/** Asset suffix for a platform/arch pair, or null when no build exists. */
export function assetSuffixFor(platform, arch) {
  return PLATFORM_ASSETS[String(platform || '')]?.[String(arch || '')] || null;
}

/**
 * Canonical release asset file name, e.g.
 * `lemurix_v0.4.0_linux_x64` / `lemurix_v0.4.0_windows_x64.exe`.
 * Returns null for unsupported platform/arch combinations.
 */
export function assetFileName(version, platform, arch) {
  const suffix = assetSuffixFor(platform, arch);
  if (!suffix) return null;
  const ext = platform === 'win32' ? '.exe' : '';
  return `lemurix_v${normalizeVersion(version)}_${suffix}${ext}`;
}

/**
 * Parse a GitHub "latest release" API payload into
 * { version, tag, url, assets: [{name, url, size}] }, or null when the
 * payload is unusable (missing tag / not an array of assets).
 */
export function parseLatestRelease(json) {
  if (!json || typeof json !== 'object') return null;
  const tag = typeof json.tag_name === 'string' ? json.tag_name.trim() : '';
  if (!tag) return null;
  const assets = (Array.isArray(json.assets) ? json.assets : [])
    .filter((a) => a && typeof a.name === 'string' && typeof a.browser_download_url === 'string')
    .map((a) => ({ name: a.name, url: a.browser_download_url, size: Number(a.size) || 0 }));
  return {
    version: normalizeVersion(tag),
    tag,
    url: typeof json.html_url === 'string' ? json.html_url : `${RELEASES_PAGE_URL}/tag/${tag}`,
    assets,
  };
}

/** Find the binary asset for this platform/arch inside a parsed release. */
export function findReleaseAsset(release, platform, arch) {
  if (!release) return null;
  const wanted = assetFileName(release.version, platform, arch);
  if (!wanted) return null;
  return release.assets.find((a) => a.name === wanted) || null;
}

/** Parse a SHA256SUMS file (`<hex>  <name>` lines) into a Map<name, hex>. */
export function parseChecksums(text) {
  const map = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m) map.set(m[2].trim(), m[1].toLowerCase());
  }
  return map;
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** True when `buffer` hashes to the value recorded for `fileName` in SHA256SUMS text. */
export function verifyAssetChecksum(buffer, sumsText, fileName) {
  const expected = parseChecksums(sumsText).get(fileName);
  if (!expected) return false;
  return sha256Hex(buffer) === expected;
}

/**
 * Fetch + parse the latest GitHub release. Returns null on HTTP errors or
 * unusable payloads; network failures throw (callers decide how to report).
 */
export async function fetchLatestRelease({ timeoutMs = 10_000, signal = null, fetchImpl = null } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timed out')), timeoutMs);
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const resp = await doFetch(RELEASES_LATEST_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'lemurix' },
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    return parseLatestRelease(await resp.json().catch(() => null));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}
