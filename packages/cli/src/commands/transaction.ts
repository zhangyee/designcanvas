import { applyTransaction, TransactionV1Schema } from '@designcanvas/core';
import { parseInput } from '../io.js';
import type { Command } from './index.js';

export const transactionCommands: Record<string, Command> = {
  'transaction apply': { async execute(project, input) { return applyTransaction(project, parseInput(TransactionV1Schema, input)); } },
};
