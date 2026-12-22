// Start a child process where pipes to it are refused. The Codex sandbox on Windows answers a spawn with pipes with
// EPERM, before anything starts, and allows files. Files are used only after that refusal, in a directory that is removed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Whether an error says that the process was refused, not that it ran and failed. */
export const refused = (e) => e?.code === 'EPERM';

/** Files that stand in for the pipes of one process: `stdio` (stdin, stdout, stderr), `read(name)` what it wrote, `remove()`. */
export function stdioFiles(input = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepwitness-')), at = (n) => path.join(dir, n);
  fs.writeFileSync(at('stdin'), input);
  const stdio = [fs.openSync(at('stdin'), 'r'), fs.openSync(at('stdout'), 'w'), fs.openSync(at('stderr'), 'w')];
  return { stdio, read: (name) => fs.readFileSync(at(name), 'utf8'), remove: () => { for (const fd of stdio) fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } };
}

/** spawnSync with text output, through files when pipes are refused. */
export function runSync(exe, args, options = {}) {
  const r = spawnSync(exe, args, { ...options, encoding: 'utf8' });
  if (!refused(r.error)) return r;
  const files = stdioFiles();
  try {
    const again = spawnSync(exe, args, { ...options, stdio: files.stdio });
    return { ...again, stdout: files.read('stdout'), stderr: files.read('stderr') };
  } finally { files.remove(); }
}
