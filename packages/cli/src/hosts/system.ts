import { execFile } from 'node:child_process';
import { DesignCanvasError } from '@designcanvas/core';

// Use Launch Services without putting the one-time credential in argv or a file.
const script = `
ObjC.import('AppKit');
const bytes = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const url = $.NSURL.URLWithString($.NSString.alloc.initWithDataEncoding(bytes, $.NSUTF8StringEncoding));
if (!$.NSWorkspace.sharedWorkspace.openURL(url)) throw Error('Launch failed');
`;

export async function openInSystemBrowser(url: string, port: number): Promise<void> {
  const prefix = `http://127.0.0.1:${port}/open?t=`;
  if (!url.startsWith(prefix) || !/^[A-Za-z0-9_-]{43}$/.test(url.slice(prefix.length))) {
    throw new DesignCanvasError('OPEN_FAILED', 'Invalid local Studio launch URL');
  }
  await new Promise<void>((resolve, reject) => {
    const fail = () => reject(new DesignCanvasError('OPEN_FAILED', 'Could not open Studio in the default macOS browser. Check your default browser and try again.', { retryable: true }));
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout: 5000 }, error => error ? fail() : resolve());
    child.stdin!.on('error', fail).end(url);
  });
}
