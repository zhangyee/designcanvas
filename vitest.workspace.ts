export default [
  { test: { name: 'studio', include: ['packages/studio/test/**/*.test.{ts,tsx}'], environment: 'jsdom', setupFiles: ['packages/studio/test/setup.ts'] } },
  { test: { name: 'server', include: ['packages/server/test/**/*.test.ts'], environment: 'node', globalSetup: ['packages/studio/test/build.ts'] } },
  { test: { name: 'core', include: ['packages/core/test/**/*.test.ts'], environment: 'node' } },
  { test: { name: 'cli', include: ['packages/cli/test/**/*.test.ts', 'packages/skill/test/**/*.test.ts'], environment: 'node', globalSetup: ['packages/cli/test/build.ts'] } },
];
