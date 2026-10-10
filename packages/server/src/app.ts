import { Hono } from 'hono';
import { readFile } from 'node:fs/promises';
import { bodyLimit } from 'hono/body-limit';
import { ensureArtboardProjection, projectionCsp, readTask, DesignCanvasError } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { successEnvelope, toEnvelope } from '../../cli/src/envelope.js';
import { Auth, equalSecret } from './auth.js';
import type { Session } from './auth.js';
import { Events } from './events.js';
import { executeCommand } from './routes/tasks.js';
import { issueOpen } from './routes/open.js';
import { authorizedAsset, assetType } from './routes/assets.js';
import { eventStream } from './routes/events.js';
import { commands } from '../../cli/src/commands/index.js';
export interface AppOptions { token: string; origin: () => string; stop: () => void; activity: () => void; busy: (delta: number) => void; log: (event: { command: string; durationMs: number; code: string; revision?: number }) => Promise<void>; browserTokenMs?: number; sessionMs?: number }
export function createApp(project: ProjectContext, options: AppOptions) {
  const auth = new Auth(options.browserTokenMs, options.sessionMs, `dc-session-${project.projectHash}`); const events = new Events(project);
  events.subscribe(event => { void options.log({ command: 'commit', durationMs: 0, code: 'OK', revision: event.revision }); });
  const app = new Hono<{ Variables: { session: Session } }>();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
    if (c.req.header('host') !== new URL(options.origin()).host) return c.json({ error: 'Forbidden host' }, 403);
    const path = c.req.path;
    if (path.startsWith('/internal/') || path === '/health') {
      if (!equalSecret(c.req.header('authorization'), `Bearer ${options.token}`) || c.req.header('origin') !== undefined) return c.json({ error: 'Unauthorized' }, 401);
    } else if (path !== '/open') {
      const session = auth.session(c.req.header('cookie'));
      const write = !['GET', 'HEAD'].includes(c.req.method);
      if (!session) return c.json({ error: 'Unauthorized' }, write ? 403 : 401);
      if (write && (c.req.header('origin') !== options.origin() || !equalSecret(c.req.header('x-csrf-token'), session.csrf))) return c.json({ error: 'Forbidden' }, 403);
      c.set('session', session);
    }
    options.activity(); options.busy(1);
    try { await next(); } finally { options.busy(-1); options.activity(); }
  });
  app.use('*', bodyLimit({ maxSize: 32 * 1024 * 1024, onError: c => c.json(toEnvelope(new DesignCanvasError('INPUT_TOO_LARGE', 'Request body exceeds limit')), 413) }));
  app.onError((error, c) => c.json(toEnvelope(error), error instanceof DesignCanvasError && error.code === 'FORBIDDEN' ? 403 : 400));
  app.get('/health', c => c.json({ projectHash: project.projectHash }));
  app.post('/internal/open', async c => c.json(await issueOpen(project, auth, await c.req.json(), options.origin())));
  app.post('/internal/stop', c => { setTimeout(options.stop, 10); return c.json({ stopped: true }); });
  app.get('/open', c => {
    const redeemed = auth.redeem(c.req.query('t') ?? ''); if (!redeemed) return c.json({ error: 'Invalid or expired token' }, 401);
    c.header('Set-Cookie', `${auth.cookieName}=${redeemed.id}; Path=/; HttpOnly; SameSite=Strict`);
    return c.redirect(`/studio?taskId=${redeemed.session.taskId}`, 303);
  });
  app.get('/session', c => c.json({ csrf: c.get('session').csrf, taskId: c.get('session').taskId, projectHash: project.projectHash }));
  const studioRoot = new URL(/* @vite-ignore */ '../../studio/dist/', import.meta.url);
  app.get('/studio', async c => {
    c.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
    return c.html(await readFile(new URL('index.html', studioRoot), 'utf8'));
  });
  app.get('/studio-assets/*', async c => {
    const match = /^\/studio-assets\/(assets\/[A-Za-z0-9_-]+\.(js|css|woff2|svg))$/.exec(c.req.path);
    if (!match) return c.notFound();
    try {
      const bytes = await readFile(new URL(match[1]!, studioRoot));
      const mime: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2', svg: 'image/svg+xml' };
      c.header('Content-Type', mime[match[2]!]!);
      return c.body(new Uint8Array(bytes));
    } catch { return c.notFound(); }
  });
  for (const path of ['/internal/command', '/commands']) app.post(path, async c => {
    const start = Date.now(); let code = 'OK'; let command = 'invalid';
    try {
      const body: unknown = await c.req.json();
      if (body && typeof body === 'object' && 'command' in body && typeof body.command === 'string' && Object.hasOwn(commands, body.command)) command = body.command;
      return c.json(successEnvelope(await executeCommand(project, body, path === '/commands' ? c.get('session').taskId : undefined)));
    } catch (error) { const envelope = toEnvelope(error); code = envelope.error.code; return c.json(envelope, code === 'FORBIDDEN' ? 403 : 400); }
    finally { await options.log({ command, durationMs: Date.now() - start, code }); }
  });
  app.get('/tasks/:taskId/manifest', async c => {
    if (c.req.param('taskId') !== c.get('session').taskId) return c.json({ error: 'Forbidden' }, 403);
    return c.json(await readTask(project, c.req.param('taskId')));
  });
  app.get('/tasks/:taskId/artboards/:artboardId/projection', async c => {
    if (c.req.param('taskId') !== c.get('session').taskId) return c.json({ error: 'Forbidden' }, 403);
    c.header('Content-Security-Policy', `${projectionCsp}; sandbox allow-same-origin`);
    return c.html(await ensureArtboardProjection(project, c.req.param('taskId'), c.req.param('artboardId')));
  });
  app.get('/assets/:sha', async c => {
    const bytes = await authorizedAsset(project, c.get('session').taskId, c.req.param('sha'));
    c.header('Content-Type', assetType(bytes)); c.header('Content-Security-Policy', "default-src 'none'; sandbox"); c.header('Cross-Origin-Resource-Policy', 'same-origin');
    return c.body(new Uint8Array(bytes));
  });
  app.get('/events', c => {
    if (c.req.query('taskId') !== c.get('session').taskId) return c.json({ error: 'Forbidden' }, 403);
    return eventStream(c, project, c.get('session'), events, options.activity);
  });
  return { app, dispose: events.dispose };
}
