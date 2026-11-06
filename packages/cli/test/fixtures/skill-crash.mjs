// Fault injection only in a separately launched test process, never in the CLI.
import fs from 'node:fs/promises';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const mode = process.env.SKILL_TEST_CRASH;
const kill = () => process.kill(process.pid, 'SIGKILL');
const mkdir = fs.mkdir;
fs.mkdir = async (path, ...args) => {
  const result = await mkdir(path, ...args);
  if (mode === 'stage-created' && String(path).endsWith('/.designcanvas-stage')) kill();
  return result;
};
const unlink = fs.unlink;
fs.unlink = async (path, ...args) => {
  const result = await unlink(path, ...args);
  if (mode === 'backup-partial' && String(path).endsWith('/.designcanvas-backup/SKILL.md')) kill();
  if (mode === 'backup-empty' && String(path).endsWith('/.designcanvas-backup-receipt')) kill();
  return result;
};
const rm = fs.rm;
fs.rm = async (path, ...args) => {
  // Reproduce the old recursive-cleanup crash boundary as well as the fixed unlink path.
  if (mode === 'backup-partial' && String(path).endsWith('/.designcanvas-backup')) {
    await unlink(`${path}/SKILL.md`); kill();
  }
  return rm(path, ...args);
};
const open = fs.open;
fs.open = async (path, ...args) => {
  const handle = await open(path, ...args);
  if ((mode === 'journal-writing' && /\.designcanvas-journal-.*\.tmp$/.test(String(path))) || (mode === 'stage-file-writing' && String(path).endsWith('/.designcanvas-stage/SKILL.md'))) {
    const writeFile = handle.writeFile.bind(handle);
    handle.writeFile = async () => { await writeFile('{partial'); kill(); };
  }
  return handle;
};
const rename = fs.rename;
fs.rename = async (from, to, ...args) => {
  const result = await rename(from, to, ...args);
  if (mode === 'journal-published' && String(to).endsWith('/.designcanvas-journal')) kill();
  return result;
};
const link = fs.link;
fs.link = async (from, to, ...args) => {
  const result = await link(from, to, ...args);
  if (mode === 'journal-published' && String(to).endsWith('/.designcanvas-journal')) kill();
  if (mode === 'stage-receipt-linked' && String(to).endsWith('/.designcanvas-stage-receipt')) kill();
  return result;
};
const spawn = cp.spawn;
cp.spawn = function(command, ...args) {
  const child = spawn.call(this, command, ...args);
  if (mode === 'journal-published' && command === '/usr/bin/osascript' && child.stdin) {
    let publishing = false;
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = function(chunk, ...rest) {
      const request = JSON.parse(Buffer.from(String(chunk).trim(), 'base64').toString());
      publishing = request.op === 'renameExclusive' && request.destination === '.designcanvas-journal';
      return write(chunk, ...rest);
    };
    child.stdout.on('data', () => { if (publishing) kill(); });
  }
  return child;
};
syncBuiltinESMExports();
