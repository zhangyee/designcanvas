import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DesignCanvasError } from './errors.js';
import { UuidSchema } from './schema.js';

export interface ProcessIdentity { bootId: string | null; startedAt: string }
export type ProcessIdentityProbe = (pids: readonly number[]) => Promise<ReadonlyMap<number, ProcessIdentity | null>>;
const exec = promisify(execFile);
// A sandbox denial can throw synchronously from spawn, even with promisified execFile.
async function probeOutput(command: string, args: string[], maxBuffer: number): Promise<string> {
  const { stdout } = await exec(command, args, { timeout: 2_000, maxBuffer, env: { ...process.env, LC_ALL: 'C' } });
  return stdout;
}
const unavailable = (message = 'Cannot verify the macOS process start time. Check access to osascript and proc_pidinfo before retrying.') =>
  new DesignCanvasError('LOCK_IDENTITY_UNAVAILABLE', message, { retryable: true });
export function validProcessIdentity(value: unknown): value is ProcessIdentity {
  if (typeof value !== 'object' || value === null) return false;
  const identity = value as ProcessIdentity;
  return (identity.bootId === null || UuidSchema.safeParse(identity.bootId).success) && typeof identity.startedAt === 'string' && /^[1-9]\d{0,11}:(0|[1-9]\d{0,5})$/.test(identity.startedAt);
}

/** Compare observations of the same PID. Missing boot evidence can never prove death. */
export function processIdentityChanged(a: ProcessIdentity, b: ProcessIdentity): boolean {
  return a.startedAt !== b.startedAt || (a.bootId !== null && b.bootId !== null && a.bootId !== b.bootId);
}

// Foundation's C bridge calls the public libproc API. This uses built-in macOS
// executables, not Apple Events, GUI automation, a compiler, or a network service.
// proc_bsdinfo in <sys/proc_info.h> is 136 bytes on both supported 64-bit ABIs:
// pbi_pid at 12; uint64 pbi_start_tvsec/pbi_start_tvusec at 120/128.
const nativeProbe = `
ObjC.import('Foundation');
ObjC.bindFunction('dlopen', ['void *', ['char *', 'int']]);
$.dlopen('/usr/lib/libproc.dylib', 2);
ObjC.bindFunction('proc_pidinfo', ['int', ['int', 'int', 'unsigned long long', 'void *', 'int']]);
function run(argv) {
  return JSON.stringify(argv.map(function (argument) {
    const pid = Number(argument);
    const buffer = $.NSMutableData.dataWithLength(136);
    const count = $.proc_pidinfo(pid, 3, 0, buffer.mutableBytes, 136);
    return [pid, count, count === 136 ? ObjC.unwrap(buffer.base64EncodedStringWithOptions(0)) : null];
  }));
}`;
let boot: Promise<string | null> | undefined;
let ownIdentity: ProcessIdentity | undefined;
async function bootIdentity(): Promise<string | null> {
  boot ??= probeOutput('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], 1_024).then(stdout => {
    const id = stdout.trim().toLowerCase();
    // macOS can silently omit a sandbox-filtered key even on exit 0.
    if (!id) return null;
    if (!UuidSchema.safeParse(id).success) throw unavailable('sysctl returned an invalid kern.bootsessionuuid. Retry after checking the macOS boot identity.');
    return id;
  }).catch((error: NodeJS.ErrnoException & { stderr?: string }) => {
    if (error.code === 'EPERM' || error.code === 'EACCES' || /operation not permitted|permission denied/i.test(error.stderr ?? '')) return null;
    boot = undefined;
    if (error instanceof DesignCanvasError) throw error;
    throw unavailable('Failed to read kern.bootsessionuuid. Check that /usr/sbin/sysctl is available and retry.');
  });
  return boot;
}
/** null is unobservable, never proof of death; callers must fail closed if PID is live. */
export const readProcessIdentities: ProcessIdentityProbe = async pids => {
  try {
    if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch)) throw unavailable('Process locks require macOS on arm64 or x64.');
    if (pids.some(pid => !Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff)) throw unavailable();
    const result = new Map<number, ProcessIdentity | null>();
    const pending = [...new Set(pids)].filter(pid => {
      if (pid === process.pid && ownIdentity) { result.set(pid, ownIdentity); return false; }
      return true;
    });
    if (!pending.length) return result;
    const [bootId, stdout] = await Promise.all([
      bootIdentity(),
      probeOutput('/usr/bin/osascript', ['-l', 'JavaScript', '-e', nativeProbe, ...pending.map(String)], 1_048_576),
    ]);
    const records: unknown = JSON.parse(stdout);
    if (!Array.isArray(records) || records.length !== pending.length) throw unavailable();
    for (const [index, record] of records.entries()) {
      if (!Array.isArray(record) || record.length !== 3 || record[0] !== pending[index]) throw unavailable();
      const [pid, count, data] = record as [number, unknown, unknown];
      if (count === 0 && data === null) { result.set(pid, null); continue; }
      if (count !== 136 || typeof data !== 'string') throw unavailable();
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length !== 136 || bytes.toString('base64') !== data || bytes.readUInt32LE(12) !== pid) throw unavailable();
      const seconds = bytes.readBigUInt64LE(120);
      const microseconds = bytes.readBigUInt64LE(128);
      if (seconds === 0n || seconds > 999_999_999_999n || microseconds >= 1_000_000n) throw unavailable();
      const identity = { bootId, startedAt: `${seconds}:${microseconds}` };
      result.set(pid, identity);
      // Only our own identity is stable for this module's lifetime. Never cache peer PIDs here.
      if (pid === process.pid) ownIdentity = identity;
    }
    return result;
  } catch (error) {
    if (error instanceof DesignCanvasError) throw error;
    throw unavailable();
  }
};
