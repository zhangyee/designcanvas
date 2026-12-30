import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DesignCanvasError } from '@designcanvas/core';
import { canonicalJSON, executionPath, releaseVersion, runtimeDigest, sha256, validateManifest, type DistributionIdentity } from './manifest.js';
export interface ExecutionIdentity extends DistributionIdentity { runtimeDigest: string; commandProtocolVersion: 1; releaseVersion: typeof releaseVersion }
export async function executionIdentity(): Promise<ExecutionIdentity> {
  const base = new URL(/* @vite-ignore */ import.meta.url.endsWith('.ts') ? '../../dist/' : './', import.meta.url);
  try {
    const bytes = await readFile(new URL('runtime-identity.json', base), 'utf8');
    const identity = validateManifest(JSON.parse(bytes), 'runtime');
    if (bytes !== canonicalJSON(identity) + '\n' || runtimeDigest(identity.files) !== identity.runtimeDigest) throw new Error('Invalid identity');
    for (const entry of identity.files.filter(file => executionPath(file.path))) {
      const content = await readFile(fileURLToPath(new URL('../' + entry.path, base)));
      if (content.length !== entry.size || sha256(content) !== entry.sha256) throw new Error('Execution bytes changed');
    }
    return { runtimeDigest: identity.runtimeDigest, commandProtocolVersion: 1, releaseVersion: identity.releaseVersion, sourceRevision: identity.sourceRevision, buildKind: identity.buildKind };
  } catch { throw new DesignCanvasError('RUNTIME_IDENTITY_UNAVAILABLE', 'Runtime identity is missing or damaged; rebuild this checkout or reinstall the complete Skill'); }
}
export function assertExecutionIdentity(actual: Partial<ExecutionIdentity>, expected: ExecutionIdentity): void {
  if (actual.commandProtocolVersion !== expected.commandProtocolVersion || actual.runtimeDigest !== expected.runtimeDigest) {
    throw new DesignCanvasError('RUNTIME_VERSION_MISMATCH', 'A different or legacy DesignCanvas service is running for this project. Use status/doctor to inspect it, then explicitly stop it before retrying; /reload does not replace a running service.', { details: { expectedRuntimeDigest: expected.runtimeDigest, actualRuntimeDigest: actual.runtimeDigest ?? null, expectedCommandProtocolVersion: 1, actualCommandProtocolVersion: actual.commandProtocolVersion ?? null } });
  }
}
