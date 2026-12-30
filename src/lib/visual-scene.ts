import type { ThoughtNode, ThoughtData, ThoughtEdge } from '../types';
import { makeBaseNode } from './import-chat';
import { blankOfficeBlob, officeFormat, officeMime } from './office-formats';
import { decodeBytes, internAttachment, internNodes } from './attachment-vault';
import { mapPromptResources } from './prompt-queue/canvas-data';
import { numberCanvasNodes } from './node-numbers';
import type { OverviewScene } from './overview-canvases';

export function visualDocuments(nodes: ThoughtNode[]) {
  return ['pdf', 'docx', 'xlsx', 'pptx'].flatMap(ext => {
    const documents = nodes.flatMap(node => {
      if (node.data.stepKind !== 'file') return [];
      const file = node.data.attachments?.find(a => a.name.toLowerCase().endsWith('.' + ext));
      return file ? [{ id: node.id, name: file.name }] : [];
    });
    return documents.map((doc, i) => ({
      ...doc, label: ext.toUpperCase() + (documents.length > 1 ? ' ' + (i + 1) : ''),
    }));
  });
}

// Settings, live demos and offline snapshots all start with a fresh copy.
export async function restoreVisualScene(saved: OverviewScene, transportFiles: Record<string, string>) {
  const { graph, center } = saved;
  for (const [revision, pdf] of Object.entries(graph.officePreviews ?? {})) {
    if (/^[a-f0-9]{64}$/.test(revision) && typeof pdf === 'string') transportFiles[revision] = pdf;
  }
  const nodes = await internNodes(graph.nodes);
  const files = nodes.filter(n => n.data.stepKind === 'file');
  const views: Record<string, string[]> = {};
  if (files.length) views['文档组'] = files.map(n => n.id);
  for (const doc of visualDocuments(files)) views[doc.label] = [doc.id];
  const chats = nodes.filter(n => !n.data.stepKind);
  if (chats.length) views['对话'] = chats.map(n => n.id);
  return {
    state: {
      ...numberCanvasNodes(nodes, graph.lastNodeNumber), edges: graph.edges, events: [],
      promptQueues: await mapPromptResources(graph.promptQueues, internAttachment),
    },
    viewport: center && {
      x: innerWidth / 2 - center.x * center.zoom,
      y: innerHeight / 2 - center.y * center.zoom,
      zoom: center.zoom,
    },
    views,
  };
}

// Keep the previews of surviving documents when the user rearranges the scene.
// Replaced or removed packages must not leave their old pages in a snapshot.
export async function retainedOfficePreviews(nodes: ThoughtNode[], previews?: Record<string, string>) {
  if (!previews) return;
  const kept: Record<string, string> = {};
  for (const node of nodes) {
    for (const file of node.data.attachments ?? []) {
      const content = file.editedDocxContent ?? file.content;
      if (!content || !officeFormat(file.name)) continue;
      const digest = await crypto.subtle.digest('SHA-256', decodeBytes(content));
      const revision = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      if (Object.hasOwn(previews, revision)) kept[revision] = previews[revision];
    }
  }
  return Object.keys(kept).length ? kept : undefined;
}

export async function makeWetlands(files: {pdf:string}) {
  const nodes: ThoughtNode[] = [], edges: ThoughtEdge[] = [];
  function card(id:string, x:number, y:number, width:number, height:number | undefined, displayName:string, question:string, data:Partial<ThoughtData>, response = '') {
    const node = makeBaseNode(question, response);
    nodes.push({ ...node, id, position: { x, y }, width, height, data: {
      ...node.data, displayName, detailLevel: 'full', isCollapsed: false,
      responses: response ? [response] : [], summaries: [response || question], ...data,
    } });
  }
  function wire(source:string, target:string, data = {}) {
    edges.push({ id: source + '-' + target, type: 'smoothstep', source, target, data });
  }
  for (const [id, name, x, y, height] of [
    ['pdf', '春季水鸟观察.pdf', 528, 0, 425],
    ['docx', '湖岸步道调研纪要.docx', 1100, 0, 425],
    ['xlsx', '东岸观测记录.xlsx', 528, 518, 372],
    ['pptx', '东岸漫游路线.pptx', 1100, 518, 372],
  ] as const) {
    const pdf = id === 'pdf';
    const content = pdf ? files.pdf : btoa(String.fromCharCode(...new Uint8Array(await (await blankOfficeBlob(id)).arrayBuffer())));
    card(id, x, y, 474, height, name, '', { stepKind: 'file', attachments: [{
      id: 'sample-' + id, name, type: pdf ? 'application/pdf' : officeMime(id),
      content, size: atob(content).length, extractedText: name, numPages: pdf ? 2 : 1,
    }] });
  }

  card('chat', 0, 44, 418, 348, '清晨骑行', '周六想去看鸟，早上走哪段路好？', {
    highlights: [{ id: 'bridge', text: '过了木桥就能看到水鸟' }, { id: 'shore', text: '沿原路返回' }],
  }, [
    '## 一、从北门出发',
    '从北门沿东岸骑到芦苇湾，全程约 6 公里。沿途有树荫，过了木桥就能看到水鸟。',
    '### 七点到木桥',
    '把车停在桥边，先看浅滩。清早水面很静，白鹭走过的地方会留下一圈圈细小的波纹。',
    '## 二、在芦苇湾停留',
    '沿木栈道走到转弯处，在长椅旁停二十分钟。先用望远镜扫一遍水面，再看芦苇和浅水交界的地方。',
    '### 记下观察位置',
    '分别记录水面、泥滩和芦苇丛里的鸟。把飞过的鸟单独记下来，免得在下一个观察点重复计数。',
    '## 三、沿东岸返程',
    '九点一刻沿原路返回。经过木桥时再看一眼水位，和清早的记录对照。',
  ].join('\n\n'));
  card('md', 0, 495, 418, 250, '芦苇湾的观察笔记',
    '**清晨七点**，木桥附近还很安静。两只白鹭沿着浅水区慢慢走，野鸭停在远处的芦苇旁。\n\n下次经过这里，记得带上望远镜。', { stepKind: 'markdown' });
  card('todo', 0, 842, 418, 524, '观察计划', '整理观察笔记', {
    stepKind: 'todo', todo: { groups: [{ id: 'g', title: '周末出发前',
      items: ['标记三处观察点', '给相机充电', '备好望远镜和记录本'].map((title, i) => ({ id: 'step' + i, title, done: !i })),
    }], turns: [], revision: 0 },
  });
  card('python', 528, 993, 474, 373, '观测数量汇总',
    'counts = [12, 19, 28]\ntotal = sum(counts)\nprint(total)', { stepKind: 'python' });
  card('link', 1684, 28, 414, 264, '参考资料',
    '沿着湖边慢行，留意水面、泥滩和芦苇丛三个区域。\n\n在不同的时间回到同一个地点，可以看到水鸟的活动规律。',
    { stepKind: 'link', linkUrl: 'https://example.org/wetlands', linkTitle: '城市湿地观察指南' });
  const summary = '七点从北门出发，在芦苇湾停留二十分钟，九点一刻沿原路返回。';
  card('summary', 1684, 388, 414, 208, '东岸观鸟路线', '怎样安排早上的行程？',
    { detailLevel: 'summary', displaySummary: summary }, summary);
  card('compact', 1684, 690, 414, 95, '北门集合时间', '七点在北门集合。', { stepKind: 'markdown', detailLevel: 'compact' });
  card('topic', 1794, 881, 195, undefined, '沿湖观察点', '沿湖观察点',
    { stepKind: 'markdown', mindMap: { layout: 'right', filled: true, color: '#149a9f', shape: 'pill' } });
  card('draft', 1100, 1010, 448, 254, '路线草稿', '**木桥 → 观鸟台 → 芦苇湾**\n\n在观鸟台停留，等水面安静下来。', { stepKind: 'markdown' });
  card('return', 1464, 1090, 482, 295, '返程时间', '十点前回到北门，几点往回骑？', {},
    '九点一刻从木桥出发，沿原路返回。路上留十分钟在树荫下休息。');

  wire('chat', 'md'); wire('md', 'todo'); wire('md', 'xlsx'); wire('xlsx', 'pdf');
  wire('xlsx', 'python'); wire('pdf', 'docx'); wire('link', 'docx'); wire('docx', 'pptx');
  wire('pptx', 'summary'); wire('summary', 'compact'); wire('compact', 'topic'); wire('pptx', 'draft');
  return { nodes, edges, views: {
    '文档组': ['pdf', 'docx', 'xlsx', 'pptx'], PDF: ['pdf'], DOCX: ['docx'], XLSX: ['xlsx'], PPTX: ['pptx'],
    '对话与笔记': ['chat', 'md'], '待办与代码': ['todo', 'python'], '摘要与导图': ['summary', 'compact', 'topic'],
    '节点重叠': ['draft', 'return'],
  } };
}
