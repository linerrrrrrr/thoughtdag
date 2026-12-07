import type { ApprovalRecord, ThoughtData, ThoughtEdge, ThoughtNode } from '../../src/types';
import { makeNode } from '../../src/lib/import-chat';
import { buildLocalLadder } from '../../src/lib/ladder-core';
import { instantiateParadigm } from '../../src/lib/paradigm';
import { buildRuleOutRuleIn } from '../../src/lib/paradigms/rule-out-rule-in';
import { recordParts, upstreamFingerprint, upstreamParts } from '../../src/store/context-builder';
import { html, paragraph, recall } from '../examples/content/fixtures';
import { initialModel } from '../examples/picker-models';
import { scenarioGroups } from './scenario-groups';
import { scenarioQuestions } from './scenario-questions';
import { makeScenarioMaterials, observationDate } from './scenario-materials';

export { scenarioGroups } from './scenario-groups';

type Graph = { nodes: ThoughtNode[]; edges: ThoughtEdge[] };

function card(id: string, column: number, row: number, question: string, response: string,
  data: Partial<ThoughtData> = {}, width = 365, height = 365): ThoughtNode {
  const node = makeNode(question, response);
  return { ...node, id, width, height, position: { x: 42 + column * 490, y: 95 + row * 400 },
    data: { ...node.data, responses: response ? [response] : [], responseIndex: response ? 0 : -1,
      isCollapsed: false, detailLevel: 'full', ...(response ? {questionHeightRatio:0.44} : {}),
      createdAt: observationDate, ...data } };
}

function wire(source: string, target: string, data: ThoughtEdge['data'] = {}): ThoughtEdge {
  return { id: source + '--' + target, source, target, type: 'smoothstep', data };
}

export function makeRouteAssociation(): ThoughtEdge {
  return wire('branch-river','branch-market',{isAssociation:true,label:'备选路线'});
}

function conversation(): Graph {
  return {
    nodes: [
      card('survey-question', 0, 0.44, '午后走哪条路更凉快？', '从图书馆到车站有两条步行路线。\n沿河有树荫，市集有遮棚，我们在同一时段各走一次。', { displayName: '午后的两条步行路线', summaryTypes: ['insight'] }),
      card('branch-river', 1, 0, '沿河这条路怎么样？', '约三分之二的路段有连续树荫，河边有风。',
        { displayName: '河岸路线', detailLevel: 'summary', displaySummary: '连续树荫', generatedBy: ['example-chat'] }),
      card('branch-market', 1, 1.05, '经过市集会更近吗？', '距离少了 180 米，但两处路口需要等红灯。', { displayName: '市集路线', detailLevel: 'summary', displaySummary: '两次红灯' }),
      card('merge-routes', 2, 0.44, '两条路线应该怎么选？', '晴天午后走河岸，降雨时走有遮棚的市集。再记一周的温度和用时。', { displayName: '比较后选路', summaryTypes: ['decision'] }),
    ],
    edges: [wire('survey-question','branch-river',{route:'curve'}), wire('survey-question','branch-market',{route:'orthogonal'}),
      wire('branch-river','merge-routes',{contextOrder:0,label:'遮荫记录'}), wire('branch-market','merge-routes',{contextOrder:1,route:'auto'}),
      makeRouteAssociation()],
  };
}

function materials(): Graph {
  return {
    nodes: [
      card('note-field', 0, 0, '### 河岸观察\n靠近桥头的位置有三棵梧桐。午后树影覆盖大半条人行道。', '', {stepKind:'markdown',displayName:'现场笔记'}),
      card('link-snapshot', 0, 1, paragraph, '', {stepKind:'link', displayName:'街区观察网页',linkTitle:'步行观察方法',linkUrl:'https://field-notes.example/method',linkSnapshotHtml:html,linkFetchedAt:observationDate}),
      card('material-consumer', 1, 0.5, '笔记与网页记录的是同一种遮荫吗？', '现场记录标出树影，网页说明记录时段。二者可以一起作为观察依据。', {displayName:'比较材料'}),
      card('note-empty', 2, 0, '', '', {stepKind:'markdown',displayName:'待填写的笔记'}),
      card('link-failed', 2, 1, '', '', {stepKind:'link',displayName:'待重新抓取的网页', linkTitle:'⚠ 上次获取快照时连接中断',linkUrl:'https://field-notes.example/river'}),
      card('file-empty', 1, 1.55, '', '', {stepKind:'file',displayName:'待添加文件'}),
    ],
    edges: [wire('note-field','material-consumer',{contextOrder:0}),wire('link-snapshot','material-consumer',{contextOrder:1,isCrossLink:true,label:'网页引用'})],
  };
}

function documents(): Graph {
  const files = makeScenarioMaterials();
  const anchor = {attId:files.pdf.id,page:1,rects:files.pdf.pdfAnnotations![0].rects};
  return {
    nodes: [
      card('file-pdf', 0, 0, '', '', {stepKind:'file',displayName:'带标注的双页 PDF',attachments:[files.pdf]},400,340),
      card('pdf-anchor', 1, 0, '第一页为什么把路线分成两组？', '两组在同一时段重复采样，便于比较。', {displayName:'从原文划选后提问',anchor}),
      card('digest-notes', 2, 0, '这份采样记录怎样使用？', '先读路线说明（p.1），再核对现场记录（p.2）。', {displayName:'文档导读',digestOf:files.pdf.id}),
      card('file-docx', 0, 1, '', '', {stepKind:'file',displayName:'可编辑的文档',attachments:[files.docx]},400,340),
      card('file-notebook', 1, 1, '', '', {stepKind:'file',displayName:'含代码与输出的笔记本',attachments:[files.notebook]},400,340),
      card('clip-quote', 2, 1, 'Field notes', '', {stepKind:'markdown',displayName:'摘录 · 第一页',anchor}),
      card('file-image', 0, 2, '', '', {stepKind:'file',displayName:'图片与提取文字',attachments:[files.image]},400,340),
      card('file-html', 1, 2, '', '', {stepKind:'file',displayName:'保存的网页原文',attachments:[files.html]},400,340),
      card('file-text', 2, 2, '', '', {stepKind:'file',displayName:'纯文本观察日志',attachments:[files.text]},400,340),
    ],
    edges:[wire('file-pdf','pdf-anchor'), wire('file-pdf','digest-notes',{route:'curve'})],
  };
}

const previous = '市集用时较短。';
const revised = '午后高峰时，市集需要多等两次红灯，河岸的用时更稳定。';
const api = {executionKind:'api',model:'example-chat'} as const;
const agent = {executionKind:'codex',model:initialModel} as const;

function lifecycle(): Graph {
  return {
    nodes: [
      card('question-blank', 0, 0, '', '', {displayName:'新问题', ...api}),
      card('question-failed', 1, 0, '记录中缺少了哪项数据？', '', {...api,displayName:'生成失败 · 可重试',generationFailed:true}),
      card('answer-versions', 2, 0, '高峰时走哪一条？', revised, {displayName:'两版路线结论',questions:['哪条路更快？','高峰时走哪一条？'],responses:[previous,revised],responseIndex:1,generatedBy:['example-chat','example-chat'],generatedAts:[observationDate,'2025-06-02T10:00:00Z']}),
      card('question-reasoning', 0, 1, '路程短就一定更快吗？', '距离和等候时间都要考虑。[1]', {displayName:'推理、引文与高亮', reasonings:['把步行时间与过街等待分别相加。'],references:[{title:'河岸现场记录',url:'https://field-notes.example/river'}],highlights:[{id:'key-wait',text:'等候时间'}],highlightMode:'tag'}),
      card('answer-archived', 1, 1, '经过旧码头是否更快？', '这条路线因施工暂停通行。', {displayName:'已归档的备选路线',archived:true,archivedAt:'2025-06-03T10:00:00Z'}),
      card('question-api', 2, 1, '', '', {...api,displayName:'API 提问与流式回答',webSearch:false,scholarSearch:false}),
    ],
    edges:[wire('question-reasoning','answer-versions'),wire('answer-versions','question-api')],
  };
}

function agentSessions(): Graph {
  const startedAt = Date.parse(observationDate);
  const session = {runtime:'codex' as const,sessionId:'survey-local',sessionFile:null,cwd:'街区观察',effort:'medium',continued:true};
  const allowed: ApprovalRecord = {id:'survey-allow',kind:'confirm',toolName:'read',callId:'read-field',reason:'读取采样表',
    name:'读取采样表',query:'routes.csv',arguments:null,askedAt:observationDate,decidedAt:observationDate,outcome:'allowed-once'};
  const source = {runner:'codex',sessionId:'survey-archive',itemIds:['turn-river'],cwd:'街区观察'};
  return {
    nodes:[
      card('agent-record',0,0,'把两条线路按遮荫比例排序。','河岸排第一，市集排第二。',{...agent,displayName:'工具执行与授权记录',agentSession:session,approvals:[allowed],generatedBy:[initialModel],generatedEfforts:['medium'],agentActivities:[[
        {startedAt,id:'plan-route',kind:'plan',status:'completed',text:'分别统计两条线路的遮荫段。'},
        {startedAt,id:'read-route',kind:'tool',status:'completed',title:'读取采样表',text:'已读取 12 段记录。'},
        {startedAt,id:'count-route',kind:'command',status:'completed',command:'统计遮荫路段',output:'河岸 8 段，市集 5 段。',exitCode:0},
      ]]}),
      card('agent-retry',1,0,'补入遗漏的两个路段。','只找到其中一条记录。',{...agent,displayName:'中断和失败的工具调用',generationFailed:true,agentActivities:[[
        {startedAt,id:'missing-record',kind:'file',status:'failed',title:'查找缺失记录',text:'未找到晚上六点的记录。'},
        {startedAt,id:'stop-check',kind:'status',status:'interrupted',text:'观察员中断了本轮核查。'},
      ]]}),
      card('agent-import',0,1,'上周记录了几条路线？','共记录两条。',{...agent,displayName:'导入的会话',importSource:source,source:{question:'上周记录了几条路线？',response:'共记录两条。'},recallItems:[structuredClone(recall)],recall:true}),
      card('agent-child',1,1,'单独核对市集路口。','周六中午在两个路口都等了一轮灯。',{...agent,displayName:'导入的子任务',importSource:{...source,itemIds:['turn-market'],subagent:{agent:'路口核查',of:'turn-river'}}}),
      card('recall-quote',2,1,paragraph,'',{stepKind:'markdown',displayName:'从历史观察摘录',recallSource:{kind:'turn',runner:'thoughtdag',session:recall.session,turn:recall.turn,title:recall.title,file:recall.file,at:observationDate,open:'',cwd:recall.cwd}}),
      card('agent-ready',2,0,'','',{...agent,displayName:'本地 Agent 提问',instruction:'请申请读取示例访谈笔记，再整理关键发现。',agentOptions:{effort:'medium'}}),
    ],
    edges:[wire('agent-record','agent-retry'),wire('agent-import','agent-child'),wire('recall-quote','agent-ready',{isCrossLink:true})],
  };
}

function presentation(): Graph {
  const question = '午后的温度差有没有可能来自测量时间？';
  const response = '控制时间后，两条路线仍然有差异。沿河树荫连续，市集沿街只有零散的遮挡。';
  return {
    nodes:[
      card('detail-summary',0,0,'两条路看起来有什么不同？',response,{detailLevel:'summary',displayName:'沿河树荫',displaySummary:'贯穿步道',summaryTypes:['insight']}),
      card('detail-compact',1,0,question,response,{detailLevel:'compact',displayName:'简略 · 排除时间偏差',summaryTypes:['ruleout'],summaries:['已排除记录时差。']}),
      card('detail-full',2,0,'将次日的观察安排在哪里？','早上在市集，午后在河岸。',{detailLevel:'full',displayName:'完整 · 决定观察顺序',summaryTypes:['decision'],summaries:['分时段观察。'],lockAspectRatio:true}),
      card('detail-collapsed',0,1.55,'为什么更换观测位置？','桥头施工，只能向南移动五十米。',{detailLevel:undefined,isCollapsed:true,displayName:'手动收起 · 更换观察点',summaryTypes:['pivot'],summaries:['向南移动五十米。']}),
      card('detail-auto',1,1,question,response,{detailLevel:undefined,displayName:'随缩放呈现的摘要',summaryTypes:['open'],summaries:['时间与地点的影响仍待验证。'],summaryLadders:[buildLocalLadder(question,response,'沿河路段树荫连续。','河岸树荫')]}),
      card('detail-long',2,1,'长标题在窄卡片和不同缩放下会怎样换行？','上午、午后和傍晚的观察记录分开保存。',{displayName:'河岸 Riverside 与市集 Market 两条步行路线的分时段观察记录',displaySummary:'',detailLevel:'summary'},255),
    ],
    edges:[],
  };
}

function completedWorkflow(): Graph {
  return {
    nodes:[
      card('operator-complete',0,0.5,'比较两条路线。','',{stepKind:'human',instruction:'填写本次要观察的问题。',displayName:'人工步骤 · 提出问题'}),
      card('step-compare',1,0,'比较遮荫比例。','河岸遮荫更连续。',{...api,stepKind:'prompt',instruction:'比较两条路线中的阴影覆盖。',displayName:'机器步骤 · 比较'}),
      card('step-check',1,1,'检查采样条件。','两次观察在同一时段进行。',{...api,stepKind:'prompt',instruction:'核对采样时间、天气和设备。',displayName:'机器步骤 · 核查'}),
      card('step-conclude',2,0.5,'汇总两项结果。','晴天午后可优先走河岸。',{...api,stepKind:'prompt',instruction:'综合两项结果给出下一次观察计划。',displayName:'机器步骤 · 汇总'}),
    ],
    edges:[wire('operator-complete','step-compare'),wire('operator-complete','step-check'),wire('step-compare','step-conclude',{contextOrder:0}),wire('step-check','step-conclude',{contextOrder:1})],
  };
}

function provenance(): Graph {
  const log = {id:'timing-log',name:'路口计时.txt',type:'text/plain',size:30,content:'市集路口平均等候 80 秒。'};
  const nodes = [
    card('source-first',0,0,'河岸采样点位于哪里？','桥北。',{displayName:'可修订的上游观察',attachments:[log]}),
    card('source-second',0,1,'市集路段要过几次街？','上午和下午均经过两个路口。',{displayName:'仅传递标记段落',highlightMode:'filter',highlights:[{id:'mark-count',text:'两个路口'}]}),
    card('context-stale',1,0,'两个出发点离得近吗？','桥北到市集相距约 180 米。',{displayName:'上游修改后的旧回答',lastGeneratedAt:observationDate}),
    card('context-reincluded',2,1,'能否恢复读取计时日志？','计时表已重新纳入本轮比较。',{displayName:'重新纳入上游文件',includedAttachmentIds:[log.id]}),
    card('context-pruned',1,1,'只看现场陈述能得出什么？','两处路口都有人停留。',{displayName:'排除上游文件',excludedAttachmentIds:[log.id]}),
    card('context-distilled',2,0,'把两次核查合成一句话。','同一时段，沿河线路的遮荫更多。',{displayName:'带来源的提炼结果',condensedFrom:['source-first','source-second'],highlightMode:'off'}),
  ];
  const edges = [wire('source-first','context-stale',{contextOrder:0}),wire('source-second','context-stale',{contextOrder:1,isCrossLink:true}),
    wire('source-first','context-pruned'),wire('source-second','context-pruned',{isCrossLink:true}),wire('context-pruned','context-reincluded'),wire('context-stale','context-distilled')];
  const stale = nodes.find(node => node.id === 'context-stale')!;
  stale.data.lastContextHash = upstreamFingerprint(stale.id, nodes, edges);
  stale.data.lastContextParts = recordParts(upstreamParts(stale.id, nodes, edges));
  const source = nodes[0];
  source.data.response = '最新版观察把起点改为桥南，距市集约 240 米。';
  source.data.responses[0] = source.data.response;
  return {nodes,edges};
}

function approvals(): Graph {
  const nodes = scenarioQuestions.map((item,index) => card(item.nodeId,index % 3,Math.floor(index / 3),'','',
    {...agent,displayName:item.title,instruction:item.prompt}));
  const outcomes: [ApprovalRecord['outcome'], string][] = [
    ['allowed-once','读取本次观察记录'], ['allowed-session','读取本组采样文件'],
    ['rejected','公开尚未复核的原始笔记'], ['cancelled','补录周末路线'],
    ['unavailable','读取已移除的采样表'], ['answered','选择下一次观察时间'],
  ];
  const records: ApprovalRecord[] = outcomes.map(([outcome,query],i) => ({
    id:'decision-' + i,kind:outcome === 'answered' ? 'select' : 'confirm',toolName:'survey',
    callId:null,reason:null,name:query,query,arguments:null,askedAt:observationDate,decidedAt:observationDate,
    outcome,...(outcome === 'answered' ? {options:['上午','午后'],value:'午后'} : {}),
  }));
  nodes.push(card('approval-history',2,1,'这组采样已作出哪些决定？','现场观察安排在午后，其余决定保存在本轮授权记录中。',
    {...agent,displayName:'已处理的六种结果',approvals:records}));
  return {nodes,edges:[]};
}

const builders: Record<string, () => Graph> = {
  conversation, material:materials, documents, lifecycle, agent:agentSessions, presentation, workflow:completedWorkflow, provenance, approvals,
};
const frameColors = ['sky','green','amber','rose','violet','gray','sky','green','amber'];

export function makeScenarioGraph(): Graph {
  const nodes: ThoughtNode[] = [], edges: ThoughtEdge[] = [];
  let number = 0;
  for (const [i,group] of scenarioGroups.entries()) {
    const origin = { x: (i % 3) * 1680, y: Math.floor(i / 3) * 1410 };
    const graph = builders[group.id]();
    const width = Math.max(...graph.nodes.map(node => node.position.x + node.width!)) + 42;
    const height = Math.max(...graph.nodes.map(node => node.position.y + node.height!)) + 44;
    const frame = card(group.frameId, 0, 0, group.title, '', {stepKind:'frame',frameColor:frameColors[i],frameCarry:i % 2 === 0},width,height);
    nodes.push({...frame,position:origin,zIndex:-1});
    for (const node of graph.nodes) {
      node.data.nodeNumber = ++number;
      node.position = {x:origin.x + node.position.x, y:origin.y + node.position.y};
      nodes.push(node);
    }
    edges.push(...graph.edges);
  }
  return { nodes,edges };
}

// Incomplete workflow steps deliberately live in their own runnable project.
// Product run-lock then works normally without disabling follow-ups on the gallery.
export function makeWorkflowGraph(mode: 'template' | 'run'): Graph {
  const {nodes,edges} = buildRuleOutRuleIn('zh');
  return mode === 'template' ? {nodes,edges} : instantiateParadigm(nodes,edges);
}
