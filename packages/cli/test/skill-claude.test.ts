import { lstat, mkdir, readFile, readlink, readdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fixture } from './cli-fixture.js';
import { ensureClaudeSkillLink } from '../src/commands/skill.js';

const canonical = (root: string) => join(root, '.agents/skills/designcanvas');
const alias = (root: string) => join(root, '.claude/skills/designcanvas');

it('installs the canonical skill and a private relative Claude alias resolving to the same bytes', async () => {
  const f = await fixture(); expect((await f.cli(['init'])).exitCode).toBe(0);
  expect(await readlink(alias(f.project))).toBe('../../.agents/skills/designcanvas');
  expect(await readFile(join(alias(f.project), 'SKILL.md'))).toEqual(await readFile(join(canonical(f.project), 'SKILL.md')));
  for (const folder of ['.claude', '.claude/skills']) expect((await stat(join(f.project, folder))).mode & 0o777).toBe(0o700);
});

it('keeps the canonical install and a user directory when the Claude alias cannot be created', async () => {
  const f = await fixture(); await mkdir(alias(f.project), { recursive: true }); await writeFile(join(alias(f.project), 'notes'), 'user files');
  expect((await f.cli(['init'])).envelope).toMatchObject({ ok: false, error: { code: 'SKILL_CLAUDE_LINK_FAILED' } });
  expect(await readFile(join(canonical(f.project), 'SKILL.md'), 'utf8')).toContain('name: design');
  expect(await readFile(join(alias(f.project), 'notes'), 'utf8')).toBe('user files');
});

it.each(['claude-parent', 'skills-parent', 'wrong-target', 'dangling-target'])('rejects the %s alias escape while preserving canonical and user files', async kind => {
  const f = await fixture(); const outside = join(f.root, 'outside'); await mkdir(outside); await writeFile(join(outside, 'keep'), 'private user data');
  if (kind === 'claude-parent') await symlink(outside, join(f.project, '.claude'));
  else { await mkdir(join(f.project, '.claude')); if (kind === 'skills-parent') await symlink(outside, join(f.project, '.claude/skills'));
    else { await mkdir(join(f.project, '.claude/skills')); await symlink(kind === 'wrong-target' ? outside : join(outside, 'missing'), alias(f.project)); } }
  const result = await f.cli(['init']); expect(result.envelope).toMatchObject({ ok: false, error: { code: 'SKILL_CLAUDE_LINK_FAILED' } });
  expect(await readFile(join(canonical(f.project), 'SKILL.md'), 'utf8')).toContain('name: design');
  expect(await readdir(outside)).toEqual(['keep']); expect(result.stdout + result.stderr).not.toContain(outside);
});

it('leaves a correct alias inode untouched across repeat init and canonical upgrade', async () => {
  const f = await fixture(); await f.cli(['init']); const before = await lstat(alias(f.project));
  await writeFile(join(canonical(f.project), 'SKILL.md'), 'customized');
  expect((await f.cli(['init'])).exitCode).toBe(0); expect((await f.cli(['skill', 'upgrade'])).exitCode).toBe(0);
  expect((await lstat(alias(f.project))).ino).toBe(before.ino);
  expect(await readlink(alias(f.project))).toBe('../../.agents/skills/designcanvas');
  expect(await readFile(join(alias(f.project), 'SKILL.md'), 'utf8')).toContain('name: design');
});

it('refuses unlink through an unowned Claude alias and preserves the canonical bytes', async () => {
  const f = await fixture(); await f.cli(['init']); const before = await readFile(join(canonical(f.project), 'SKILL.md'));
  await unlink(alias(f.project)); await mkdir(alias(f.project)); await writeFile(join(alias(f.project), 'notes'), 'keep');
  expect((await f.cli(['skill', 'unlink'])).envelope).toMatchObject({ ok: false, error: { code: 'SKILL_CLAUDE_LINK_FAILED' } });
  expect(await readFile(join(canonical(f.project), 'SKILL.md'))).toEqual(before); expect(await readFile(join(alias(f.project), 'notes'), 'utf8')).toBe('keep');
});

it('restores an ordinary installation on unlink and preserves the owned alias and other user skills', async () => {
  const f = await fixture(); expect((await f.cli(['skill', 'link'], { schemaVersion: 1, targetProject: f.project })).exitCode).toBe(0);
  expect((await lstat(join(canonical(f.project), 'SKILL.md'))).isSymbolicLink()).toBe(true);
  await mkdir(join(f.project, '.claude/skills/user-skill')); await writeFile(join(f.project, '.claude/skills/user-skill/SKILL.md'), 'keep');
  expect((await f.cli(['skill', 'unlink'])).exitCode).toBe(0);
  expect(await readlink(alias(f.project))).toBe('../../.agents/skills/designcanvas');
  expect((await lstat(join(canonical(f.project), 'SKILL.md'))).isSymbolicLink()).toBe(false);
  expect(await readFile(join(f.project, '.claude/skills/user-skill/SKILL.md'), 'utf8')).toBe('keep');
});

it('does not create Claude directories without an owned canonical installation', async () => {
  const f = await fixture(); await expect(ensureClaudeSkillLink(f.project)).rejects.toMatchObject({ code: 'SKILL_CLAUDE_LINK_FAILED' });
  await expect(lstat(join(f.project, '.claude'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('reports a newly linked alias and an unchanged correct alias through the helper contract', async () => {
  const f = await fixture(); await f.cli(['init']); await unlink(alias(f.project));
  expect(await ensureClaudeSkillLink(f.project)).toBe('linked'); const before = await lstat(alias(f.project));
  expect(await ensureClaudeSkillLink(f.project)).toBe('unchanged'); expect((await lstat(alias(f.project))).ino).toBe(before.ino);
});
