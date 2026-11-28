// Install before product modules read preferences or start background requests.
const params = new URLSearchParams(location.search);
if (params.has('wb-example')) {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(),
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  const fetchAsset = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin === location.origin && /^\/(api(?:\/|$)|__thoughtdag_)/.test(url.pathname)) {
      const model = { id: 'example-chat', name: '示例模型', provider: 'API', vision: false };
      const payload = url.pathname === '/api/models' ? { models: [model], default: model.id, agentsPending: false }
        : url.pathname === '/api/agents/available' ? { available: false, agents: [] } : { error: '此操作需要连接服务，演示使用本地样例。' };
      return Promise.resolve(Response.json(payload, { status: 'error' in payload ? 503 : 200 }));
    }
    if (url.origin !== location.origin && /^https?:$/.test(url.protocol)) {
      return Promise.resolve(Response.json({ error: '工作台使用离线样例。' }, { status: 503 }));
    }
    return fetchAsset(input, init);
  };
}
export {};
