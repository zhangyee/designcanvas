import { spawnSync } from 'node:child_process';
import { accessSync } from 'node:fs';

export default function prepareTestArtifacts() {
  if (process.env.DESIGNCANVAS_TEST_PREBUILT === '1') {
    for (const path of ['packages/cli/dist/bin.js', 'packages/cli/dist/native/designcanvas-exporter', 'packages/cli/dist/managed/SKILL.md', 'packages/cli/dist/studio/index.html', 'packages/studio/dist/index.html']) accessSync(path);
    return;
  }
  // Assemble once, sequentially before any project starts. In particular, never
  // race Studio emptyOutDir against the CLI's packaged-static copy or npm pack.
  const result = spawnSync('npm', ['run', 'build'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Test artifact assembly failed:\n' + result.stdout + result.stderr);
}
