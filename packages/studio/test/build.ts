import { spawnSync } from 'node:child_process';
export default function buildStudio() {
  const result = spawnSync('npm', ['run', 'build', '--workspace', '@designcanvas/studio'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Studio build failed:\n${result.stdout}${result.stderr}`);
}
