// Competing filesystem writes at the actual syscall/protocol boundary, test process only.
import fs from 'node:fs/promises';
import { mkdirSync, writeFileSync, lstatSync, renameSync } from 'node:fs';
import cp from 'node:child_process';
import { join, basename } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const parent = join(process.env.SKILL_RACE_PROJECT, '.agents/skills');
const target = process.env.SKILL_RACE_TARGET;
let injected = false;
function race(name) {
  if (injected || name !== target) return;
  injected = true;
  const path = join(parent, name);
  if (['designcanvas', '.designcanvas-backup'].includes(name)) mkdirSync(path);
  else writeFileSync(path, 'foreign receipt bytes must be preserved', { flag: 'wx' });
  writeFileSync(process.env.SKILL_RACE_EVIDENCE, JSON.stringify({ ino: lstatSync(path).ino, target }));
}
const rename = fs.rename;
fs.rename = async (from, to, ...args) => { race(basename(String(to))); return rename(from, to, ...args); };
const link = fs.link;
fs.link = async (from, to, ...args) => { race(basename(String(to))); return link(from, to, ...args); };
const spawn = cp.spawn;
cp.spawn = function(command, ...args) {
  const child = spawn.call(this, command, ...args);
  if (command === '/usr/bin/osascript' && child.stdin) {
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = function(chunk, ...rest) {
      try { const request = JSON.parse(Buffer.from(String(chunk).trim(), 'base64').toString()); if (process.env.SKILL_RACE_SOURCE === 'journal' && !injected && request.op === 'renameExclusive' && request.destination === '.designcanvas-journal') {
        injected = true; const path = join(parent, request.name); renameSync(path, path + '.retained'); writeFileSync(path, 'foreign receipt bytes must be preserved', { flag: 'wx' });
        writeFileSync(process.env.SKILL_RACE_EVIDENCE, JSON.stringify({ ino: lstatSync(path).ino, target: request.name }));
      } else if (['renameExclusive', 'link'].includes(request.op)) race(request.destination); } catch (error) { if (error.code) throw error; }
      return write(chunk, ...rest);
    };
  }
  return child;
};
syncBuiltinESMExports();
