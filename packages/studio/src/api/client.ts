import type { ArtboardDocumentV1, TaskReadView } from '@designcanvas/core';
interface StudioSession { taskId: string; csrf: string; projectHash?: string }
export function createStudioClient(fetcher: typeof fetch = fetch) {
  let session: StudioSession | undefined;
  async function responseFor(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetcher(path, { ...init, credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { error?: { message?: string; code?: string; details?: unknown } };
      throw Object.assign(new Error(body.error?.message ?? `Studio request failed (${response.status})`), { code: body.error?.code ?? (response.status === 409 ? 'REVISION_CONFLICT' : 'NETWORK_ERROR'), details: body.error?.details });
    }
    return response;
  }
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> { return (await responseFor(path, init)).json() as Promise<T>; }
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
    async bootstrap() { session = await request<StudioSession>('/session'); return session; },
    async manifest() { return request<TaskReadView>(`/tasks/${encodeURIComponent(authenticated().taskId)}/manifest`); },
    async artboard(id: string) { return (await command<{ artboard: ArtboardDocumentV1 }>('context', { artboardId: id })).artboard; },
    projectionUrl(id: string) { return `/tasks/${encodeURIComponent(authenticated().taskId)}/artboards/${encodeURIComponent(id)}/projection`; },
    async projectionHtml(id: string) { return (await responseFor(`/tasks/${encodeURIComponent(authenticated().taskId)}/artboards/${encodeURIComponent(id)}/projection`)).text(); },
    eventsUrl(revision: number) { return `/events?taskId=${encodeURIComponent(authenticated().taskId)}&afterRevision=${revision}`; },
    command,
  };
}
export type StudioClient = ReturnType<typeof createStudioClient>;
