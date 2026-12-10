#!/usr/bin/env node
// Entry point over core.mjs: `check` judges a request capture against field rules and writes results with a summary.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCheck } from './core.mjs';

const USAGE = `usage:
  node cli.mjs check --capture FILE|DIR [--capture ...] --rules FILE [--inventory FILE] --out DIR
                     [--target LABEL] [--layer page|interface]`;

/** Parse `check` arguments: every option takes a value; --capture may repeat. */
export function parseCheckArgs(argv) {
  const opts = { capture: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    const k = a.slice(2), v = argv[++i];
    if (k === 'capture') opts.capture.push(v);
    else if (['rules', 'inventory', 'out', 'target', 'layer'].includes(k)) opts[k] = v;
    else throw new Error(`unknown option ${a}`);
  }
  if (opts.layer && !['page', 'interface'].includes(opts.layer)) throw new Error('--layer must be page or interface');
  return opts;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd !== 'check') { console.error(USAGE); process.exitCode = 2; return; }
    process.exitCode = runCheck(parseCheckArgs(rest));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
