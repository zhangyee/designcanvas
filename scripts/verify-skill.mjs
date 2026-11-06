import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillZipBytes } from './skill-archive.mjs';
export async function verifySkillArtifact(directory, zip) {
  const { verifySkill, sha256, DistributionError } = await import('../dist/distribution/skill-bundle.mjs');
  const manifest = await verifySkill(directory);
  if (zip) {
    const archive = await readFile(zip);
    if (!archive.equals(await skillZipBytes(directory, manifest))) throw new DistributionError('DISTRIBUTION_ZIP_MISMATCH');
    return { ok: true, ...manifest, zipSha256: sha256(archive) };
  }
  return { ok: true, ...manifest };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (!([2, 4].includes(args.length) && args[0] === '--directory' && (args.length === 2 || args[2] === '--zip'))) throw new Error('DISTRIBUTION_OPTIONS');
    process.stdout.write(JSON.stringify(await verifySkillArtifact(resolve(args[1]), args[3] && resolve(args[3]))) + '\n');
  } catch (error) { process.stdout.write(JSON.stringify({ ok: false, error: { code: error.code?.startsWith('DISTRIBUTION_') ? error.code : 'DISTRIBUTION_VERIFICATION_FAILED', message: error.message } }) + '\n'); process.exitCode = 1; }
}
