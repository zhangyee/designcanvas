import { lstat, mkdir, readFile, readdir, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { openProject } from '@designcanvas/core';
import { manageSkill } from '../src/commands/skill.js';
import { fixture } from './cli-fixture.js';

const destination = (project: string) => join(project, '.agents/skills/designcanvas');

it('init installs /design, preserves AGENTS.md, and repeated install preserves managed customization until upgrade', async () => {
  const { project, cli } = await fixture();
  await writeFile(join(project, 'AGENTS.md'), 'Project rules\n');
  expect((await cli(['init'])).exitCode).toBe(0);
  const skill = join(destination(project), 'SKILL.md');
  expect(await readFile(skill, 'utf8')).toContain('name: design');
  await writeFile(skill, 'local change');
  expect((await cli(['skill', 'install'])).exitCode).toBe(0);
  expect(await readFile(skill, 'utf8')).toBe('local change');
  expect((await cli(['skill', 'upgrade'])).exitCode).toBe(0);
  expect(await readFile(skill, 'utf8')).toContain('name: design');
  expect(await readFile(join(project, 'AGENTS.md'), 'utf8')).toBe('Project rules\n');
  expect((await readdir(join(project, '.agents/skills'))).sort()).toEqual(['designcanvas']);
});

it('installs without canonical initialization and emits one JSON envelope', async () => {
  const { project, cli } = await fixture();
  const result = await cli(['skill', 'install']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
  expect(result.stderr).toBe('');
  expect(await readFile(join(destination(project), 'references/brief-template.md'), 'utf8')).toContain('goal');
  await expect(lstat(join(project, '.designcanvas'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('links only to an explicit external test project and unlink restores copied files', async () => {
  const { project, cli } = await fixture();
  expect((await cli(['skill', 'link'])).envelope).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  expect((await cli(['skill', 'link'], { schemaVersion: 1, targetProject: resolve('.') })).exitCode).not.toBe(0);
  expect((await cli(['skill', 'link'], { schemaVersion: 1, targetProject: `${project}/../project` })).exitCode).not.toBe(0);
  const linked = await cli(['skill', 'link'], { schemaVersion: 1, targetProject: project });
  expect(linked.exitCode).toBe(0);
  const skill = join(destination(project), 'SKILL.md');
  expect(await realpath(skill)).toBe(await realpath('packages/skill/managed/SKILL.md'));
  expect((await cli(['skill', 'unlink'])).exitCode).toBe(0);
  expect((await lstat(skill)).isSymbolicLink()).toBe(false);
  expect(await readFile(skill, 'utf8')).toContain('name: design');
  expect((await readdir(join(project, '.agents/skills'))).sort()).toEqual(['designcanvas']);
});

it('rejects unmanaged directories, unknown files, and symlink escapes without changing either target', async () => {
  for (const attack of ['unmanaged', 'extra', 'parent-link', 'destination-link', 'file-link']) {
    const { project, root, cli } = await fixture();
    const outside = join(root, 'outside'); await mkdir(outside);
    await writeFile(join(outside, 'SKILL.md'), 'user data');
    if (attack === 'parent-link') await symlink(outside, join(project, '.agents'));
    else if (attack === 'destination-link') {
      await mkdir(join(project, '.agents/skills'), { recursive: true });
      await symlink(outside, destination(project));
    } else if (attack === 'unmanaged') {
      await mkdir(destination(project), { recursive: true });
      await writeFile(join(destination(project), 'SKILL.md'), 'user skill');
    } else {
      expect((await cli(['skill', 'install'])).exitCode).toBe(0);
      if (attack === 'extra') await writeFile(join(destination(project), 'notes.txt'), 'user notes');
      else {
        await rename(join(destination(project), 'SKILL.md'), join(root, 'old-skill'));
        await symlink(join(outside, 'SKILL.md'), join(destination(project), 'SKILL.md'));
      }
    }
    const result = await cli(['skill', 'upgrade']);
    expect(result.exitCode, attack).not.toBe(0);
    expect(result.envelope.ok).toBe(false); expect(result.stderr).not.toBe('');
    expect(await readFile(join(outside, 'SKILL.md'), 'utf8')).toBe('user data');
    if (attack === 'extra') expect(await readFile(join(destination(project), 'notes.txt'), 'utf8')).toBe('user notes');
    if (attack === 'unmanaged') expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toBe('user skill');
  }
});

it('serializes competing installs without leaving partial managed files', async () => {
  const { project, cli } = await fixture();
  const results = await Promise.all([cli(['skill', 'install']), cli(['skill', 'install'])]);
  expect(results.some(result => result.exitCode === 0)).toBe(true);
  for (const result of results) expect(result.envelope.ok || result.envelope.error.code === 'SKILL_BUSY').toBe(true);
  expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toContain('name: design');
  expect((await readdir(join(project, '.agents/skills'))).sort()).toEqual(['designcanvas']);
});

it('does not trust a forged ownership manifest listing arbitrary user files', async () => {
  const { project, cli } = await fixture();
  await mkdir(destination(project), { recursive: true });
  await writeFile(join(destination(project), 'notes.txt'), 'keep this');
  await writeFile(join(destination(project), '.designcanvas-managed.json'), JSON.stringify({ schemaVersion: 1, managedBy: 'designcanvas-cli', mode: 'installed', source: '', files: ['notes.txt'] }));
  expect((await cli(['skill', 'upgrade'])).exitCode).not.toBe(0);
  expect(await readFile(join(destination(project), 'notes.txt'), 'utf8')).toBe('keep this');
});

it('refuses dangling destination links and never follows their target during unlink', async () => {
  const { project, root, cli } = await fixture();
  await mkdir(join(project, '.agents/skills'), { recursive: true });
  await symlink(join(root, 'missing'), destination(project));
  expect((await cli(['skill', 'unlink'])).exitCode).not.toBe(0);
  expect((await lstat(destination(project))).isSymbolicLink()).toBe(true);
  await expect(lstat(join(root, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rolls back a publication failure including EXDEV without partial files or staging garbage', async () => {
  const { project, runtime, cli } = await fixture();
  await cli(['skill', 'install']);
  await writeFile(join(destination(project), 'SKILL.md'), 'old complete skill');
  for (const code of ['EIO', 'EXDEV']) {
    await expect(manageSkill(openProject(project, { runtimeRoot: runtime }), 'upgrade', { beforeCommit: async () => { throw Object.assign(new Error('publish failed'), { code }); } })).rejects.toMatchObject({ code });
    expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toBe('old complete skill');
    expect((await readdir(join(project, '.agents/skills'))).sort()).toEqual(['designcanvas']);
  }
});

it('recovers an interrupted complete-tree replacement on the next command', async () => {
  const { project, cli } = await fixture(); await cli(['skill', 'install']);
  const parent = join(project, '.agents/skills');
  await rename(destination(project), join(parent, '.designcanvas-backup'));
  expect((await cli(['skill', 'install'])).exitCode).toBe(0);
  expect(await readFile(join(destination(project), 'SKILL.md'), 'utf8')).toContain('name: design');
  expect((await readdir(parent)).sort()).toEqual(['designcanvas']);
});

it('link upgrade and unlink preserve every workspace source file', async () => {
  const { project, cli } = await fixture();
  const source = resolve('packages/skill/managed/SKILL.md'); const original = await readFile(source, 'utf8');
  for (const action of ['upgrade', 'unlink']) {
    expect((await cli(['skill', 'link'], { schemaVersion: 1, targetProject: project })).exitCode).toBe(0);
    expect((await cli(['skill', action])).exitCode).toBe(0);
    expect((await lstat(join(destination(project), 'SKILL.md'))).isSymbolicLink()).toBe(false);
    expect(await readFile(source, 'utf8')).toBe(original);
  }
});
