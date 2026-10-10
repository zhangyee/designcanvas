import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

function workflow() {
  const parsed = spawnSync('ruby', ['-rjson', '-ryaml', '-e', 'puts JSON.generate(YAML.load_file(ARGV[0]))', resolve('.github/workflows/release.yml')], { encoding: 'utf8' });
  if (parsed.status !== 0) throw new Error(parsed.stderr);
  return JSON.parse(parsed.stdout);
}

it('publishes the audited tarball to npm default latest, never an additional Alpha dist-tag', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'designcanvas-workflow-'));
  try {
    const bin = join(directory, 'bin'); await mkdir(bin); const argsFile = join(directory, 'publish-args.json');
    // The real workflow script runs; only the unauthorized network-write boundary is replaced.
    await writeFile(join(bin, 'npm'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.PUBLISH_ARGS_FILE, JSON.stringify(process.argv.slice(2)));\n`, { mode: 0o700 });
    const step = workflow().jobs.publish.steps.find((entry: any) => entry.name?.startsWith('OIDC Trusted Publishing'));
    const result = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, RUNNER_TEMP: directory, RELEASE_FILENAME: 'designcanvas-cli-0.1.0.tgz', PUBLISH_ARGS_FILE: argsFile } });
    expect(result.status, result.stderr).toBe(0);
    const args: string[] = JSON.parse(await readFile(argsFile, 'utf8'));
    expect(args.slice(0, 2)).toEqual(['publish', join(directory, 'designcanvas-publish/designcanvas-cli-0.1.0.tgz')]);
    const tag = args.indexOf('--tag'); expect(tag === -1 || args[tag + 1] === 'latest', args.join(' ')).toBe(true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
