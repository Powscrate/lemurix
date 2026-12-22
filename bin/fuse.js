#!/usr/bin/env node
// Legacy command alias: FuseCode was renamed to Lemurix. Kept so old PATH
// symlinks and scripts keep working. Set LEMURIX_QUIET_ALIAS=1 to silence the
// migration notice.
import { main } from '../src/cli.js';

if (!process.env.LEMURIX_QUIET_ALIAS) {
  console.error('note: `fuse` is now `lemurix` (FuseCode was renamed to Lemurix).');
}
main(process.argv.slice(2)).catch((err) => {
  // Last-resort error handler. Normal command errors are handled in cli.js.
  console.error(err?.stack || String(err));
  process.exitCode = 1;
});
