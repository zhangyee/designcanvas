import { spawnSync } from 'node:child_process';

export default function buildCli() {
  const build = spawnSync('npm', ['run', 'build', '--workspace', 'designcanvas-cli'], { encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`CLI build failed:\n${build.stdout}${build.stderr}`);
}
