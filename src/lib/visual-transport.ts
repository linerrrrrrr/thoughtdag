export function installPreviewTransport(files: Record<string,string>, lang: string) {
  // Runs inside the product frame before any store or preference module loads.
  function memoryStorage() {
    const values = new Map<string,string>();
    return {
      get length() { return values.size; },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, String(value)),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
    };
  }
  Object.defineProperties(window, {
    localStorage: { value: memoryStorage() },
    sessionStorage: { value: memoryStorage() },
    indexedDB: { value: undefined },
  });
  localStorage.setItem('thoughtdag.lang', lang);
  localStorage.setItem('thoughtdag.lighting', 'light');
  localStorage.setItem('thoughtdag.seeded', 'yes');
  localStorage.setItem('thoughtdag.tutorialDone', '1');

  const bytes = (value: string) => {
    const decode = (Uint8Array as Uint8ArrayConstructor & { fromBase64?: (input: string) => Uint8Array<ArrayBuffer> }).fromBase64;
    return decode ? decode(value) : Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
  };
  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'https://demo.invalid/');
    if (['blob:', 'data:'].includes(url.protocol)) return nativeFetch(input, init);
    const denied = () => Response.json({ error: '离线示例未连接服务。' }, { status: 503 });
    if (url.pathname === '/api/models') return Response.json({
      models: [{ id: 'demo', name: '示例模型', provider: 'API', vision: false }], default: 'demo', agentsPending: false,
    });
    if (url.pathname === '/api/agents/available') return Response.json({ available: false, agents: [] });
    if (url.pathname === '/api/office/sessions') {
      const { name, content, previewOnly, mode, scope } = JSON.parse(String(init?.body));
      const ext = name.split('.').pop().toLowerCase();
      if (!previewOnly || mode !== 'view' || !['docx', 'xlsx', 'pptx'].includes(ext)) return denied();
      const digest = await crypto.subtle.digest('SHA-256', bytes(content));
      const revision = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      // Different documents of the same format must never share a preview.
      const id = Object.hasOwn(files, revision) ? revision : ext;
      if (id === ext && (!Object.hasOwn(files, ext) ||
          !['sample-' + ext, 'survey-docx'].includes(scope.attachmentId))) return denied();
      return Response.json({
        id, clientToken: id, baseRevision: revision, draftRevision: revision, recoveredDraft: false, apiUrl: '',
        config: { token: id, documentType: ({ docx: 'word', xlsx: 'cell', pptx: 'slide' } as Record<string,string>)[ext],
          document: { key: id, title: name, fileType: ext, url: '' }, editorConfig: { mode: 'view' } },
      });
    }
    const match = url.pathname.match(/^\/api\/office\/sessions\/(docx|xlsx|pptx|[a-f0-9]{64})\/preview$/);
    if (match && files[match[1]]) return new Response(bytes(files[match[1]]), {
      headers: { 'content-type': 'application/pdf', 'x-document-revision': url.searchParams.get('revision') ?? '' },
    });
    return denied();
  };
}
