type FileHost = Required<Pick<DesktopAgentsBridge, 'managedDocument' | 'canvasWorkspace'>>;
const endpoint = '/workbench-files';
const headers = { 'x-workbench-files': '1', 'content-type': 'application/json' };
let connection: Promise<FileHost | undefined> | undefined;

async function discover(): Promise<FileHost | undefined> {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return;
  try {
    const response = await fetch(endpoint, { headers, cache: 'no-store' });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json') ||
        (await response.json()).service !== 'thoughtdag-workbench-files') return;
  } catch { return; }
  async function post<T>(request: object): Promise<T> {
    const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(request) });
    if (!response.ok) throw new Error('无法访问样例画布的文件夹。');
    return response.json();
  }
  return {
    managedDocument: request => post(request),
    canvasWorkspace: (canvasId, namespace, canvasName, purpose) => post({ op: 'canvasWorkspace', canvasId, namespace, canvasName, purpose }),
  };
}

export function sampleCanvasFileHost() {
  return connection ??= discover();
}
