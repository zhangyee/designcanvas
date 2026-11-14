import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ids = ['brief-confirmation', 'orca-studio-host', 'comment-element', 'comment-region', 'comment-artboard', 'comment-private-sidecar', 'revision-checked-cli-mutation', 'sse-refresh', 'png-and-mixed-pdf', 'restart-reopen', 'application-source-unchanged', 'physical-intel', 'minimum-macos', 'claude-design-skill'];
const receiptSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Independent DesignCanvas human release receipt",
  "type": "object",
  "additionalProperties": false,
  "required": ["schemaVersion", "releaseVersion", "sourceRevision", "tarballSha256", "receiptSource", "recordedAt", "reviewer", "orcaAppVersion", "orcaBuild", "orcaCliVersion", "armMacOS", "intelMacOS", "minimumMacOS", "claudeCodeVersion", "nodeVersion", "npmVersion", "cases", "skillZipSha256", "bundleDigest", "runtimeDigest", "buildKind"],
  "properties": {
    "schemaVersion": { "type": "integer", "const": 3 },
    "releaseVersion": { "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^\\d+\\.\\d+\\.\\d+(?:-[\\w.-]+)?$" },
    "sourceRevision": { "type": "string", "minLength": 40, "maxLength": 40, "pattern": "^[a-f0-9]{40}$" },
    "tarballSha256": { "type": "string", "minLength": 64, "maxLength": 64, "pattern": "^[a-f0-9]{64}$" },
    "skillZipSha256": {"type": "string", "minLength": 64, "maxLength": 64, "pattern": "^[a-f0-9]{64}$"},
    "bundleDigest": {"type": "string", "minLength": 64, "maxLength": 64, "pattern": "^[a-f0-9]{64}$"},
    "runtimeDigest": {"type": "string", "minLength": 64, "maxLength": 64, "pattern": "^[a-f0-9]{64}$"},
    "buildKind": {"type": "string", "const": "release"},
    "receiptSource": {
      "type": "object", "additionalProperties": false, "required": ["kind", "recordId"],
      "properties": {
        "kind": { "type": "string", "const": "human-release-review", "minLength": 1, "maxLength": 128 },
        "recordId": { "type": "string", "minLength": 1, "maxLength": 256 }
      }
    },
    "recordedAt": { "type": "string", "minLength": 24, "maxLength": 24, "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" },
    "reviewer": { "type": "string", "minLength": 1, "maxLength": 256 },
    "orcaAppVersion": { "type": "string", "minLength": 1, "maxLength": 256 },
    "orcaBuild": { "type": "string", "minLength": 1, "maxLength": 256 },
    "orcaCliVersion": { "type": "string", "minLength": 1, "maxLength": 256 },
    "armMacOS": { "type": "string", "minLength": 1, "maxLength": 256 },
    "intelMacOS": { "type": "string", "minLength": 1, "maxLength": 256 },
    "minimumMacOS": {"type": "string", "minLength": 1, "maxLength": 64, "pattern": "^14\\.(?:0|[1-9]\\d*)(?:\\.(?:0|[1-9]\\d*))?$"},
    "claudeCodeVersion": {"type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$"},
    "nodeVersion": { "type": "string", "minLength": 1, "maxLength": 256 },
    "npmVersion": { "type": "string", "minLength": 1, "maxLength": 256 },
    "cases": {
      "type": "array", "minItems": 14, "maxItems": 14,
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "status", "evidence"],
        "properties": {
          "id": { "type": "string", "minLength": 1, "maxLength": 64, "enum": ["brief-confirmation", "orca-studio-host", "comment-element", "comment-region", "comment-artboard", "comment-private-sidecar", "revision-checked-cli-mutation", "sse-refresh", "png-and-mixed-pdf", "restart-reopen", "application-source-unchanged", "physical-intel", "minimum-macos", "claude-design-skill"] },
          "status": { "type": "string", "const": "PASS", "minLength": 1, "maxLength": 4 },
          "evidence": { "type": "string", "minLength": 1, "maxLength": 2048 },
          "observations": {
            "type": "object", "additionalProperties": false, "required": [],
            "properties": {
              "piSourceDiscovery": {"type": "string", "minLength": 1, "maxLength": 2048},
              "automaticPreparation": {"type": "string", "minLength": 1, "maxLength": 2048},
              "designReferences": {"type": "string", "minLength": 1, "maxLength": 2048},
              "exactBriefGate": {"type": "string", "minLength": 1, "maxLength": 2048},
              "completeCopyColdStart": {"type": "string", "minLength": 1, "maxLength": 2048},
              "relocatedSkill": {"type": "string", "minLength": 1, "maxLength": 2048},
              "noNpmGlobalCliOrSource": {"type": "string", "minLength": 1, "maxLength": 2048},
              "bundledRuntime": {"type": "string", "minLength": 1, "maxLength": 2048},
              "canvasTextArtboardNote": {"type": "string", "minLength": 1, "maxLength": 2048},
              "undoRedo": {"type": "string", "minLength": 1, "maxLength": 2048},
              "cacheAndServiceIdentity": {"type": "string", "minLength": 1, "maxLength": 2048},
              "protectedFilesByteComparison": {"type": "string", "minLength": 1, "maxLength": 2048},
              "authenticatedCompleteCopy": {"type": "string", "minLength": 1, "maxLength": 2048}
            }
          }
        }
      }
    }
  }
};

// Receipts are tiny control-plane evidence, not design/asset input. Bound reads
// before allocation and reject duplicate *decoded* keys before JSON.parse.
function readReceipt(path) {
  const file = openSync(path, 'r');
  try {
    const stat = fstatSync(file); if (!stat.isFile() || stat.size < 1 || stat.size > 65_536) throw new Error('Receipt size');
    const bytes = Buffer.alloc(stat.size); let offset = 0;
    while (offset < bytes.length) { const count = readSync(file, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error('Truncated receipt'); offset += count; }
    if (fstatSync(file).size !== stat.size) throw new Error('Changed receipt');
    return bytes;
  } finally { closeSync(file); }
}
function strictJson(source) {
  let offset = 0;
  const space = () => { while (/[\x20\x09\x0a\x0d]/.test(source[offset] ?? '\0')) offset++; };
  const string = () => {
    const match = /^"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"/.exec(source.slice(offset));
    if (!match) throw new Error('JSON string'); offset += match[0].length; return JSON.parse(match[0]);
  };
  const value = depth => {
    if (depth > 16) throw new Error('Receipt depth'); space();
    if (source[offset] === '{') {
      offset++; space(); const keys = new Set(); if (source[offset] === '}') { offset++; return; }
      while (true) { space(); const key = string(); if (keys.has(key)) throw new Error('Duplicate key'); keys.add(key); space(); if (source[offset++] !== ':') throw new Error('JSON colon'); value(depth + 1); space(); const next = source[offset++]; if (next === '}') return; if (next !== ',') throw new Error('JSON object'); }
    }
    if (source[offset] === '[') {
      offset++; space(); if (source[offset] === ']') { offset++; return; }
      while (true) { value(depth + 1); space(); const next = source[offset++]; if (next === ']') return; if (next !== ',') throw new Error('JSON array'); }
    }
    if (source[offset] === '"') { string(); return; }
    const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(offset));
    if (!match) throw new Error('JSON value'); offset += match[0].length;
  };
  value(0); space(); if (offset !== source.length) throw new Error('JSON trailer'); return JSON.parse(source);
}
function validate(value, schema) {
  if (schema.const !== undefined && value !== schema.const || schema.enum && !schema.enum.includes(value)) throw new Error('Receipt constant');
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value) || schema.required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !Object.hasOwn(schema.properties, key))) throw new Error('Receipt fields');
    for (const key of Object.keys(value)) validate(value[key], schema.properties[key]);
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < schema.minItems || value.length > schema.maxItems) throw new Error('Receipt cases');
    for (const item of value) validate(item, schema.items);
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < schema.minLength || value.length > schema.maxLength || schema.pattern && !new RegExp(schema.pattern).test(value) || !value.trim() || /^(UNRUN|BLOCKED|unknown)$/i.test(value.trim())) throw new Error('Receipt text');
  } else if (schema.type === 'integer' && !Number.isSafeInteger(value)) throw new Error('Receipt integer');
}
function exactInput(values, pattern) {
  const present = values.filter(value => value !== undefined);
  if (!present.length || present.some(value => typeof value !== 'string' || !pattern.test(value) || value !== present[0])) throw new Error('Release input missing or conflicting');
  return present[0];
}

try {
  const args = process.argv.slice(2); const options = new Map();
  const allowed = ['--receipt', '--receipt-sha256', '--version', '--source-revision', '--tarball-sha256', '--skill-zip-sha256', '--bundle-digest', '--runtime-digest', '--checklist'];
  for (let index = 0; index < args.length; index += 2) { if (!allowed.includes(args[index]) || options.has(args[index]) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Invalid human gate option'); options.set(args[index], args[index + 1]); }
  // Checklist input is never a publish credential; require an independent receipt.
  if (!options.has('--receipt') || options.has('--checklist')) throw new Error('Independent receipt required');
  const version = exactInput([options.get('--version'), process.env.RELEASE_VERSION, JSON.parse(readFileSync(resolve(root, 'packages/cli/package.json'), 'utf8')).version], /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
  const revision = exactInput([options.get('--source-revision'), process.env.RELEASE_SOURCE_REVISION, process.env.GITHUB_SHA], /^[a-f0-9]{40}$/);
  const tarball = exactInput([options.get('--tarball-sha256'), process.env.RELEASE_SHA256], /^[a-f0-9]{64}$/);
  const skillZipSha256 = exactInput([options.get('--skill-zip-sha256'), process.env.RELEASE_SKILL_ZIP_SHA256], /^[a-f0-9]{64}$/);
  const bundleDigest = exactInput([options.get('--bundle-digest'), process.env.RELEASE_BUNDLE_DIGEST], /^[a-f0-9]{64}$/);
  const runtimeDigest = exactInput([options.get('--runtime-digest'), process.env.RELEASE_RUNTIME_DIGEST], /^[a-f0-9]{64}$/);
  const pin = exactInput([options.get('--receipt-sha256'), process.env.DESIGNCANVAS_ALPHA_RECEIPT_SHA256], /^[a-f0-9]{64}$/);
  const bytes = readReceipt(resolve(options.get('--receipt'))); const receiptSha256 = createHash('sha256').update(bytes).digest('hex');
  if (receiptSha256 !== pin) throw new Error('Receipt content pin');
  const receipt = strictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  validate(receipt, receiptSchema);
  const observations = { 'brief-confirmation': ['piSourceDiscovery', 'automaticPreparation', 'designReferences', 'exactBriefGate'], 'orca-studio-host': ['completeCopyColdStart', 'relocatedSkill', 'noNpmGlobalCliOrSource', 'bundledRuntime'], 'revision-checked-cli-mutation': ['canvasTextArtboardNote', 'undoRedo'], 'restart-reopen': ['cacheAndServiceIdentity'], 'application-source-unchanged': ['protectedFilesByteComparison'], 'claude-design-skill': ['authenticatedCompleteCopy'] };
  for (const item of receipt.cases) {
    const required = observations[item.id] ?? [];
    if (Object.keys(item.observations ?? {}).sort().join(',') !== [...required].sort().join(',')) throw new Error('Missing or misplaced cold-start evidence');
  }
  if (receipt.skillZipSha256 !== skillZipSha256 || receipt.bundleDigest !== bundleDigest || receipt.runtimeDigest !== runtimeDigest) throw new Error('Skill evidence mismatch');
  if (receipt.releaseVersion !== version || receipt.sourceRevision !== revision || receipt.tarballSha256 !== tarball || new Date(receipt.recordedAt).toISOString() !== receipt.recordedAt || new Set(receipt.cases.map(item => item.id)).size !== ids.length || ids.some(id => !receipt.cases.some(item => item.id === id))) throw new Error('Release evidence mismatch');
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: true, releaseVersion: version, sourceRevision: revision, tarballSha256: tarball, skillZipSha256, bundleDigest, runtimeDigest, buildKind: 'release', receiptFormatVersion: 3, receiptSha256, cases: ids }) + '\n');
} catch {
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, error: { code: 'HUMAN_RELEASE_GATE_BLOCKED', message: 'Pinned human evidence must match this audited release; do not publish' } }) + '\n'); process.exitCode = 1;
}
