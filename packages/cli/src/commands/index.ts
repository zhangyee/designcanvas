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
import { commentsCommands } from './comments.js';
import { feedbackCommands } from './feedback.js';
import { viewCommands } from './view.js';
import type { ViewStateStore } from '../../../server/src/view-state.js';

export interface CommandContext { viewState: ViewStateStore }
export interface Command { execute(project: ProjectContext, input: unknown, context?: CommandContext): Promise<unknown> }
export const commands: Record<string, Command> = { ...projectCommands, ...taskCommands, ...briefCommands, ...variantCommands, ...artboardCommands, ...transactionCommands, ...snapshotCommands, ...contextCommands, ...serverCommands, ...exportCommands, ...skillCommands, ...doctorCommands, ...commentsCommands, ...feedbackCommands, ...viewCommands };
