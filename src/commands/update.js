// `lemurix update [--check]` — self-update from GitHub Releases.
// Detects the latest release, compares versions, then (for the standalone
// SEA binary) downloads the platform asset + SHA256SUMS, verifies the
// checksum, and only then swaps the running executable. When running
// from source (plain `node bin/lemurix.js`) it explains how to update
// instead of touching files. Network failures never corrupt anything:
// all downloads land in memory/temp first and the swap is a rename.

import fs from 'node:fs';
import path from 'node:path';
import { VERSION } from '../version.js';
import {
  RELEASES_PAGE_URL,
  CHECKSUMS_FILE,
  compareVersions,
  fetchLatestRelease,
  findReleaseAsset,
  verifyAssetChecksum,
} from '../util/release.js';

async function isSeaBinary() {
  try {
    const sea = await import('node:sea');
    return typeof sea?.isSea === 'function' ? sea.isSea() : false;
  } catch {
    return false;
  }
}

async function download(url, label) {
  const resp = await fetch(url, { headers: { 'User-Agent': 'lemurix' }, signal: AbortSignal.timeout(120_000) });
  if (!resp.ok) throw new Error(`download of ${label} failed (HTTP ${resp.status})`);
  return Buffer.from(await resp.arrayBuffer());
}

function swapExecutable(tmpPath, exePath) {
  if (process.platform === 'win32') {
    // Windows cannot overwrite a running .exe: rename it aside first.
    const oldPath = `${exePath}.old`;
    try { fs.rmSync(oldPath, { force: true }); } catch { /* stale .old from a previous update */ }
    fs.renameSync(exePath, oldPath);
    try {
      fs.renameSync(tmpPath, exePath);
    } catch (err) {
      try { fs.renameSync(oldPath, exePath); } catch { /* best effort restore */ }
      throw err;
    }
    try { fs.rmSync(oldPath, { force: true }); } catch { /* still running from it — next update cleans up */ }
    return;
  }
  // POSIX: rename over the running binary is atomic; the current process
  // keeps executing the old inode, new invocations get the new binary.
  fs.renameSync(tmpPath, exePath);
}

export async function cmdUpdate(parsed, ui) {
  const out = ui?.out ? (t) => ui.out(t) : (t) => console.log(t);
  const checkOnly = Boolean(parsed?.flags?.check);

  let release;
  try {
    release = await fetchLatestRelease({ timeoutMs: 15_000 });
  } catch (err) {
    out(`Could not check for updates (network error: ${err?.message || err}).`);
    out(`Releases: ${RELEASES_PAGE_URL}`);
    process.exitCode = 1;
    return;
  }
  if (!release) {
    out('No published releases found yet.');
    out(`Releases: ${RELEASES_PAGE_URL}`);
    process.exitCode = 1;
    return;
  }

  if (compareVersions(release.version, VERSION) <= 0) {
    out(`Lemurix v${VERSION} is up to date (latest release: v${release.version}).`);
    return;
  }

  out(`Lemurix v${release.version} is available (you have v${VERSION}).`);
  out(`Release notes: ${release.url}`);
  if (checkOnly) return;

  if (!(await isSeaBinary())) {
    out('');
    out('You are running Lemurix from source, so it cannot self-update in place. To upgrade:');
    out('  git pull                                  # if you cloned the repo');
    out('  curl -fsSL https://raw.githubusercontent.com/Powscrate/lemurix/main/install.sh | bash');
    return;
  }

  const asset = findReleaseAsset(release, process.platform, process.arch);
  if (!asset) {
    out(`No prebuilt binary for ${process.platform}/${process.arch} in v${release.version} yet.`);
    out(`Download one manually (or the source archive): ${release.url}`);
    process.exitCode = 1;
    return;
  }
  const sums = release.assets.find((a) => a.name === CHECKSUMS_FILE);
  if (!sums) {
    out(`Release v${release.version} has no ${CHECKSUMS_FILE} file — refusing to install unverified binaries.`);
    process.exitCode = 1;
    return;
  }

  out(`Downloading ${asset.name} (${(asset.size / 1024 / 1024).toFixed(1)} MiB) + ${CHECKSUMS_FILE}…`);
  let binary;
  let sumsText;
  try {
    [binary, sumsText] = await Promise.all([
      download(asset.url, asset.name),
      download(sums.url, CHECKSUMS_FILE).then((b) => b.toString('utf8')),
    ]);
  } catch (err) {
    out(`Update aborted: ${err?.message || err}. Your current binary is untouched.`);
    process.exitCode = 1;
    return;
  }

  if (!verifyAssetChecksum(binary, sumsText, asset.name)) {
    out('Update aborted: SHA256 checksum mismatch — refusing to install a corrupted or tampered download.');
    out('Your current binary is untouched. Try again later, or report it if it persists.');
    process.exitCode = 1;
    return;
  }
  out('Checksum verified.');

  const exePath = process.execPath;
  const tmpPath = path.join(path.dirname(exePath), `.${path.basename(exePath)}.update-${process.pid}`);
  try {
    fs.writeFileSync(tmpPath, binary, { mode: 0o755 });
    swapExecutable(tmpPath, exePath);
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    out(`Update failed while installing: ${err?.message || err}.`);
    process.exitCode = 1;
    return;
  }

  out(`Updated to Lemurix v${release.version}.`);
  out('By the way: you can pin a specific version any time with the install script (see the README).');
}
