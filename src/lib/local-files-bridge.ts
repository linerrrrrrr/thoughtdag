import { LOCAL_FILE_TIMEOUT_MS } from './local-file-request';

/** File actions share the host that runs the agent, including a harness host. */
export function installLocalFilesBridge(apiBase: string): void {
  if (window.desktopLocal) return;
  const api = apiBase.replace(/\/+$/, '');
  const host = new URL(api || '/', window.location.origin);
  const capture = host.origin === window.location.origin || ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname);
  const call = async <T,>(action: string, path: string, options?: { threadId?: string; format?: 'html' }): Promise<T> => {
    const result = await fetch(`${api}/local/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ path, ...options }),
      signal: AbortSignal.timeout(LOCAL_FILE_TIMEOUT_MS),
    });
    const payload = await result.json();
    const fileResult = ['open', 'reveal', 'read'].includes(action);
    if (!result.ok && !(fileResult && payload && payload.ok === false && typeof payload.reason === 'string')) {
      throw new Error(`File service: ${result.status}`);
    }
    if (!fileResult && payload !== null && typeof payload !== 'string') throw new Error('Invalid file service response');
    return payload as T;
  };
  window.desktopLocal = {
    ...(capture && { codexVisual: ({ path, threadId }) => call<string | null>('codex-visual', path, { threadId }) }),
    open: path => call('open', path), reveal: path => call('reveal', path),
    read: (path, format) => call('read', path, { format }), image: path => call('image', path),
  };
}
