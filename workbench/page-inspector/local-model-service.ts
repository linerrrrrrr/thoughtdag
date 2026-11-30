import { isModelServiceRequest, requestLocalModel } from '../../.storybook/offline-preview';
import { appSettings } from '../../src/lib/disk-storage';
import { storedProviders } from '../../src/lib/runtime-providers';
import { useUiStore } from '../../src/lib/ui-store';
import { setModelsCache, type ModelData, type ModelInfo } from '../../src/lib/use-models';

type Status = {state:'sample' | 'connecting' | 'local'; message?:string};

// The fixtures own Agent interactions. This switch only changes the API lane.
export function installLocalModelService(sample: ModelData) {
  const sampleFetch = window.fetch;
  const storedModel = useUiStore.getState().selectedModel;
  const sampleDefault = sample.models.some(model => model.id === storedModel) ? storedModel : sample.default;
  if (storedModel && storedModel !== sampleDefault) useUiStore.getState().setSelectedModel(sampleDefault);
  let local: ModelData | undefined;
  let probe: AbortController | undefined;
  let status: Status = {state:'sample'};
  const publish = () => window.dispatchEvent(new CustomEvent('workbench:model-service-status',{detail:status}));
  const applyCatalog = (data:ModelData) => {
    if (!Array.isArray(data.models)) throw new Error('Invalid model catalog');
    const apiModels = data.models.filter((model): model is ModelInfo => Boolean(model?.id && model.provider !== '__agent__'));
    const defaultId = apiModels.find(model=>model.id === data.default)?.id ?? apiModels[0]?.id ?? null;
    local = {...data, default:defaultId, agentsPending:false, runtimes:sample.runtimes,
      models:[...apiModels, ...sample.models.filter(model=>model.provider === '__agent__')]};
    setModelsCache(local);
    status = {state:'local',message:apiModels.length ? undefined : '本机服务已连接。可在设置的「API 连接」里添加模型来源。'};
    return defaultId;
  };
  const change = async (mode:string) => {
    probe?.abort();
    if (mode !== 'local') {
      local = undefined;
      appSettings.removeItem('workbench.localModelService');
      setModelsCache(sample);
      useUiStore.getState().setSelectedModel(sampleDefault);
      status = {state:'sample'};
      publish();
      return;
    }
    const current = new AbortController();
    probe = current;
    status = {state:'connecting',message:'正在连接本机服务…'};
    publish();
    try {
      const saved = storedProviders();
      const signal = AbortSignal.any([current.signal,AbortSignal.timeout(4500)]);
      const response = saved.length ? await requestLocalModel('/api/runtime-providers',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({providers:saved}),signal,
      }) : await requestLocalModel('/api/models',{signal});
      if (!response.ok) throw new Error();
      const data = await response.json() as ModelData;
      if (current.signal.aborted) return;
      const defaultId = applyCatalog(data);
      if (defaultId) useUiStore.getState().setSelectedModel(defaultId);
      appSettings.setItem('workbench.localModelService','1');
    } catch {
      if (current.signal.aborted) return;
      appSettings.removeItem('workbench.localModelService');
      status = {state:'sample',message:'未连上本机模型服务。请打开桌面的「ThoughtDAG 推进版」，再选择一次本机模型服务。'};
    }
    publish();
  };
  const fetchWithService: typeof fetch = async (input,init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (!local || url.origin !== location.origin) return sampleFetch(input, init);
    if (url.pathname === '/api/models') return Response.json(local);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (!isModelServiceRequest(url.pathname,method)) return sampleFetch(input,init);
    const request = new Request(input,init);
    let body = await request.text();
    if (url.pathname === '/api/stream' || url.pathname === '/api/claude') {
      const payload = JSON.parse(body);
      // Existing example nodes pin the sample API ID until a user selects a real model.
      if (payload.model === 'example-chat') body = JSON.stringify({...payload,model:local.default});
    }
    const response = await requestLocalModel(url.pathname,{method:'POST',headers:request.headers,body,signal:request.signal});
    if (url.pathname === '/api/runtime-providers' && local && response.ok) {
      applyCatalog(await response.clone().json() as ModelData);
      publish();
    }
    return response;
  };
  const select = (event:Event) => { void change((event as CustomEvent<string>).detail); };
  window.fetch = fetchWithService;
  window.addEventListener('workbench:model-service',select);
  window.addEventListener('workbench:read-model-service',publish);
  if (appSettings.getItem('workbench.localModelService') === '1') void change('local');
  else publish();
  return () => {
    probe?.abort();
    if (window.fetch === fetchWithService) window.fetch = sampleFetch;
    window.removeEventListener('workbench:model-service',select);
    window.removeEventListener('workbench:read-model-service',publish);
  };
}
