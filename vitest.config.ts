import { defineConfig } from 'vitest/config';
import projects from './vitest.workspace.js';

// Real fsync, native process-identity probes and socket tests share host resources.
export default defineConfig({ test: { projects, maxWorkers: 4 } });
