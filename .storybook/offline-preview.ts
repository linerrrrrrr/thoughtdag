// Install before product modules read preferences or start background requests.
import { inScenario, scenarioPrefix, sessionNamespace } from './scenario-session';

const params = new URLSearchParams(location.search);
const nativeFetch = window.fetch.bind(window);

// Storybook's focus interceptor replaces the native method with a getter
// and a setter that shares every assignment across the entire realm. A
// document editor assigns focus on its own element and calls the prototype
// as a fallback. Preserve that instance method without changing other nodes.
export function preserveInstanceFocus() {
  const prototype = HTMLElement.prototype;
  const before = Object.getOwnPropertyDescriptor(prototype,'focus');
  if (!before?.configurable || !before.get || !before.set) return;
  const assign = function (this: HTMLElement, value: HTMLElement['focus']) {
    if (this === prototype) before.set!.call(this,value);
    else Object.defineProperty(this,'focus',{value,writable:true,configurable:true,enumerable:true});
  };
  Object.defineProperty(prototype,'focus',{...before,set:assign});
  return () => {
    if (Object.getOwnPropertyDescriptor(prototype,'focus')?.set === assign)
      Object.defineProperty(prototype,'focus',before);
  };
}

// The advance desktop launcher's loopback API is separate from the sample
// database and the Storybook server. Only the full page can opt into generation.
export function isModelServiceRequest(path: string,method: string) {
  return method === 'GET' ? path === '/api/models'
    : method === 'POST' && /^\/api\/(stream|claude|judge|probe-models|runtime-providers|approvals\/[\w-]+)$/.test(path);
}
export function requestLocalModel(path: string, init?: RequestInit) {
  if (!isModelServiceRequest(path,init?.method?.toUpperCase() ?? 'GET') || params.get('wb-example') !== 'PageInspector'
      || !['localhost','127.0.0.1','[::1]'].includes(location.hostname)) {
    throw new Error('本机模型服务需要从本机组件工作台打开。');
  }
  return nativeFetch('http://127.0.0.1:3002' + path, {...init, credentials:'omit', redirect:'error'});
}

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
  Object.defineProperty(window, 'localStorage', {
    configurable: true, value: inScenario ? sessionNamespace(scenarioPrefix + 'preferences:') : storage,
  });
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
