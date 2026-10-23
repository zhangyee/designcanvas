#!/usr/bin/env node
import { appendFileSync, chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const args = process.argv.slice(2);
const log = process.env.FAKE_ORCA_LOG;
const mode = process.env.FAKE_ORCA_MODE ?? 'create';
// Navigation credentials belong only to the child process memory/pipe.
const redactUrl = value => { const url = new URL(value); if (!url.search && !url.hash && !url.username && !url.password) return url.href; url.username = ''; url.password = ''; url.search = '?t=REDACTED'; url.hash = ''; return url.href; };
if (log) appendFileSync(log, JSON.stringify(args.map((arg, index) => args[index - 1] === '--url' ? redactUrl(arg) : arg)) + '\n', { mode: 0o600 });
const flag = name => args[args.indexOf(name) + 1];
const emit = result => { process.stdout.write(JSON.stringify({ ok: true, result })); };
const fail = code => { process.stdout.write(JSON.stringify({ ok: false, error: { code, message: 'http://127.0.0.1:5100/open?t=SECRET_FROM_ERROR' } })); process.stderr.write('http://127.0.0.1:5100/open?t=SECRET_FROM_ERROR'); process.exitCode = 1; };
const statePath = log + '.state';
let state = {}; try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch {}
const writeState = () => { writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 }); chmodSync(statePath, 0o600); };
const tabUrl = () => state.pendingOpen ? state.origin + '/open?t=REDACTED' : state.url;
if (args[0] === '--version') process.stdout.write('1.4.237\n');
else if (args.includes('--help')) { process.stdout.write(mode === 'unsupported' ? 'Usage: orca command --json' : 'Options: --page <id> --json'); }
else if (mode === 'dead') fail('browser_host_unavailable');
else if (mode === 'malformed') process.stdout.write('http://127.0.0.1:5100/open?t=SECRET_FROM_ERROR');
else if (mode === 'hang') await new Promise(() => setInterval(() => {}, 1000));
else if (mode === 'current-fails' && flag('--worktree') === 'current') fail('worktree_not_found');
else if (mode === 'list-current-fails' && args[0] === 'tab' && args[1] === 'list' && flag('--worktree') === 'current') fail('worktree_not_found');
else if (args[0] === 'worktree') emit({ worktree: { id: 'worktree-1', hostId: mode === 'remote' ? 'ssh:remote' : 'local', identity: { key: 'wt2:local:instance', executionHostId: mode === 'remote' ? 'ssh:remote' : 'local', instanceId: 'instance' }, path: mode === 'nested-project' ? dirname(process.env.FAKE_ORCA_PROJECT) : mode === 'wrong-current' && flag('--worktree') === 'current' ? '/other/project' : (flag('--worktree').startsWith('path:') ? flag('--worktree').slice(5) : (process.env.FAKE_ORCA_PROJECT ?? process.cwd())) } });
else if (args[0] === 'tab' && args[1] === 'list') emit({ tabs: [
  { index: 0, browserPageId: 'unrelated-page', title: 'Unrelated', url: 'http://127.0.0.1:1/studio', active: false, worktreeId: 'worktree-1' },
  ...(tabUrl() || mode === 'reuse' ? [{ index: 1, browserPageId: 'page-1', title: 'DesignCanvas', url: tabUrl() ?? 'http://127.0.0.1:5100/studio', active: true, worktreeId: 'worktree-1' }] : []),
] });
else if (args[0] === 'tab' && args[1] === 'create') {
  if (mode === 'failed') fail('browser_navigation_failed');
  else {
    const url = flag('--url');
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
else if (args[0] === 'tab' && args[1] === 'show') emit({ tab: { browserPageId: flag('--page'), title: 'DesignCanvas', url: tabUrl(), active: true, worktreeId: 'worktree-1' } });
else if (args[0] === 'tab' && args[1] === 'close') { if (mode === 'close-fails') fail('browser_host_unavailable'); else { state = {}; writeState(); emit({ closed: true }); } }
else fail('unknown_command');
