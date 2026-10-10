import type { ProjectContext } from '@designcanvas/core';
import { projectCommands } from './project.js';
import { taskCommands } from './task.js';
import { briefCommands } from './brief.js';
import { variantCommands } from './variant.js';
import { artboardCommands } from './artboard.js';
import { transactionCommands } from './transaction.js';
import { snapshotCommands } from './snapshot.js';
import { contextCommands } from './context.js';
import { serverCommands } from './server.js';
import { exportCommands } from './export.js';
import { skillCommands } from './skill.js';
import { doctorCommands } from './doctor.js';

export interface Command { execute(project: ProjectContext, input: unknown): Promise<unknown> }
export const commands: Record<string, Command> = { ...projectCommands, ...taskCommands, ...briefCommands, ...variantCommands, ...artboardCommands, ...transactionCommands, ...snapshotCommands, ...contextCommands, ...serverCommands, ...exportCommands, ...skillCommands, ...doctorCommands };
