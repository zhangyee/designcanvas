export default [
  { test: { name: 'studio', include: ['packages/studio/test/**/*.test.{ts,tsx}', 'test/performance.test.ts'], environment: 'jsdom', setupFiles: ['packages/studio/test/setup.ts'] } },
  { test: { name: 'server', include: ['packages/server/test/**/*.test.ts'], environment: 'node' } },
  { test: { name: 'core', include: ['packages/core/test/**/*.test.ts'], environment: 'node' } },
  { test: { name: 'cli', include: ['packages/cli/test/**/*.test.ts', 'packages/skill/test/**/*.test.ts', 'test/link-skills.test.ts'], environment: 'node' } },
  { test: { name: 'release', include: ['test/package-smoke.test.ts', 'test/skill-distribution.test.ts', 'test/security.test.ts', 'test/licenses.test.ts', 'test/release-human.test.ts', 'test/release-workflow.test.ts'], environment: 'node' } },
];
