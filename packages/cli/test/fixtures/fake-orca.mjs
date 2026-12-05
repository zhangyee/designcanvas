#!/usr/bin/env node
import { appendFileSync, chmodSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
function calibrationPng(width, height, fault = '', rgba = false, filter = 0, quantum = 1) {
  const unitsX = width / quantum, unitsY = height / quantum; const columns = Math.min(3, unitsX); const rows = Math.min(3, unitsY); const channels = rgba ? 4 : 3;
  const stride = width * channels; const pixels = Buffer.alloc((stride + 1) * height);
  let previous = Buffer.alloc(stride);
  const paeth = (a, b, c) => { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(stride);
    for (let x = 0; x < width; x++) {
      const sx = fault === 'repeat-x' ? x % Math.max(1, Math.floor(width / 3)) : x;
      const sy = fault === 'repeat-y' ? y % Math.max(1, Math.floor(height / 3)) : y;
      let column = Math.min(columns - 1, Math.ceil((Math.floor(sx / quantum) + 1) * columns / unitsX) - 1);
      let band = Math.min(rows - 1, Math.ceil((Math.floor(sy / quantum) + 1) * rows / unitsY) - 1);
      if (fault === 'missing-corner' && column === columns - 1 && band === rows - 1) { column = 0; band = 0; }
      if (fault === 'swapped-corner' && column === 0 && band === 0) { column = columns - 1; band = rows - 1; }
      const gray = Math.min(255, (band * 3 + column) * 32);
      row[x * channels] = gray; row[x * channels + 1] = gray; row[x * channels + 2] = gray;
      if (rgba) row[x * channels + 3] = 255;
    }
    const offset = y * (stride + 1); pixels[offset] = filter;
    for (let i = 0; i < stride; i++) {
      const a = i < channels ? 0 : row[i - channels], b = previous[i], c = i < channels ? 0 : previous[i - channels];
      pixels[offset + i + 1] = row[i] - ([0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter] ?? 0);
    }
    previous = row;
  }
  const crc = bytes => { let n = 0xffffffff; for (const byte of bytes) { n ^= byte; for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0); } return (n ^ 0xffffffff) >>> 0; };
  const chunk = (name, body) => { const type = Buffer.from(name), length = Buffer.alloc(4), checksum = Buffer.alloc(4); length.writeUInt32BE(body.length); checksum.writeUInt32BE(crc(Buffer.concat([type, body]))); return Buffer.concat([length, type, body, checksum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = rgba ? 6 : 2;
  if (fault === 'palette') header[9] = 3;
  if (fault === 'interlaced') header[12] = 1;
  if (fault === 'filter') pixels[0] = 5;
  const data = fault === 'overflow' ? Buffer.concat([pixels, Buffer.alloc(1024 * 1024)]) : fault === 'truncated' ? pixels.subarray(0, pixels.length - 1) : pixels;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}

const args = process.argv.slice(2);
const log = process.env.FAKE_ORCA_LOG;
const mode = process.env.FAKE_ORCA_MODE ?? 'create';
const folderWorkspace = process.env.FAKE_ORCA_CONTEXT_KIND === 'folder';
const workspaceId = folderWorkspace ? 'folder-1' : 'worktree-1';
// Navigation credentials belong only to the child process memory/pipe.
const redactUrl = value => { const url = new URL(value); url.pathname = url.pathname.replace(/\/e\/[^/]+\//, '/e/REDACTED/'); if (!url.search && !url.hash && !url.username && !url.password) return url.href; url.username = ''; url.password = ''; url.search = '?t=REDACTED'; url.hash = ''; return url.href; };
if (log) appendFileSync(log, JSON.stringify(args.map((arg, index) => ['--url', '--expect-url'].includes(args[index - 1]) ? redactUrl(arg) : arg)) + '\n', { mode: 0o600 });
const flag = name => args[args.indexOf(name) + 1];
const emit = result => { process.stdout.write(JSON.stringify({ ok: true, result })); };
const fail = code => { process.stdout.write(JSON.stringify({ ok: false, error: { code, message: 'http://127.0.0.1:5100/open?t=SECRET_FROM_ERROR' } })); process.stderr.write('http://127.0.0.1:5100/open?t=SECRET_FROM_ERROR'); process.exitCode = 1; };
const statePath = log + '.state';
let state = {}; try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch {}
const writeState = () => { writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 }); chmodSync(statePath, 0o600); };
const tabUrl = () => state.pendingOpen ? state.origin + '/open?t=REDACTED' : state.url;
if (args[0] === '--version') process.stdout.write('1.4.237\n');
else if (args.includes('--help')) { process.stdout.write(mode === 'unsupported' ? 'Usage: orca command --json' : 'Options: --page <id> --width <n> --height <n> --scale <n> --load <state> --fn <expression> --format <format> --json'); }
else if (mode === 'dead') fail('browser_host_unavailable');
else if (mode === 'malformed') process.stdout.write('http://127.0.0.1:5100/open?t=SECRET_FROM_ERROR');
else if (mode === 'hang') await new Promise(() => setInterval(() => {}, 1000));
else if (args[0] === 'goto' && (mode.startsWith('export') || new URL(flag('--url')).pathname.startsWith('/e/'))) {
  if (mode === 'export-fetch-assets' && !new URL(flag('--url')).pathname.includes('/_capture/')) {
    const response = await fetch(flag('--url')); if (!response.ok) throw Error('Synthetic staging navigation failed');
    const html = await response.text();
    const assets = [...new Set([...html.matchAll(/(?:src|href)=["']([^"']*\/assets\/[a-f0-9]{64})["']/g)].map(match => match[1]))];
    for (const asset of assets) {
      const result = await fetch(new URL(asset, flag('--url'))); if (!result.ok) throw Error('Synthetic staged asset failed');
      await result.arrayBuffer(); if (log) appendFileSync(log + '.assets', 'asset fetched\n');
    }
  }
  let stagedHtml = '';
  if (/\/[a-f0-9-]{36}\.dc\.html$/.test(new URL(flag('--url')).pathname)) { const staged = await fetch(flag('--url')); stagedHtml = await staged.text(); }
  state.captions = [...stagedHtml.matchAll(/<section data-caption="(\d+)" style="left:([\d.]+)px;top:([\d.]+)px;max-width:([\d.]+)px;height:([\d.]+)px"/g)].map(match => ({ index: Number(match[1]), x: Number(match[2]), y: Number(match[3]), width: Math.min(300, Number(match[4])), height: Number(match[5]) }));
  state.exportUrl = redactUrl(flag('--url')); writeState(); emit({ url: flag('--url') });
}
else if ((mode.startsWith('export') || mode === 'create') && args[0] === 'viewport') { state.width = Number(flag('--width')); state.height = Number(flag('--height')); state.scale = Number(flag('--scale')); writeState(); emit({ width: state.width, height: state.height, deviceScaleFactor: state.scale, mobile: false }); }
else if ((mode.startsWith('export') || mode === 'create') && args[0] === 'wait') {
  const ready = !args.includes('--fn') || runInNewContext(flag('--fn'), { document: { readyState: 'complete', images: [{ complete: true, naturalWidth: mode === 'export-images-pending' ? 0 : 400 }], fonts: { status: mode === 'export-fonts-pending' ? 'loading' : 'loaded' } } });
  if (!ready || mode === 'export-timeout' || mode === 'export-retry' && !state.retried) { state.retried = true; writeState(); fail('browser_timeout'); } else emit({ loaded: true }); }
else if ((mode.startsWith('export') || mode === 'create') && args[0] === 'full-screenshot') {
  if (mode === 'export-unsupported') emit({ path: '/secret/path' });
  else {
    const width = (state.width ?? 400) * (state.scale ?? 1) + (['export-mismatch', 'export-file-mismatch'].includes(mode) ? 1 : 0); const height = (state.height ?? 300) * (state.scale ?? 1);
    const crc = bytes => { let n = 0xffffffff; for (const byte of bytes) { n ^= byte; for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0); } return (n ^ 0xffffffff) >>> 0; };
    const chunk = (name, body) => { const type = Buffer.from(name); const length = Buffer.alloc(4); length.writeUInt32BE(body.length); const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc(Buffer.concat([type, body]))); return Buffer.concat([length, type, body, checksum]); };
    const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
    let png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height))), ...(mode === 'export-large' ? [chunk('tEXt', Buffer.alloc(800001, 65))] : []), chunk('IEND', Buffer.alloc(0))]);
    if (state.exportUrl?.includes('/_capture/') || mode.startsWith('export-calibration-')) png = calibrationPng(width, height, mode === 'export-calibration-first' ? (state.width === 800 ? 'repeat-x' : '') : mode.replace('export-calibration-', ''), process.env.FAKE_ORCA_CALIBRATION_RGBA === '1', Number(process.env.FAKE_ORCA_CALIBRATION_FILTER ?? 0), Math.max(1, state.scale ?? 1));
    if (['export-invalid', 'export-file-invalid'].includes(mode)) png[40] ^= 1;
    if (mode.startsWith('export-file')) {
      const directory = join(tmpdir(), 'orca-browser-screenshots'); mkdirSync(directory, { recursive: true, mode: 0o700 });
      const path = join(directory, randomUUID() + '-screenshot.png'); writeFileSync(path, png, { flag: 'wx', mode: 0o600 });
      if (log) appendFileSync(log + '.files', path + '\n');
      emit({ path, format: 'png', expiresAt: new Date(Date.now() + 60000).toISOString() });
    } else emit({ data: png.toString('base64'), format: 'png' });
  }
}
else if (args[0] === 'eval' && mode.startsWith('export')) {
  if (mode === 'export-caption-fail' || redactUrl(flag('--expect-url')) !== state.exportUrl) fail('browser_expected_url_mismatch');
  else emit({ result: JSON.stringify(mode === 'export-caption-invalid' ? [{ index: 999 }] : state.captions) });
}
else if (mode === 'current-fails' && flag('--worktree') === 'current') fail('worktree_not_found');
else if (mode === 'list-current-fails' && args[0] === 'tab' && args[1] === 'list' && flag('--worktree') === 'current') fail('worktree_not_found');
else if (args[0] === 'worktree') emit({ worktree: { id: workspaceId, hostId: mode === 'remote' ? 'ssh:remote' : 'local', ...(folderWorkspace ? {} : { identity: { key: 'wt2:local:instance', executionHostId: mode === 'remote' ? 'ssh:remote' : 'local', instanceId: 'instance' } }), path: mode === 'nested-project' ? dirname(process.env.FAKE_ORCA_PROJECT) : mode === 'unrelated-project' || mode === 'wrong-current' && flag('--worktree') === 'current' ? '/other/project' : (flag('--worktree').startsWith('path:') ? flag('--worktree').slice(5) : (process.env.FAKE_ORCA_PROJECT ?? process.cwd())) } });
else if (args[0] === 'tab' && args[1] === 'list') emit({ tabs: [
  { index: 0, browserPageId: 'unrelated-page', title: 'Unrelated', url: 'http://127.0.0.1:1/studio', active: false, worktreeId: workspaceId },
  ...(tabUrl() || mode === 'reuse' ? [{ index: 1, browserPageId: 'page-1', title: 'DesignCanvas', url: tabUrl() ?? 'http://127.0.0.1:5100/studio', active: true, worktreeId: workspaceId }] : []),
] });
else if (args[0] === 'tab' && args[1] === 'create') {
  if (mode === 'failed') fail('browser_navigation_failed');
  else {
    const url = flag('--url');
    if (url === 'about:blank' && (mode.startsWith('export') || state.url)) { state.exportPageId = 'export-page'; state.exportUrl = url; writeState(); emit({ browserPageId: state.exportPageId }); process.exit(0); }
    if (url === 'about:blank') state = { url };
    else {
      state = { pendingOpen: true, origin: new URL(url).origin };
      // Installed Orca create navigates /open -> /studio -> /open again.
      // Reproduce that actual server/auth behavior without persisting the URL.
      if (process.env.FAKE_ORCA_REDEEM === '1') {
        const first = await fetch(url, { redirect: 'manual' });
        const cookie = first.headers.get('set-cookie')?.split(';')[0];
        const studio = await fetch(new URL(first.headers.get('location'), url), { headers: { cookie }, redirect: 'manual' });
        const repeated = await fetch(url, { redirect: 'manual' });
        state.createNavigation = { redemptionStatus: first.status, studioStatus: studio.status, revisitStatus: repeated.status };
      }
    }
    writeState(); emit({ browserPageId: 'page-1' });
  }
}
else if (args[0] === 'goto') {
  if (mode === 'failed' || mode === 'goto-fails') { fail('browser_navigation_failed'); }
  else {
    const url = flag('--url');
    if (mode !== 'timeout' && process.env.FAKE_ORCA_REDEEM === '1') {
      const response = await fetch(url, { redirect: 'manual' });
      if (response.status !== 303) throw new Error('Fake browser could not redeem token');
      const replay = await fetch(url, { redirect: 'manual' });
      state.redemption = { status: response.status, replayStatus: replay.status };
      state.cookie = response.headers.get('set-cookie')?.split(';')[0];
      state.url = new URL(response.headers.get('location'), url).href; delete state.pendingOpen; delete state.origin;
    } else if (mode === 'timeout') { state = { pendingOpen: true, origin: new URL(url).origin }; }
    else state.url = new URL('/studio', url).href;
    writeState();
    emit(args[0] === 'goto' ? { url, title: 'DesignCanvas' } : { browserPageId: 'page-1' });
  }
}
else if (args[0] === 'tab' && args[1] === 'show') emit({ tab: { browserPageId: flag('--page'), title: 'DesignCanvas', url: process.env.FAKE_ORCA_TAB_URL ?? (flag('--page') === state.exportPageId ? state.exportUrl : tabUrl()), active: true, worktreeId: workspaceId } });
else if (args[0] === 'tab' && args[1] === 'close') { if (mode === 'close-fails') fail('browser_host_unavailable'); else { if (flag('--page') === state.exportPageId) { delete state.exportPageId; delete state.exportUrl; } else state = {}; writeState(); emit({ closed: true }); } }
else fail('unknown_command');
