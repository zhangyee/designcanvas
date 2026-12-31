import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { DesignCanvasError } from '@designcanvas/core';

/** Fixed Darwin C APIs through the same built-in JXA bridge used by core's
 * process-identity probe. No downloaded binary, compiler, renderer or eval input.
 * Variadic open/openat are used only for existing entries; mkstemp creates files.
 * Darwin stat is 144 bytes on both supported 64-bit ABIs. */
const script = String.raw`
ObjC.import('Foundation');
const signatures = {
  open: ['int', ['char *', 'int']], openat: ['int', ['int', 'char *', 'int']],
  mkdirat: ['int', ['int', 'char *', 'unsigned short']],
  fchdir: ['int', ['int']], getcwd: ['char *', ['void *', 'unsigned long']],
  mkstemp: ['int', ['void *']], write: ['long', ['int', 'void *', 'unsigned long']],
  pread: ['long', ['int', 'void *', 'unsigned long', 'long long']], fsync: ['int', ['int']],
  renameatx_np: ['int', ['int', 'char *', 'int', 'char *', 'unsigned int']],
  linkat: ['int', ['int', 'char *', 'int', 'char *', 'int']], unlinkat: ['int', ['int', 'char *', 'int']],
  __error: ['int *', []], close: ['int', ['int']],
  acl_get_fd_np: ['void *', ['int', 'int']], acl_valid: ['int', ['void *']],
  acl_get_entry: ['int', ['void *', 'int', 'void **']], acl_get_tag_type: ['int', ['void *', 'unsigned int *']],
  acl_get_permset_mask_np: ['int', ['void *', 'unsigned long long *']], acl_get_qualifier: ['void *', ['void *']],
  mbr_uuid_to_id: ['int', ['void *', 'unsigned int *', 'int *']], acl_init: ['void *', ['int']],
  acl_set_fd_np: ['int', ['int', 'void *', 'int']], acl_free: ['int', ['void *']]
};
Object.keys(signatures).forEach(name => ObjC.bindFunction(name, signatures[name]));
// Intel's unsuffixed stat symbols return a legacy inode layout. The Darwin SDK
// binds the same C prototypes to the INODE64 symbols on that architecture.
function bindStat(name, signature) {
  const inode64 = name + '$INODE64';
  try { ObjC.bindFunction(inode64, signature); }
  catch (_) { ObjC.bindFunction(name, signature); return $[name]; }
  return $[inode64];
}
const fstat = bindStat('fstat', ['int', ['int', 'void *']]);
const fstatat = bindStat('fstatat', ['int', ['int', 'char *', 'void *', 'int']]);
const handles = {};
function nullPointer(value) { return Ref.equals(value, null); }
function failure(errno) { throw { errno: Number(errno) || 0 }; }
function checked(value) { const number = Number(value); if (!Number.isSafeInteger(number)) failure(0); if (number < 0) failure($.__error()[0]); return number; }
function fd(value) { if (!Number.isSafeInteger(value) || !handles[value]) failure(0); return value; }
function name(value) { if (typeof value !== 'string' || !value || value === '.' || value === '..' || /[\/\0]/.test(value) || value.length > 255) failure(0); return value; }
function register(value) { const result = checked(value); handles[result] = true; return result; }
function encoded(data) { return ObjC.unwrap(data.base64EncodedStringWithOptions(0)); }
function data(value) { if (typeof value !== 'string' || value.length > 90000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) failure(0); const result = $.NSData.alloc.initWithBase64EncodedStringOptions(value, 0); if (!result || Number(result.length) > 65536) failure(0); return result; }
function acl(handle, clear) {
  if (clear) { const empty = $.acl_init(0); const error = $.__error()[0]; if (nullPointer(empty)) failure(error); try { checked($.acl_set_fd_np(handle, empty, 0x100)); } finally { $.acl_free(empty); } }
  let value = $.acl_get_fd_np(handle, 0x100); let aclError = $.__error()[0];
  // JXA can report transient EPERM on an unchanged descriptor. Repeat only the read.
  if (nullPointer(value) && aclError === 1) {
    value = $.acl_get_fd_np(handle, 0x100); aclError = $.__error()[0];
  }
  if (nullPointer(value)) { if (aclError === 2) return []; failure(aclError); }
  const entries = [];
  try {
    checked($.acl_valid(value)); let kind = 0;
    while (true) {
      const entry = Ref(); const result = $.acl_get_entry(value, kind, entry); const error = $.__error()[0];
      if (result !== 0) { if (error === 22) return entries; failure(error); }
      kind = -1; if (entries.length >= 4096) failure(0);
      const tag = Ref(); const mask = Ref(); checked($.acl_get_tag_type(entry[0], tag)); checked($.acl_get_permset_mask_np(entry[0], mask));
      let principal = null;
      if (Number(tag[0]) === 1) {
        const qualifier = $.acl_get_qualifier(entry[0]); const error = $.__error()[0]; if (nullPointer(qualifier)) failure(error);
        try { const id = Ref(); const type = Ref(); const result = $.mbr_uuid_to_id(qualifier, id, type); if (result === 0) principal = { id: String(id[0]), kind: Number(type[0]) }; }
        finally { $.acl_free(qualifier); }
      }
      entries.push({ tag: Number(tag[0]), mask: String(mask[0]), principal });
    }
  } finally { $.acl_free(value); }
}
// Fixed stat/ACL snapshots are compared inside the syscall owner. atime is
// excluded because descriptor reads may update it; ctime is checked before a
// swap and refreshed afterwards because rename itself can change ctime.
function snapshot(handle) {
  const stat = $.NSMutableData.dataWithLength(144); checked(fstat(fd(handle), stat.mutableBytes));
  return { stat: encoded(stat), acl: acl(handle, false) };
}
function equalStat(actual, expected, after) {
  const value = $.NSData.alloc.initWithBase64EncodedStringOptions(expected, 0);
  if (!value || Number(value.length) !== 144) failure(0);
  const ranges = [[0, 24], [48, after ? 16 : 32], [96, 8]];
  return ranges.every(range => actual.subdataWithRange($.NSMakeRange(range[0], range[1])).isEqualToData(value.subdataWithRange($.NSMakeRange(range[0], range[1]))));
}
function guard(handle, parent, entry, expected, after) {
  const held = $.NSMutableData.dataWithLength(144), named = $.NSMutableData.dataWithLength(144);
  checked(fstat(fd(handle), held.mutableBytes)); checked(fstatat(fd(parent), name(entry), named.mutableBytes, 0x20));
  if (!equalStat(held, expected.stat, after) || !equalStat(named, expected.stat, after) || JSON.stringify(acl(handle, false)) !== JSON.stringify(expected.acl)) failure(0);
}
function guardParent(handle, path, expected) {
  const stat = $.NSMutableData.dataWithLength(144); checked(fstat(fd(handle), stat.mutableBytes));
  // Directory times/link counts legitimately change while staging. Identity,
  // mode and owner plus ACL/path remain fixed authority.
  const original = $.NSData.alloc.initWithBase64EncodedStringOptions(expected.stat, 0);
  for (const range of [[0, 6], [8, 16]]) if (!stat.subdataWithRange($.NSMakeRange(range[0], range[1])).isEqualToData(original.subdataWithRange($.NSMakeRange(range[0], range[1])))) failure(0);
  if (JSON.stringify(acl(handle, false)) !== JSON.stringify(expected.acl)) failure(0);
  checked($.fchdir(fd(handle))); const buffer = $.NSMutableData.dataWithLength(4096);
  if (String($.getcwd(buffer.mutableBytes, 4096)) !== path) failure(0);
}
function execute(request) {
  const handle = request.fd;
  switch (request.op) {
    case 'snapshot': return snapshot(fd(handle));
    case 'swap': {
      if (!Array.isArray(request.parents) || request.parents.length > 4096) failure(0);
      request.parents.forEach(parent => guardParent(fd(parent.fd), parent.path, parent.snapshot));
      guardParent(fd(handle), request.sourcePath, request.sourceParent);
      guardParent(fd(request.destinationFd), request.destinationPath, request.destinationParent);
      guard(fd(request.sourceFd), fd(handle), request.name, request.source, false);
      guard(fd(request.targetFd), fd(request.destinationFd), request.destination, request.target, false);
      checked($.renameatx_np(fd(handle), name(request.name), fd(request.destinationFd), name(request.destination), 0x2));
      try {
        guard(fd(request.sourceFd), fd(request.destinationFd), request.destination, request.source, true);
        guard(fd(request.targetFd), fd(handle), request.name, request.target, true);
        return { verified: true, source: snapshot(request.sourceFd), target: snapshot(request.targetFd) };
      } catch (_) { return { verified: false }; }
    }
    case 'root': return register($.open('/', 0x100000 | 0x100 | 0x1000000));
    case 'open': return register($.openat(fd(handle), name(request.name), 0x100 | 0x4 | 0x1000000 | (request.directory === true ? 0x100000 : 0)));
    case 'openParent': return register($.openat(fd(handle), '..', 0x100000 | 0x100 | 0x1000000));
    case 'mkdir': checked($.mkdirat(fd(handle), name(request.name), 448)); return null;
    case 'stat': { const result = $.NSMutableData.dataWithLength(144); checked(fstat(fd(handle), result.mutableBytes)); return encoded(result); }
    case 'statat': { const result = $.NSMutableData.dataWithLength(144); checked(fstatat(fd(handle), name(request.name), result.mutableBytes, 0x20)); return encoded(result); }
    case 'path': { checked($.fchdir(fd(handle))); const buffer = $.NSMutableData.dataWithLength(4096); const path = $.getcwd(buffer.mutableBytes, 4096); const error = $.__error()[0]; if (!String(path).startsWith('/')) failure(error); return String(path); }
    case 'acl': return acl(fd(handle), false);
    case 'clearAcl': return acl(fd(handle), true);
    case 'temporary': {
      checked($.fchdir(fd(handle)));
      const template = $.NSMutableData.dataWithData($('payload-XXXXXX\0').dataUsingEncoding(4));
      const file = register($.mkstemp(template.mutableBytes));
      return { fd: file, name: ObjC.unwrap($.NSString.alloc.initWithDataEncoding(template, 4)).split('\0')[0] };
    }
    case 'write': {
      const bytes = data(request.data); let offset = 0;
      while (offset < Number(bytes.length)) {
        const part = bytes.subdataWithRange($.NSMakeRange(offset, Number(bytes.length) - offset));
        const result = Number($.write(fd(handle), part.bytes, part.length)); const error = $.__error()[0];
        if (result < 0 && error === 4) continue; if (!Number.isSafeInteger(result) || result <= 0) failure(error); offset += result;
      }
      return offset;
    }
    case 'read': {
      if (!Number.isSafeInteger(request.offset) || request.offset < 0 || !Number.isSafeInteger(request.size) || request.size < 0 || request.size > 65536) failure(0);
      const buffer = $.NSMutableData.dataWithLength(request.size); let result;
      do { result = Number($.pread(fd(handle), buffer.mutableBytes, request.size, request.offset)); } while (result < 0 && $.__error()[0] === 4);
      checked(result); return encoded(buffer.subdataWithRange($.NSMakeRange(0, result)));
    }
    case 'sync': { let result; do { result = $.fsync(fd(handle)); } while (result !== 0 && $.__error()[0] === 4); checked(result); return null; }
    // Darwin sys/stdio.h: RENAME_EXCL = 0x00000004, available since macOS 10.12.
    case 'renameExclusive': {
      if (request.parentPath !== undefined) {
        checked($.fchdir(fd(handle))); const path = $.NSMutableData.dataWithLength(4096);
        if (String($.getcwd(path.mutableBytes, 4096)) !== request.parentPath) failure(0);
      }
      if (request.sourceFd !== undefined) {
        const held = $.NSMutableData.dataWithLength(144), named = $.NSMutableData.dataWithLength(144);
        checked(fstat(fd(request.sourceFd), held.mutableBytes)); checked(fstatat(fd(handle), name(request.name), named.mutableBytes, 0x20));
        // Darwin stat dev (4 bytes) and inode (8 bytes); compare in the syscall
        // owner after receiving the request, not only in the Node preflight.
        if (!held.subdataWithRange($.NSMakeRange(0, 4)).isEqualToData(named.subdataWithRange($.NSMakeRange(0, 4))) || !held.subdataWithRange($.NSMakeRange(8, 8)).isEqualToData(named.subdataWithRange($.NSMakeRange(8, 8)))) failure(0);
      }
      checked($.renameatx_np(fd(handle), name(request.name), fd(request.destinationFd), name(request.destination), 0x4)); return null;
    }
    case 'link': checked($.linkat(fd(handle), name(request.name), fd(request.destinationFd), name(request.destination), 0)); return null;
    case 'unlink':
      if (request.sourceFd !== undefined) guard(fd(request.sourceFd), fd(handle), request.name, request.source, false);
      checked($.unlinkat(fd(handle), name(request.name), request.directory === true ? 0x80 : 0)); return null;
    case 'release': checked($.close(fd(handle))); delete handles[handle]; return null;
    case 'close': return null;
    default: failure(0);
  }
}
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput; const output = $.NSFileHandle.fileHandleWithStandardOutput;
  let pending = ''; let closed = false;
  try {
    while (!closed) {
      const chunk = input.availableData; if (!Number(chunk.length)) break;
      pending += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(chunk, 4)); if (pending.length > 262144) break;
      let newline;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
        let response;
        try {
          const bytes = $.NSData.alloc.initWithBase64EncodedStringOptions(line, 0);
          const request = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(bytes, 4)));
          const result = execute(request); response = { ok: true, result }; closed = request.op === 'close';
        } catch (error) { response = { ok: false, errno: Number(error.errno) || 0 }; }
        output.writeData($(JSON.stringify(response) + '\n').dataUsingEncoding(4));
        if (closed) break;
      }
    }
  } finally { Object.keys(handles).forEach(value => $.close(Number(value))); }
}
`;
export class BridgeError extends Error { constructor(readonly errno: number) { super('Filesystem operation failed'); } }
export function filesystemBridge() {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch)) throw new DesignCanvasError('UNSUPPORTED_PLATFORM', 'Export requires supported macOS system filesystem services');
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.resume();
  let dead = false; let closing = false; let received = 0;
  let pending: { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout } | undefined;
  const unavailable = () => new DesignCanvasError('FILESYSTEM_BRIDGE_LOST', 'The export filesystem service stopped; output cleanup could not be verified');
  const fail = () => { dead = true; if (pending) { clearTimeout(pending.timer); pending.reject(unavailable()); pending = undefined; } };
  child.once('error', fail); child.once('exit', fail); child.stdin.on('error', fail);
  child.stdout.on('data', (bytes: Buffer) => { received += bytes.length; if (received > 1024 * 1024) { fail(); child.kill(); } });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    const current = pending; if (!current) return; pending = undefined; clearTimeout(current.timer); received = 0;
    try {
      const reply = JSON.parse(line) as { ok?: unknown; result?: unknown; errno?: unknown };
      if (reply.ok === true && Object.hasOwn(reply, 'result')) current.resolve(reply.result);
      else if (reply.ok === false && Number.isSafeInteger(reply.errno)) current.reject(new BridgeError(Number(reply.errno)));
      else { fail(); current.reject(unavailable()); child.kill(); }
    } catch { fail(); current.reject(unavailable()); child.kill(); }
  });
  let queue = Promise.resolve();
  function request<T>(operation: Record<string, unknown>): Promise<T> {
    const result = queue.then(() => new Promise<T>((resolve, reject) => {
      if (dead || closing && operation.op !== 'close') { reject(unavailable()); return; }
      const encoded = Buffer.from(JSON.stringify(operation)).toString('base64') + '\n';
      if (encoded.length > 262144) { reject(new DesignCanvasError('INVALID_INPUT', 'Filesystem request exceeds its bounded protocol')); return; }
      pending = { resolve: value => resolve(value as T), reject, timer: setTimeout(() => {
        // A dead/unresponsive descriptor owner cannot promise rollback. Callers
        // preserve every potentially affected destination as uncertainty.
        fail(); child.kill();
      }, 10_000) };
      child.stdin.write(encoded);
    }));
    queue = result.then(() => undefined, () => undefined); return result;
  }
  return { request, async close() { if (closing) return; closing = true; if (!dead) { try { await request({ op: 'close' }); } catch { /* Explicit failure was already reported by the owning operation. */ } } child.stdin.end(); lines.close(); if (!dead) child.kill(); } };
}
