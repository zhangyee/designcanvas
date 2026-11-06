import { ensureProject, initializeProject } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { CommandInput } from './schema.js';
import type { Command } from './index.js';
import { ensureClaudeSkillLink, manageSkill } from './skill.js';

export const projectCommands: Record<string, Command> = {
  'project ensure': { async execute(project, input) {
    parseInput(CommandInput, input);
    return ensureProject(project.root, { runtimeRoot: project.runtimeRoot });
  } },
  init: { async execute(project, input) {
    parseInput(CommandInput, input);
    await manageSkill(project, 'install');
    await ensureClaudeSkillLink(project.root);
    return initializeProject(project.root, { runtimeRoot: project.runtimeRoot });
  } },
};
