export default [
  { test: { name: 'server', include: ['packages/server/test/**/*.test.ts'], environment: 'node' } },
  { test: { name: 'core', include: ['packages/core/test/**/*.test.ts'], environment: 'node' } },
  { test: { name: 'cli', include: ['packages/cli/test/**/*.test.ts'], environment: 'node', globalSetup: ['packages/cli/test/build.ts'] } },
];
