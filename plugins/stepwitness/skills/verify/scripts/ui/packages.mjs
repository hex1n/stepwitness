// Finds a package that the project or the machine provides: the tools themselves install nothing.
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

/** The first of `names` that loads from the path the project gives, the project, the current folder, NODE_PATH, beside node, or npm's global folder; null when none does. */
export function findPackage(names, { given, dir } = {}) {
  const places = [given && path.resolve(dir ?? '.', given), dir, process.cwd(), ...(process.env.NODE_PATH ?? '').split(path.delimiter),
    path.join(path.dirname(process.execPath), 'node_modules'), path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules')].filter(Boolean);
  const from = (d) => { for (const n of names) try { return createRequire(path.join(d, 'x.js'))(n); } catch { /* the next name */ } return null; };
  for (const p of places) { const found = from(p); if (found) return found; }
  try { return from(execFileSync('npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { return null; }
}
