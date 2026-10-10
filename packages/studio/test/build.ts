import { spawnSync } from 'node:child_process';
import { accessSync } from 'node:fs';
export default function buildStudio() {
  if (process.env.DESIGNCANVAS_TEST_PREBUILT === '1') { accessSync('packages/studio/dist/index.html'); return; }
  const result = spawnSync('npm', ['run', 'build', '--workspace', '@designcanvas/studio'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Studio build failed:\n${result.stdout}${result.stderr}`);
}
