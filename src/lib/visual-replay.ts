import { LOCAL_CHAT_PREFIX } from '../../runtime/api-model-sources.mjs';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { AGENT_PROVIDER } from './agents/agent-runtime';
import { useUiStore } from './ui-store';
import { setModelsCache, type ModelData } from './use-models';

export type ReplayCase = {
  question: string;
  answer: string;
  source: 'cli' | 'app' | 'api';
  steps?: string[];
};

type Source = ReplayCase['source'];
const models = { cli: 'codex/codex/replay', app: LOCAL_CHAT_PREFIX + 'replay', api: 'replay-api' };
const localModel = { provider: 'codex', id: 'replay', vision: true, reasoning: true,
  efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' };
const workspace = async () => '/preview/replay';
const pending = new Set<{ source: Source; sample: ReplayCase }>();
let installed = false;

// Each turn snapshots its recording before the first delay. Changing the picker
// during a stream never splices two answers together.
function stepsFor(sample: ReplayCase) {
  const zh = useI18n.getState().lang === 'zh';
  return sample.steps?.length ? sample.steps : zh
    ? ['读取本地回放记录', '准备逐段显示回答']
    : ['Reading the local recording', 'Preparing the recorded answer'];
}

// Cap the number of paints for long recordings and keep Unicode pairs intact.
function chunks(text: string): string[] {
  const chars = Array.from(text);
  const width = Math.max(2, Math.ceil(chars.length / 140));
  const parts: string[] = [];
  for (let i = 0; i < chars.length; i += width) parts.push(chars.slice(i, i + width).join(''));
  return parts;
}

type Message = { role: string; content: string };
function latestQuestion(messages?: Message[]) {
  if (messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return messages[i].content;
    }
  }
  return '';
}

/** Install once inside an isolated preview, after its network and storage
 * boundaries are in place. Only the product's transports are replaced. */
export function installVisualReplay(getCase: () => ReplayCase): void {
  if (installed) return;
  installed = true;
  const name = useI18n.getState().lang === 'zh' ? '模拟回放' : 'Replay';
  const catalog: ModelData = {
    default: models.cli, agentsPending: false, runtimes: { codex: { installed: true, localChat: true } },
    models: [
      { ...localModel, name, id: models.cli, provider: AGENT_PROVIDER, sourceDefault: true },
      { id: models.api, name, provider: 'API', sourceId: models.api, sourceLabel: 'API', vision: true },
    ],
  };
  function take(source: Source, prompt: string) {
    for (const entry of pending) {
      if (entry.source === source && prompt.includes(entry.sample.question.trim())) {
        pending.delete(entry);
        return entry.sample;
      }
    }
    return getCase();
  }

  let listener: Parameters<DesktopAgentsBridge['onEvent']>[0] | undefined;
  const runs = new Map<string, number>();
  const emit = (runId: string, event: { type: string } & Record<string, unknown>) => listener?.({ runId, event });
  window.desktopAgents = {
    capabilities: { nativePicker: false },
    available: async () => ({ codex: 'preview' }),
    models: async (runtime = 'codex') => runtime === 'codex'
      ? { installed: true, localChat: true, default: localModel.id, models: [{ ...localModel, name }] }
      : { installed: false, default: null, models: [] },
    workspace, canvasWorkspace: workspace, pickCwd: async () => null, guardWrite: async () => false,
    writeMaterials: async () => ({ written: [], dir: null }), answer: async () => false,
    onEvent: cb => { listener = cb; },
    run: async request => {
      const id = crypto.randomUUID();
      const sample = request.codexChat ? take('app', latestQuestion(request.codexChat.messages)) : take('cli', request.prompt);
      const steps = request.codexChat ? [] : stepsFor(sample);
      const parts = chunks(sample.answer);
      function next(fn: () => void, ms: number) { runs.set(id, window.setTimeout(fn, ms)); }
      function stream(index: number) {
        if (index === parts.length) {
          runs.delete(id);
          emit(id, { type: 'run_end', how: 'end', text: sample.answer });
          return;
        }
        emit(id, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: parts[index] } });
        next(() => stream(index + 1), 72);
      }
      function progress(index: number) {
        if (index === steps.length) { stream(0); return; }
        const event = index === 0 ? { kind: 'reasoning', text: steps[index] } : { kind: 'tool', title: steps[index] };
        const item = { id: id + '-' + index, startedAt: Date.now(), ...event };
        emit(id, { type: 'activity', item: { ...item, status: 'running' } });
        next(() => {
          emit(id, { type: 'activity', item: { ...item, status: 'completed', endedAt: Date.now() } });
          progress(index + 1);
        }, 550);
      }
      next(() => progress(0), request.codexChat ? 850 : 300);
      return id;
    },
    abort: async id => {
      if (!runs.has(id)) return false;
      clearTimeout(runs.get(id));
      runs.delete(id);
      emit(id, { type: 'run_end', how: 'aborted' });
      return true;
    },
  };

  const isolatedFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const path = new URL(request?.url ?? String(input), 'https://preview.invalid/').pathname;
    if (path === '/api/models') return Response.json(catalog);
    if (path === '/api/agents/available') return Response.json({ available: true, agents: ['codex'] });
    if (path === '/api/claude') return Response.json({ text: getCase().answer, model: models.api });
    if (path !== '/api/stream') return isolatedFetch(input, init);
    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : await request?.json();
    signal?.throwIfAborted();
    const sample = take('api', latestQuestion(body?.messages));
    const frames = [
      ...stepsFor(sample).map(step => ({ reasoning: step + '\n' })),
      ...chunks(sample.answer).map(text => ({ text })),
    ];
    const encoder = new TextEncoder();
    let timer: number;
    let index = 0;
    let abort: () => void;
    function clear() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        abort = () => { clear(); controller.error(signal?.reason); };
        signal?.addEventListener('abort', abort, { once: true });
        function send() {
          const frame = frames[index++];
          if (!frame) {
            clear();
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
            return;
          }
          controller.enqueue(encoder.encode('data: ' + JSON.stringify(frame) + '\n\n'));
          timer = window.setTimeout(send, 'reasoning' in frame ? 520 : 72);
        }
        timer = window.setTimeout(send, 300);
      },
      cancel: clear,
    });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  setModelsCache(catalog);
  // Keep follow-ups on document nodes in the browser. No file host or
  // automatic background summarizer should run against these recordings.
  useUiStore.getState().setExplicitContextOnly(true);
  selectReplaySource(getCase().source);
}

export function selectReplaySource(source: Source) {
  useUiStore.getState().setAnswerDefaults({
    chat: source === 'app' ? models.app : models.api, agent: models.cli, mode: source === 'cli' ? 'agent' : 'chat',
  });
}

export async function playExample(kind: Source, sample: ReplayCase, onCreated?: (id: string) => void): Promise<void> {
  if (!installed) throw new Error('Replay requires the isolated preview.');
  const entry = { source: kind, sample };
  pending.add(entry);
  try {
    await useStore.getState().addQuestion(sample.question, {
      execution: { executionKind: kind === 'cli' ? 'codex' : 'api', model: models[kind] },
      onCreated: id => {
        useUiStore.getState().setArrivalFocusNodeId(id);
        onCreated?.(id);
      },
    });
  } finally { pending.delete(entry); }
}
