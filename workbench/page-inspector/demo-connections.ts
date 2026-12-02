import { createPreviewAgentBridge } from '../examples/controls/fixtures';
import type { ModelData } from '../../src/lib/use-models';
import type { ApprovalRequest, ApprovalOutcome } from '../../src/types';
import { scenarioQuestions } from './scenario-questions';

const parts = ['这是本地演示回答。','可以点开这张节点卡，','查看问题、回答和相关操作。'];
const answer = parts.join('');
type QuestionKind = NonNullable<ApprovalRequest['kind']>;
const questionDetails: Record<QuestionKind,Partial<ApprovalRequest>> = {
  confirm:{query:'读取已附上的访谈记录，用于比较两条步行路线。',rule:'读取本次样例中的访谈笔记'},
  select:{query:'这次沿哪条路线采样？',options:['河岸','市集']},
  input:{query:'准备在什么时段出发？',placeholder:'例如下午三点'},
  editor:{query:'补写沿途的树荫和等候时间。',prefill:'从图书馆出发，沿河向东步行。'},
  form:{query:'填写路线和天气后开始记录。',questions:[
    {id:'route',question:'选择路线',options:[{label:'河岸'},{label:'市集'}]},
    {id:'weather',question:'沿途有哪些天气情况？',multiSelect:true,options:[{label:'晴'},{label:'有风'},{label:'阵雨'}]},
  ]},
};

// The simulated run emits the same incremental output, approval and stop
// events as the product bridge. A locally served canvas can also attach its
// own file workspace independently of these simulated model calls.
export function installDemoConnections(catalog:ModelData, files?: Pick<DesktopAgentsBridge, 'managedDocument' | 'canvasWorkspace'>) {
  const previousAgent = window.desktopAgents;
  const previousFetch = window.fetch;
  const bridge = { ...createPreviewAgentBridge(), ...files };
  let listener: Parameters<DesktopAgentsBridge['onEvent']>[0] | undefined;
  const timers = new Map<string,number>();
  const pending = new Map<string,{action:string;kind:QuestionKind}>();
  const emit = (runId:string,event:Parameters<NonNullable<typeof listener>>[0]['event']) => listener?.({runId,event});
  const later = (id:string,fn:()=>void,delay:number) => timers.set(id,window.setTimeout(fn,delay));
  const finish = (id:string) => { window.clearTimeout(timers.get(id)); timers.delete(id); pending.delete(id); };
  const stream = (id:string,index=0) => {
    if (index === parts.length) { finish(id); emit(id,{type:'run_end',text:answer}); return; }
    emit(id,{type:'message_update',assistantMessageEvent:{type:'text_delta',delta:parts[index]}});
    later(id,() => stream(id,index + 1),400);
  };
  bridge.onEvent = cb => { listener = cb; };
  bridge.run = async request => {
    const id = crypto.randomUUID();
    later(id,() => {
      const question = scenarioQuestions.find(item => request.prompt.includes(item.prompt));
      const kind = question?.kind ?? (request.prompt.includes('申请读取') ? 'confirm' : null);
      if (!kind) { stream(id); return; }
      const action = 'question-' + id;
      pending.set(id,{action,kind});
      const {query:message,...fields} = questionDetails[kind];
      emit(id,{type:'question',id:action,kind,title:question?.title ?? '读取示例访谈笔记',message,...fields});
    },300);
    return id;
  };
  bridge.answer = async (id,action,response) => {
    const question = pending.get(id);
    if (!question || question.action !== action) return false;
    pending.delete(id);
    let outcome: ApprovalOutcome = 'answered';
    let value: string | undefined;
    if ('confirmed' in response) outcome = response.confirmed ? (response.scope === 'session' ? 'allowed-session' : 'allowed-once') : 'rejected';
    else if ('value' in response) value = response.value;
    else if ('answers' in response) value = response.answers.map(field=>[...field.selected,field.custom].filter(Boolean).join('、')).join(' / ');
    else outcome = 'cancelled';
    emit(id,{type:'question_answered',id:action,outcome,value});
    if (outcome === 'cancelled' || outcome === 'rejected') {
      finish(id);
      emit(id,{type:'run_end',text:'已跳过本次操作。'});
      return true;
    }
    if (question.kind !== 'confirm') {
      finish(id);
      emit(id,{type:'run_end',text:value ? '已记录「' + value + '」。' : '已记录本次答复。'});
      return true;
    }
    const startedAt = Date.now();
    const item = {id:'read-note',kind:'tool',title:'读取示例访谈笔记',startedAt};
    emit(id,{type:'activity',item:{...item,status:'running'}});
    later(id,() => {
      emit(id,{type:'activity',item:{...item,status:'completed',endedAt:Date.now()}});
      stream(id);
    },1200);
    return true;
  };
  bridge.abort = async id => { finish(id); emit(id,{type:'run_end',how:'abort'}); return true; };
  window.desktopAgents = bridge;
  window.fetch = async (input,init) => {
    const url = new URL(input instanceof Request ? input.url : String(input),location.href);
    if (url.origin !== location.origin) return previousFetch(input,init);
    if (url.pathname === '/api/models') return Response.json(catalog);
    if (url.pathname === '/api/claude') return Response.json({text:answer});
    if (url.pathname === '/api/stream') {
      const encoder = new TextEncoder();
      let timer = 0;
      let index = 0;
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      signal?.throwIfAborted();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const abort = () => { clearTimeout(timer); controller.error(signal!.reason); };
          const next = () => {
            if (index < parts.length) {
              controller.enqueue(encoder.encode('data: ' + JSON.stringify({text:parts[index++]}) + '\n\n'));
              timer = window.setTimeout(next,400);
            } else {
              signal?.removeEventListener('abort',abort);
              controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close();
            }
          };
          signal?.addEventListener('abort',abort,{once:true});
          next();
        },
        cancel() { clearTimeout(timer); },
      });
      return new Response(body,{headers:{'Content-Type':'text/event-stream'}});
    }
    if (url.pathname === '/api/fetch-url') {
      const request = new Request(input,init);
      const {url:target} = await request.json();
      if (target === 'https://field-notes.example/river') return Response.json({
        title:'河岸观察记录',text:'周末的步行路线沿河岸向东，桥下设有观察点。',fetchedAt:new Date().toISOString(),
      });
    }
    return previousFetch(input,init);
  };
  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    window.desktopAgents = previousAgent;
    window.fetch = previousFetch;
  };
}
