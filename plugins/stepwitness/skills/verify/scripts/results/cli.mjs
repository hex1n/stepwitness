#!/usr/bin/env node
// Entry point over results.mjs: `merge` combines scenario-results/1 files from any layer; `reached` turns
// the inventory items an exploration reached into one results record.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mergeFiles, writeReached } from './results.mjs';

const USAGE = `usage:
  node cli.mjs merge [--inventory FILE] [--out FILE] RESULTS.json...
  node cli.mjs reached --items FILE --out FILE [--inventory FILE] [--id ID] [--layer page|interface] [--evidence PATH]`;

/** Parse `merge` arguments: --inventory and --out take a value; the rest are results files. */
export function parseMergeArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); opts[a.slice(2)] = argv[++i]; }
    else opts._.push(a);
  }
  return opts;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'reached') {
      const opts = parseMergeArgs(rest);
      if (opts._.length) throw new Error(`reached takes no positional arguments: ${opts._.join(' ')}`);
      if (opts.layer && !['page', 'interface'].includes(opts.layer)) throw new Error('--layer is page or interface');
      process.exitCode = writeReached({ items: opts.items, inventory: opts.inventory, out: opts.out, id: opts.id, layer: opts.layer, evidence: opts.evidence });
      return;
    }
    if (cmd !== 'merge') { console.error(USAGE); process.exitCode = 2; return; }
    const opts = parseMergeArgs(rest);
    process.exitCode = mergeFiles({ paths: opts._, inventory: opts.inventory, out: opts.out });
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
