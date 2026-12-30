import { Hono } from 'hono';
import { readFile } from 'node:fs/promises';
import { bodyLimit } from 'hono/body-limit';
import { disposePreparedAssets, ensureArtboardProjection, MAX_JSON_INPUT_BYTES, parseJsonStream, projectionCsp, readTaskView, DesignCanvasError } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { successEnvelope, toEnvelope } from '../../cli/src/envelope.js';
import { Auth, equalSecret } from './auth.js';
import type { Session } from './auth.js';
import { Drawings } from './drawing.js';
import { Events } from './events.js';
import { executeCommand } from './routes/tasks.js';
import { issueOpen } from './routes/open.js';
import { BrowserConnections, ClaimInput, ConnectInput, connectionClient, connectionPage } from './routes/connect.js';
import { authorizedAsset } from './routes/assets.js';
import { Readable } from 'node:stream';
import { eventStream } from './routes/events.js';
import { commands } from '../../cli/src/commands/index.js';
import { studioAssets } from '../../cli/src/packaged-assets.js';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createViewState } from './view-state.js';
import { chooseExportDirectory } from '../../cli/src/export/directory-chooser.js';
export interface AppOptions { chooseExportDirectory?: typeof chooseExportDirectory; token: string; origin: () => string; stop: () => void; activity: () => void; busy: (delta: number) => void; log: (event: { command: string; durationMs: number; code: string; revision?: number }) => Promise<void>; healthIdentity?: () => Record<string, unknown>; browserTokenMs?: number; sessionMs?: number }
export function createApp(project: ProjectContext, options: AppOptions) {
  const auth = new Auth(options.browserTokenMs, options.sessionMs, `dc-session-${project.projectHash}`); const events = new Events(project);
  const drawings = new Drawings();
  events.subscribe(event => drawings.invalidate(event.taskId, event.revision));
  const connections = new BrowserConnections(options.browserTokenMs);
  const context = { viewState: createViewState() };
  events.subscribe(event => { void options.log({ command: 'commit', durationMs: 0, code: 'OK', revision: event.revision }); });
  const app = new Hono<{ Variables: { session: Session } }>();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
    if (c.req.header('host') !== new URL(options.origin()).host) return c.json({ error: 'Forbidden host' }, 403);
    const path = c.req.path;
    const publicOpen = path === '/open' || path === '/connect' || path === '/connect/client.js' || path === '/connect/redeem';
    if (path.startsWith('/internal/') || path === '/health') {
      if (!equalSecret(c.req.header('authorization'), `Bearer ${options.token}`) || c.req.header('origin') !== undefined) return c.json({ error: 'Unauthorized' }, 401);
    } else if (!publicOpen) {
      const session = auth.session(c.req.header('cookie'));
      const write = !['GET', 'HEAD'].includes(c.req.method);
      if (!session) return c.json({ error: 'Unauthorized' }, write ? 403 : 401);
      if (write && (c.req.header('origin') !== options.origin() || !equalSecret(c.req.header('x-csrf-token'), session.csrf))) return c.json({ error: 'Forbidden' }, 403);
      c.set('session', session);
    }
    if (publicOpen) return next();
    options.activity(); options.busy(1);
    try { await next(); } finally { options.busy(-1); options.activity(); }
  });
  const ordinaryBodyLimit = bodyLimit({ maxSize: 32 * 1024 * 1024, onError: c => c.json(toEnvelope(new DesignCanvasError('INPUT_TOO_LARGE', 'Request body exceeds limit')), 413) });
  app.use('*', async (c, next) => {
    if (!['/internal/command', '/commands'].includes(c.req.path)) return ordinaryBodyLimit(c, next);
    // Hono's generic bodyLimit gathers chunked bodies. Commands use our shared
    // bounded parser directly, so a full-quota asset is never gathered as text.
    const length = c.req.header('content-length'); if (length && Number(length) > MAX_JSON_INPUT_BYTES) return c.json(toEnvelope(new DesignCanvasError('INPUT_TOO_LARGE', 'Request body exceeds limit')), 413);
    return next();
  });
  app.onError((error, c) => c.json(toEnvelope(error), error instanceof DesignCanvasError && error.code === 'FORBIDDEN' ? 403 : 400));
  app.get('/health', c => c.json({ projectHash: project.projectHash, ...options.healthIdentity?.() }));
  app.post('/internal/draw', async c => c.json(successEnvelope(await drawings.process(project, await c.req.json()))));
  app.post('/internal/open', async c => c.json(await issueOpen(project, auth, connections, await c.req.json(), options.origin())));
  app.post('/internal/connect', async c => {
    const parsed = ClaimInput.safeParse(await c.req.json());
    if (!parsed.success) throw new DesignCanvasError('INVALID_INPUT', 'Invalid Studio browser connection request');
    const { taskId, connectionId } = parsed.data;
    await readTaskView(project, taskId, 'none');
    const claim = connections.claim(connectionId, taskId);
    if (claim.status === 'expired') return c.json({ error: 'Studio browser connection expired' }, 404);
    if (claim.status === 'conflict') return c.json({ error: 'Studio browser connection is already assigned' }, 409);
    return c.json({ opened: claim.opened });
  });
  app.post('/internal/stop', c => { setTimeout(options.stop, 10); return c.json({ stopped: true }); });
  app.get('/open', c => {
    const redeemed = auth.redeem(c.req.query('t') ?? ''); if (!redeemed) return c.json({ error: 'Invalid or expired token' }, 401);
    options.activity();
    c.header('Set-Cookie', `${auth.cookieName}=${redeemed.id}; Path=/; HttpOnly; SameSite=Strict`);
    return c.redirect(`/studio?taskId=${redeemed.session.taskId}`, 303);
  });
  app.get('/connect', c => {
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'Forbidden browser connection' }, 403);
    const connection = connections.create();
    c.header('Set-Cookie', connection.cookie);
    c.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    return c.html(connectionPage(connection.id, project.projectHash));
  });
  app.get('/connect/client.js', c => c.body(connectionClient, 200, { 'content-type': 'application/javascript; charset=utf-8' }));
  app.post('/connect/redeem', async c => {
    if (c.req.header('origin') !== options.origin() || c.req.header('content-type') !== 'application/json') return c.json({ error: 'Forbidden browser connection' }, 403);
    const parsed = ConnectInput.safeParse(await c.req.json());
    if (!parsed.success) throw new DesignCanvasError('INVALID_INPUT', 'Invalid Studio browser connection');
    const { connectionId } = parsed.data;
    const redeemed = connections.redeem(connectionId, c.req.header('cookie'));
    if (redeemed.status === 'denied') return c.json({ error: 'Forbidden browser connection' }, 403);
    if (redeemed.status === 'pending') return c.json({ pending: true }, 202);
    const { id } = auth.createSession(redeemed.taskId, connectionId);
    c.header('Set-Cookie', connections.expiredCookie(connectionId));
    c.header('Set-Cookie', `${auth.cookieName}=${id}; Path=/; HttpOnly; SameSite=Strict`, { append: true });
    return c.json({ taskId: redeemed.taskId });
  });
  app.get('/session', c => {
    const { csrf, taskId, connectionId } = c.get('session');
    if (c.req.queries('taskId')?.some(requested => requested !== taskId)) return c.json({ error: 'Forbidden task' }, 403);
    if (connectionId) connections.opened(connectionId);
    return c.json({ csrf, taskId, projectHash: project.projectHash });
  });
  const studioRoot = async () => pathToFileURL(dirname((await studioAssets()).path) + '/');
  app.get('/studio', async c => {
    const requestedTasks = c.req.queries('taskId');
    if (requestedTasks?.some(taskId => taskId !== c.get('session').taskId)) return c.json({ error: 'Forbidden task' }, 403);
    c.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
    return c.html(await readFile(new URL('index.html', await studioRoot()), 'utf8'));
  });
  app.get('/studio-assets/*', async c => {
    const match = /^\/studio-assets\/(assets\/[A-Za-z0-9_-]+\.(js|css|woff2|svg))$/.exec(c.req.path);
    if (!match) return c.notFound();
    try {
      const bytes = await readFile(new URL(match[1]!, await studioRoot()));
      const mime: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2', svg: 'image/svg+xml' };
      c.header('Content-Type', mime[match[2]!]!);
      return c.body(new Uint8Array(bytes));
    } catch { return c.notFound(); }
  });
  for (const path of ['/internal/command', '/commands']) app.post(path, async c => {
    const start = Date.now(); let code = 'OK'; let command = 'invalid';
    let body: unknown;
    try {
      async function* chunks() { const reader = c.req.raw.body?.getReader(); if (!reader) return; try { while (true) { const part = await reader.read(); if (part.done) break; yield part.value; } } finally { reader.releaseLock(); } }
      body = await parseJsonStream(chunks(), project);
      if (body && typeof body === 'object' && 'command' in body && typeof body.command === 'string' && Object.hasOwn(commands, body.command)) command = body.command;
      return c.json(successEnvelope(await executeCommand(project, body, path === '/commands' ? c.get('session').taskId : undefined, context)));
    } catch (error) { const envelope = toEnvelope(error); code = envelope.error.code; return c.json(envelope, code === 'FORBIDDEN' ? 403 : 400); }
    finally { await disposePreparedAssets(body); await options.log({ command, durationMs: Date.now() - start, code }); }
  });
  app.post('/tasks/:taskId/export-directory', async c => {
    const taskId = c.req.param('taskId');
    if (taskId !== c.get('session').taskId) throw new DesignCanvasError('FORBIDDEN', 'Folder selection is outside this browser task');
    const task = await readTaskView(project, taskId, 'none');
    if (task.readOnly) throw new DesignCanvasError('SCHEMA_TOO_NEW', 'Upgrade DesignCanvas before exporting this newer task');
    return c.json(await (options.chooseExportDirectory ?? chooseExportDirectory)(c.req.raw.signal));
  });
  app.get('/tasks/:taskId/manifest', async c => {
    if (c.req.param('taskId') !== c.get('session').taskId) return c.json({ error: 'Forbidden' }, 403);
    return c.json(await readTaskView(project, c.req.param('taskId')));
  });
  app.get('/tasks/:taskId/artboards/:artboardId/projection', async c => {
    if (c.req.param('taskId') !== c.get('session').taskId) return c.json({ error: 'Forbidden' }, 403);
    c.header('Content-Security-Policy', `${projectionCsp}; sandbox allow-same-origin`);
    return c.html(await ensureArtboardProjection(project, c.req.param('taskId'), c.req.param('artboardId')));
  });
  app.get('/assets/:sha', async c => {
    const asset = await authorizedAsset(project, c.get('session').taskId, c.req.param('sha'), drawings);
    c.header('Content-Type', asset.mediaType); c.header('Content-Length', String(asset.byteLength)); c.header('Content-Security-Policy', "default-src 'none'; sandbox"); c.header('Cross-Origin-Resource-Policy', 'same-origin');
    return c.body(Readable.toWeb(Readable.from(asset.chunks)) as ReadableStream<Uint8Array>);
  });
  app.post('/drawing/cancel', async c => c.json({ cancelled: drawings.cancel(c.get('session').taskId, await c.req.json()) }));
  app.post('/drawing/seen', async c => {
    drawings.acknowledge(c.get('session').taskId, await c.req.json());
    return c.json({ ok: true });
  });
  app.get('/events', c => {
    if (c.req.query('taskId') !== c.get('session').taskId) return c.json({ error: 'Forbidden' }, 403);
    return eventStream(c, project, c.get('session'), events, options.activity, drawings);
  });
  return { app, dispose: () => { context.viewState.dispose(); drawings.dispose(); events.dispose(); } };
}
