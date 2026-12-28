#!/usr/bin/env node
// Build a single-file Lemurix executable (Node SEA — Single Executable
// Application) for the current platform/architecture:
//   1. esbuild bundles bin/lemurix.js (+ src/) into one CJS file, with the
//      release version injected via --define.
//   2. `node --experimental-sea-config` turns the bundle into a SEA blob.
//   3. postject injects the blob into a copy of the current node binary.
//   4. macOS binaries are ad-hoc codesigned (required after injection).
// The result lands in dist/lemurix (or dist/lemurix.exe on Windows).
// Used by .github/workflows/release.yml; also runnable locally:
//   npm ci && npm run build:binary
// Version: $LEMURIX_RELEASE_VERSION (e.g. "v0.4.0" or "0.4.0"), else package.json.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const isWin = process.platform === 'win32';
const exeName = isWin ? 'lemurix.exe' : 'lemurix';

function fail(step, res) {
  console.error(`\nbuild-binary: step "${step}" failed (exit ${res?.status ?? '?'})`);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', shell: isWin, ...opts });
  if (res.error) console.error(`build-binary: could not run ${cmd}: ${res.error.message}`);
  return res;
}

// --- version ---------------------------------------------------------------
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const rawVersion = String(process.env.LEMURIX_RELEASE_VERSION || pkg.version || '').trim().replace(/^v/, '');
if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(rawVersion)) {
  console.error(`build-binary: cannot determine a valid version (got "${rawVersion}"). Set LEMURIX_RELEASE_VERSION or bump package.json.`);
  process.exit(1);
}
console.log(`build-binary: Lemurix ${rawVersion} for ${process.platform}/${process.arch}`);

// --- 1. bundle with esbuild --------------------------------------------------
fs.mkdirSync(dist, { recursive: true });
const bundlePath = path.join(dist, 'lemurix.cjs');
let esbuild;
try {
  esbuild = await import('esbuild');
} catch {
  console.error('build-binary: esbuild is not installed — run `npm ci` first (devDependencies).');
  process.exit(1);
}
await esbuild.build({
  entryPoints: [path.join(root, 'bin', 'lemurix.js')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: bundlePath,
  define: { 'process.env.LEMURIX_VERSION': JSON.stringify(rawVersion) },
  logLevel: 'info',
});

// --- 2. SEA blob -------------------------------------------------------------
const seaConfigPath = path.join(dist, 'sea-config.json');
const blobPath = path.join(dist, 'sea-prep.blob');
fs.writeFileSync(seaConfigPath, JSON.stringify({
  main: bundlePath,
  output: blobPath,
  disableExperimentalSEAWarning: true,
  useCodeCache: true,
  useSnapshot: false,
}, null, 2));
{
  const res = run(process.execPath, ['--experimental-sea-config', seaConfigPath]);
  if (res.status !== 0) fail('sea-config', res);
}

// --- 3. copy node binary + inject -------------------------------------------
const exePath = path.join(dist, exeName);
fs.copyFileSync(process.execPath, exePath);
if (!isWin) fs.chmodSync(exePath, 0o755);

const postjectArgs = [
  exePath, 'NODE_SEA_BLOB', blobPath,
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
];
if (process.platform === 'darwin') postjectArgs.push('--macho-segment-name', 'NODE_SEA');
{
  const res = run('npx', ['--yes', 'postject', ...postjectArgs]);
  if (res.status !== 0) fail('postject', res);
}

// --- 4. macOS ad-hoc codesign -------------------------------------------------
if (process.platform === 'darwin') {
  const res = run('codesign', ['--force', '--sign', '-', exePath]);
  if (res.status !== 0) fail('codesign', res);
}

// --- 5. smoke test -------------------------------------------------------------
{
  const res = spawnSync(exePath, ['--version'], { encoding: 'utf8' });
  const out = String(res.stdout || '');
  if (res.status !== 0 || !out.includes(rawVersion)) {
    console.error(`build-binary: smoke test failed — exit ${res.status}, stdout: ${JSON.stringify(out)}, stderr: ${JSON.stringify(String(res.stderr || '').slice(0, 400))}`);
    process.exit(1);
  }
  console.log(`build-binary: smoke test ok (${out.trim()})`);
}

const size = fs.statSync(exePath).size;
console.log(`build-binary: wrote ${exePath} (${(size / 1024 / 1024).toFixed(1)} MiB)`);
