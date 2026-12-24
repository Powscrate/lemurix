#!/usr/bin/env node
// Lemurix only — `fuse` has been removed. Use `lemurix` instead.
import { main } from '../src/cli.js';

main(process.argv.slice(2)).catch((err) => {
  // Last-resort error handler. Normal command errors are handled in cli.js.
  console.error(err?.stack || String(err));
  process.exitCode = 1;
});
