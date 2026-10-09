import type { ArtboardDocumentV1, TaskManifestV1 } from '@designcanvas/core';
interface StudioSession { taskId: string; csrf: string }
export function createStudioClient(fetcher: typeof fetch = fetch) {
  let session: StudioSession | undefined;
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetcher(path, { ...init, credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
    if (!response.ok) throw new Error(`Studio request failed (${response.status})`);
    return response.json() as Promise<T>;
  }
  function authenticated(): StudioSession {
    if (!session) throw new Error('Studio session has not been loaded');
    return session;
  }
  async function command<T>(name: string, input: Record<string, unknown>): Promise<T> {
    const current = authenticated();
    const envelope = await request<{ ok: boolean; data: T; error?: { message: string } }>('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': current.csrf },
      body: JSON.stringify({ command: name, input: { ...input, taskId: current.taskId } }),
    });
    if (!envelope.ok) throw new Error(envelope.error?.message ?? 'Studio command failed');
    return envelope.data;
  }
  return {
    async bootstrap() { session = await request<StudioSession>('/session'); return session; },
    async manifest() { return request<TaskManifestV1>(`/tasks/${encodeURIComponent(authenticated().taskId)}/manifest`); },
    async artboard(id: string) { return (await command<{ artboard: ArtboardDocumentV1 }>('context', { artboardId: id })).artboard; },
    projectionUrl(id: string) { return `/tasks/${encodeURIComponent(authenticated().taskId)}/artboards/${encodeURIComponent(id)}/projection`; },
    command,
  };
}
export type StudioClient = ReturnType<typeof createStudioClient>;
