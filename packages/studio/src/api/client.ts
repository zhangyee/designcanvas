import type { ArtboardDocumentV1, TaskReadView } from '@designcanvas/core';
interface StudioSession { taskId: string; csrf: string; projectHash?: string }
export function createStudioClient(fetcher: typeof fetch = fetch, expectedTaskId?: string) {
  let session: StudioSession | undefined;
  const sessionPath = expectedTaskId === undefined ? '/session' : `/session?taskId=${encodeURIComponent(expectedTaskId)}`;
  const connectionLost = () => Object.assign(new Error('Cannot reach the local DesignCanvas service. Check the connection before retrying.'), { code: 'NETWORK_ERROR' });
  const sessionChanged = () => Object.assign(new Error('The browser session changed. Reopen this design task through your agent.'), { code: 'SESSION_CHANGED' });
  async function responseText(response: Response): Promise<string> {
    try { return await response.text(); } catch { throw connectionLost(); }
  }
  async function responseJson<T>(response: Response): Promise<T> {
    // Keep parsing outside the transport catch: malformed JSON is a protocol error.
    return JSON.parse(await responseText(response)) as T;
  }
  async function responseFor(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try { response = await fetcher(path, { ...init, credentials: 'same-origin', redirect: 'error', cache: 'no-store' }); }
    catch { throw connectionLost(); }
    if (!response.ok) {
      const body = await responseJson(response).catch(error => { if (error instanceof SyntaxError) return {}; throw error; }) as { error?: { message?: string; code?: string; details?: unknown } };
      throw Object.assign(new Error(body.error?.message ?? `Studio request failed (${response.status})`), { code: body.error?.code ?? (response.status === 401 ? 'SESSION_EXPIRED' : response.status === 403 ? 'FORBIDDEN' : response.status === 409 ? 'REVISION_CONFLICT' : 'HTTP_ERROR'), details: body.error?.details });
    }
    return response;
  }
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> { return responseJson<T>(await responseFor(path, init)); }
  function authenticated(): StudioSession {
    if (!session) throw new Error('Studio session has not been loaded');
    return session;
  }
  async function command<T>(name: string, input: Record<string, unknown>): Promise<T> {
    const current = authenticated();
    const envelope = await request<{ ok: boolean; data: T; error?: { message: string; code?: string; details?: unknown } }>('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': current.csrf },
      body: JSON.stringify({ command: name, input: { schemaVersion: 1, ...input, taskId: current.taskId } }),
    });
    if (!envelope.ok) throw Object.assign(new Error(envelope.error?.message ?? 'Studio command failed'), { code: envelope.error?.code, details: envelope.error?.details });
    return envelope.data;
  }
  return {
    async probeConnection() {
      const current = authenticated();
      const result = await request<StudioSession>(sessionPath, { signal: AbortSignal.timeout(3000) });
      if (result.taskId !== current.taskId || result.csrf !== current.csrf || result.projectHash !== current.projectHash) throw sessionChanged();
    },
    async chooseExportDirectory() {
      const current = authenticated();
      return request<{ directory: string | null }>(`/tasks/${encodeURIComponent(current.taskId)}/export-directory`, { method: 'POST', headers: { 'x-csrf-token': current.csrf } });
    },
    async bootstrap() {
      const next = await request<StudioSession>(sessionPath);
      if (expectedTaskId !== undefined && next.taskId !== expectedTaskId) throw sessionChanged();
      session = next;
      return session;
    },
    async manifest() { return request<TaskReadView>(`/tasks/${encodeURIComponent(authenticated().taskId)}/manifest`); },
    async artboard(id: string) { return (await command<{ artboard: ArtboardDocumentV1 }>('context', { artboardId: id })).artboard; },
    projectionUrl(id: string) { return `/tasks/${encodeURIComponent(authenticated().taskId)}/artboards/${encodeURIComponent(id)}/projection`; },
    async projectionHtml(id: string) { return responseText(await responseFor(`/tasks/${encodeURIComponent(authenticated().taskId)}/artboards/${encodeURIComponent(id)}/projection`)); },
    async cancelDrawing(drawingId: string) {
      return request<{ cancelled: boolean }>('/drawing/cancel', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': authenticated().csrf }, body: JSON.stringify({ drawingId }) });
    },
    async drawingSeen(drawingId: string, count: number) {
      await request('/drawing/seen', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': authenticated().csrf }, body: JSON.stringify({ drawingId, count }) });
    },
    eventsUrl(revision: number) { return `/events?taskId=${encodeURIComponent(authenticated().taskId)}&afterRevision=${revision}`; },
    command,
  };
}
export type StudioClient = ReturnType<typeof createStudioClient>;
