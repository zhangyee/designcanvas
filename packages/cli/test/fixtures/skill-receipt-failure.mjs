// Fault injection in an isolated test process only, never a shipped environment hook.
import fs from 'node:fs/promises';
import cp from 'node:child_process';
import { dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const fault = process.env.SKILL_TEST_RECEIPT_FAULT;
const failure = () => Object.assign(new Error('Synthetic receipt I/O failure'), { code: 'EIO' });
const rename = fs.rename;
let failed = false;
fs.rename = async (from, to, ...args) => {
  if (!failed && fault === 'publication' && String(from).endsWith('/.designcanvas-stage-receipt') && String(to).endsWith('/.designcanvas-receipt')) { failed = true; throw failure(); }
  return rename(from, to, ...args);
};
const link = fs.link;
fs.link = async (from, to, ...args) => {
  const result = await link(from, to, ...args);
  if (fault?.startsWith('empty-stage-') && String(to).endsWith('/.designcanvas-stage-receipt')) {
    const original = JSON.parse(await fs.readFile(to, 'utf8'));
    await fs.unlink(to); // Do not modify the independent valid journal inode.
    if (fault === 'empty-stage-corrupt') await fs.writeFile(to, 'Unknown receipt bytes');
    else if (fault === 'empty-stage-mismatch') await fs.writeFile(to, JSON.stringify({ schemaVersion: 1, managedBy: 'designcanvas-cli', mode: 'linked', source: '/synthetic-unrelated-source', files: ['SKILL.md', 'references/brief-template.md', 'references/cli-contract.md', 'scripts/workflow.mjs'] }));
    else if (fault === 'empty-stage-symlink') {
      const outside = join(dirname(String(to)), 'outside-receipt'); await fs.writeFile(outside, JSON.stringify(original)); await fs.symlink(outside, to);
    }
    throw failure();
  }
  return result;
};
const spawn = cp.spawn;
cp.spawn = function(command, ...args) {
  const child = spawn.call(this, command, ...args);
  if (command === '/usr/bin/osascript' && child.stdin) {
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = function(chunk, ...rest) {
      const request = JSON.parse(Buffer.from(String(chunk).trim(), 'base64').toString());
      if (!failed && fault === 'publication' && request.op === 'renameExclusive' && request.name === '.designcanvas-stage-receipt' && request.destination === '.designcanvas-receipt') {
        failed = true; request.op = 'synthetic-receipt-io-failure'; chunk = Buffer.from(JSON.stringify(request)).toString('base64') + '\n';
      }
      return write(chunk, ...rest);
    };
  }
  return child;
};
syncBuiltinESMExports();
