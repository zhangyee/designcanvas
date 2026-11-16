import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { DesignCanvasError } from '@designcanvas/core';

// Fixed built-in system bridge, separate from the descriptor owner's 10s timer.
// No user input enters executable arguments or the JXA program.
const script = String.raw`
ObjC.import('AppKit');
function run() {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1);
  const panel = $.NSOpenPanel.openPanel;
  panel.canChooseDirectories = true;
  panel.canChooseFiles = false;
  panel.allowsMultipleSelection = false;
  panel.canCreateDirectories = false;
  panel.title = $('Choose export folder');
  app.activateIgnoringOtherApps(true);
  const accepted = Number(panel.runModal) === 1;
  return JSON.stringify({ directory: accepted ? ObjC.unwrap(panel.URL.path) : null });
}
`;
const failed = () => new DesignCanvasError('DIRECTORY_CHOOSER_FAILED', 'The system folder chooser could not complete. Choose a folder again.');
/** Controlled subprocess seam; production always supplies the fixed system helper below. */
export function runDirectoryChooser(start: () => ChildProcessWithoutNullStreams, signal?: AbortSignal, deadlineMs = 5 * 60_000): Promise<{ directory: string | null }> {
  const aborted = () => new DesignCanvasError('DIRECTORY_CHOOSER_ABORTED', 'Folder selection was interrupted. Choose a folder again.');
  if (signal?.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams;
    try { child = start(); } catch { reject(failed()); return; }
    let error: Error | undefined; let bytes = 0; const output: Buffer[] = [];
    const stop = (reason: Error) => { error ??= reason; child.kill('SIGKILL'); };
    const onAbort = () => stop(aborted());
    const timer = setTimeout(() => stop(new DesignCanvasError('DIRECTORY_CHOOSER_TIMEOUT', 'Folder selection timed out. Choose a folder again.')), deadlineMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdin.on('error', () => stop(failed())); child.stdin.end(); child.stderr.resume();
    child.once('error', () => { error ??= failed(); });
    child.stdout.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > 16 * 1024) stop(failed()); else output.push(chunk); });
    child.once('close', code => {
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
      if (error || code !== 0) { reject(error ?? failed()); return; }
      try {
        const result: unknown = JSON.parse(Buffer.concat(output).toString('utf8'));
        if (!result || typeof result !== 'object' || Object.keys(result).length !== 1 || !('directory' in result) || !(result.directory === null || typeof result.directory === 'string' && result.directory.startsWith('/') && !result.directory.includes('\0') && Buffer.byteLength(result.directory) <= 4096)) throw failed();
        resolve({ directory: result.directory as string | null });
      } catch { reject(failed()); }
    });
    if (signal?.aborted) onAbort();
  });
}
export function chooseExportDirectory(signal?: AbortSignal): Promise<{ directory: string | null }> {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch)) return Promise.reject(new DesignCanvasError('UNSUPPORTED_PLATFORM', 'Folder selection requires supported macOS system services'));
  return runDirectoryChooser(() => spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { shell: false, stdio: ['pipe', 'pipe', 'pipe'] }), signal);
}
