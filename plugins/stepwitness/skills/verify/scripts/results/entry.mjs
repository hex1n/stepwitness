// Whether a module is the script that the command line names.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * True when `url` (import.meta.url) is the file that Node was started with. Both sides are resolved first: Node gives a
 * module its real path and leaves the argument as typed, so a call through a linked skill directory would match nothing
 * and end with exit code 0 and no output.
 */
export function isEntry(url, script = process.argv[1]) {
  const real = (file) => { try { return fs.realpathSync.native(file); } catch { return null; } };
  const own = real(fileURLToPath(url));
  return !!script && own !== null && own === real(script);
}
