import { useStore } from '../../../src/store';
import { useProjects } from '../../../src/store/projects';
import { set as saveSampleValue } from '../../../src/lib/disk-storage';
import { useUiStore } from '../../../src/lib/ui-store';
import { setModelsCache, type ModelData } from '../../../src/lib/use-models';
import { saveProviders } from '../../../src/lib/runtime-providers';
import type { ApprovalRequest, ApprovalRecord, ThoughtNode } from '../../../src/types';
import { initialModel, initialModelCapabilities } from '../picker-models';

export const at = '2026-05-07T10:00:00.000Z';
export const apiModel = 'preview/chat', agentModel = initialModel;
const agentCapabilities = { ...initialModelCapabilities, defaultEffort: 'medium' };
export const modelData: ModelData = {
  models: [
    { id: apiModel, name: '对话模型', sourceLabel: '示例连接', provider: 'API', vision: true },
    { id: agentModel, name: 'GPT-6.2-Sol', provider: '__agent__', vision: true, ...agentCapabilities },
    { id: 'harness/agent/' + apiModel, name: '对话模型 · 工具', provider: '__agent__', vision: false },
  ],
  default: apiModel,
  capabilities: { webSearch: true, searchEngine: 'anysearch', anysearch: true, scholarSearch: true, vision: true },
  runtimes: { codex: { installed: true } }, agentsPending: false,
};
export const approval: ApprovalRequest = {
  id: 'sample-choice', toolName: 'select', callId: 'sample-call', reason: '指定本次比较的重点。',
  kind: 'select', name: '选择研究主题', query: '先整理哪类证据？', options: ['阅读记录', '访谈笔记'],
  arguments: null, askedAt: at, channel: { runId: 'sample-run' },
};
export const command: ApprovalRequest = {
  ...approval, id: 'sample-command', kind: 'confirm', toolName: 'terminal', name: 'command needs approval',
  query: 'node --version', reason: '确认示例工具版本。',
};
export const record: ApprovalRecord = { ...command, outcome: 'allowed-once', decidedAt: at };
export const sampleId = 'sample-conversation', draftId = 'sample-draft';
const answer = '把文章归入待读清单，并不等同于为阅读留出时间。';
export const sampleNode: ThoughtNode = {
  id: sampleId, type: 'thought', position: { x: 40, y: 24 },
  data: { question: '收藏文章之后，怎样安排阅读时间？', response: answer, responses: [answer, '每周选两篇，在日历中预留半小时。'],
    responseIndex: 0, isEditing: false, isEditingResponse: false, isCollapsed: false, isLoading: false,
    generatedBy: [apiModel,apiModel], createdAt: at, pendingApprovals: [approval],
    highlights: [{ id: 'sample-mark', text: '为阅读留出时间', at }], attachments: [],
    tokenCount: 24, highlightMode: 'tag', includedAttachmentIds: [], excludedAttachmentIds: [] },
};
export const demoNodes: ThoughtNode[] = [sampleNode,
  { ...sampleNode, id: 'sample-note', position: { x: 480, y: 140 }, data: { ...sampleNode.data, stepKind: 'markdown', question: '访谈笔记', response: '先计划阅读，再收藏文章。', createdAt: '2026-05-08T09:00:00Z', pendingApprovals: [] } },
  { ...sampleNode, id: draftId, position: { x: 260, y: 320 }, data: { ...sampleNode.data, question: '有什么方法？', response: '', responses: [], executionKind: 'api', model: apiModel, createdAt: '2026-05-09T10:00:00Z', pendingApprovals: [] } },
];
export function createPreviewAgentBridge(): DesktopAgentsBridge {
  return {
    capabilities: { nativePicker: false }, available: async () => ({ codex: 'preview' }),
    models: async runtime => ({ installed: true, default: 'gpt-6.2-sol', models: [{
      provider: 'codex', id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', reasoning: true, vision: true,
      ...(runtime === 'codex' ? agentCapabilities : {}),
    }] }),
    run: async () => 'sample-run', abort: async () => true, workspace: async () => '/preview/reading',
    canvasWorkspace: async () => '/preview/reading', pickCwd: async () => '/preview/backup', guardWrite: async () => true,
    answer: async () => true, writeMaterials: async () => ({ written: [], dir: null }),
    backupJson: async (dir, name) => ({ file: dir + '/' + name }), onEvent() {},
  };
}

// Called inside an isolated specimen iframe before any of its product components mount.
export async function prepareControls() {
  // Grant only inside this specimen. Never ask the browser for a real permission.
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: class PreviewNotification {
      static permission: NotificationPermission = 'default';
      static async requestPermission() {
        this.permission = 'granted';
        return this.permission;
      }
      close() {}
    },
  });
  window.desktopAgents = createPreviewAgentBridge();
  const catalog = { projects: [{ id: 'preview-project', name: '阅读研究', createdAt: Date.parse(at), updatedAt: Date.parse(at) }], activeId: 'preview-project' };
  await saveSampleValue('thoughtdag:projects', catalog);
  useProjects.setState(catalog);
  const example = new URLSearchParams(location.search).get('wb-example');
  if (example === 'WorkspaceProvidersPage' || example === 'ProviderConnectionForm') {
    saveProviders([{ id: 'api-preview', preset: 'custom', name: '阅读助手', connectionName: '本地演示连接',
      baseURL: 'https://preview.invalid/v1', apiKey: '', models: [{ id: 'reading-chat', vision: true }] }]);
  }
  let nodes = structuredClone(demoNodes);
  let edges = [{ id: 'sample-link', source: sampleId, target: draftId }];
  if (example === 'WaitingPill' || example === 'ApprovalCard') nodes[0].data.isLoading = true;
  if (example === 'CondenseDialog') {
    const questions = ['怎样收集阅读记录？', '如何整理日期？', '哪些笔记重复？', '应当保留哪些摘录？', '怎样设定目标？', '如何复盘？', '下一轮验证什么？'];
    nodes = questions.map((question, i) => ({ ...structuredClone(sampleNode), id: 'turn-' + i,
      position: { x: 0, y: 320 * i }, data: { ...sampleNode.data, question, pendingApprovals: [] } }));
    edges = nodes.slice(1).map((node, index) => ({ id: 'flow-' + index, source: nodes[index].id, target: node.id }));
  }
  const fetchSample = window.fetch;
  window.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (path.pathname.startsWith('/api/office/')) {
      if (path.pathname === '/api/office/runtime' && !init?.body) {
        const offline = { configured: false, available: false };
        return Promise.resolve(Response.json({ mode: 'local', local: offline, server: offline, editors: [] }));
      }
      return Promise.resolve(Response.json({ error: 'document_service_not_configured' }, { status: 503 }));
    }
    if (path.origin === location.origin && path.pathname === '/api/models') return Promise.resolve(Response.json(modelData));
    if (path.origin === location.origin && path.pathname === '/api/probe-models') {
      return Promise.resolve(Response.json({ models: [{ id: 'reading-chat', vision: true }, { id: 'notes-mini', vision: false }] }));
    }
    if (path.origin === location.origin && path.pathname === '/api/runtime-providers') {
      return Promise.resolve(Response.json(modelData));
    }
    if (path.origin === location.origin && path.pathname === '/api/stream' && example === 'CondenseDialog') {
      const delta = JSON.stringify({ text: '先保留原始记录，再整理阅读时间和反复出现的问题。' });
      return Promise.resolve(new Response('data: ' + delta + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }));
    }
    return fetchSample(input, init);
  };
  useStore.setState({ nodes, edges,
    rerunNode: async (id) => {
      useStore.setState(s => ({ nodes: s.nodes.map(node => node.id === id ? { ...node, data: { ...node.data, response: '已完成示例工具调用。', responses: ['已完成示例工具调用。'] } } : node) }));
    } });
  useUiStore.setState({ selectedModel: apiModel, harnessHost: null, judge: { ...useUiStore.getState().judge, provider: 'none' } });
  setModelsCache(modelData);
}
