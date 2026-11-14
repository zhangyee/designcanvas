#!/usr/bin/env node
// Development-only whole-directory link. Existing user entries are never replaced.
import { lstat, mkdir, realpath, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const usage = 'Usage: node scripts/link-skills.mjs [--skills-dir <absolute-directory>]\nLinks this checkout\'s skills/design at <skills-directory>/design.\n';
const inside = (root, path) => {
  const part = relative(root, path);
  return !part || part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
};
async function resolvedDestination(path) {
  // Resolve the nearest existing ancestor before mkdir, including ancestor aliases.
  let ancestor = path;
  const missing = [];
  for (;;) {
    try { await lstat(ancestor); return resolve(await realpath(ancestor), ...missing); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw error;
      missing.unshift(relative(parent, ancestor)); ancestor = parent;
    }
  }
}
try {
  const args = process.argv.slice(2);
  let skillsDir = join(homedir(), '.agents/skills'); let selected = false; let help = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help') { help = true; continue; }
    if (args[i] !== '--skills-dir' || selected) throw new Error('Expected --skills-dir <absolute-directory> or --help');
    const value = args[++i];
    if (!value || !isAbsolute(value)) throw new Error('--skills-dir requires an absolute directory');
    skillsDir = resolve(value); selected = true;
  }
  if (help) process.stdout.write(usage);
  else {
    const repo = await realpath(fileURLToPath(new URL('..', import.meta.url)));
    const source = await realpath(join(repo, 'skills/design'));
    if (inside(repo, skillsDir) || inside(repo, await resolvedDestination(skillsDir))) throw new Error('Skills directory resolves inside this repository; choose an external directory');
    await mkdir(skillsDir, { recursive: true });
    if (inside(repo, await realpath(skillsDir))) throw new Error('Skills directory resolves inside this repository; choose an external directory');
    const destination = join(skillsDir, 'design');
    const existing = await lstat(destination).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (existing) {
      const same = existing.isSymbolicLink() && await realpath(destination).then(path => path === source, () => false);
      if (!same) throw new Error('Existing design entry preserved; choose a different skills directory');
      process.stdout.write('unchanged design -> ' + source + '\n');
    } else {
      // symlink is an atomic no-clobber publication, including raced entries.
      await symlink(source, destination, 'dir');
      process.stdout.write('linked design -> ' + source + '\n');
    }
  }
} catch (error) {
  process.stderr.write('link-skills: ' + (error.code === 'EEXIST' ? 'Existing design entry preserved; retry after resolving the conflict' : error.message) + '\n');
  process.exitCode = 1;
}
