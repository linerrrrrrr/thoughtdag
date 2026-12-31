import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import { generateId } from '../../utils';
import { isRunnableKind } from '../../types';
import { sameGraph, undoState } from '../../store/slices/history';
import { withNodeCollapse } from '../../store/slices/nodes';
import { isFrameNode } from '../frames';
import { withQuestionExecution } from '../node-execution';
import { draftSelection, loadDraftModels, executionDetails } from './canvas-draft';
import { runnableDeletionBlocked, runnableDeletionReady } from '../runnable-deletion';
import { pendingOfficeSessions } from '../office-document-session';
import { isPdfDocumentSaving } from '../pdf-document-cache';
import { copyReceipt } from './canvas-structure';
import { fail, page, ui, type Action, type Context } from './canvas-operations';

async function batch(c: Context, input: unknown) {
  const { targets, mode } = actions.canvas_nodes.schema.parse(input);
  const chosen = c.many(targets), ids = chosen.map(node => node.id);
  if (mode !== 'delete' && mode !== 'copy' && chosen.some(isFrameNode)) fail('Not applicable to frames.');
  const linked = c.edges.filter(edge => ids.includes(edge.source) || ids.includes(edge.target));
  const queues = Object.values(c.state.queueEntries).filter(entry => ids.includes(entry.state.document.ownerNodeId));
  if (mode === 'delete' && queues.some(q => q.state.runtime.enabled)) fail('Pause active queues first.');
  if (mode === 'delete' && !await runnableDeletionReady(ids)) fail('Cannot verify that the selected nodes are idle.');
  const canDelete = () => {
    const current = c.checkCurrent();
    if (pendingOfficeSessions().some(s => s.projectId === c.canvasId && ids.includes(s.nodeId))
      || chosen.some(n => n.data.attachments?.some(file => isPdfDocumentSaving(c.canvasId,n.id,file.id)))) {
      fail('A document has unsaved changes or a pending save.');
    }
    return current.edges === c.edges && current.queueEntries === c.state.queueEntries && !runnableDeletionBlocked(ids);
  };
  const folding = mode === 'collapse' || mode === 'expand';
  if (folding && chosen.some(n => n.data.stepKind && n.data.stepKind !== 'todo')) fail('Only dialogue and task nodes support folding.');
  const review = {
    copy: ui('复制节点及内部连线，保留附件引用。', 'Duplicate nodes with internal edges and attachment references.'),
    archive: ui('归档并从后续上下文移除。', 'Archive and exclude from future context.'),
    unarchive: ui('取消归档，恢复后续上下文。', 'Unarchive and restore future context.'),
    delete: ui('删除所列对象。相关连线和队列数量 ', 'Delete these objects. Connections and queues affected ') + linked.length + ' / ' + queues.length,
    collapse: undefined, expand: undefined,
  }[mode];
  return c.plan(chosen, { mode, connections: linked.length, queues: queues.length, shifted: 0 }, live => {
    if (mode === 'copy') {
      live.duplicateSelection(ids);
      return copyReceipt(c);
    }
    if (mode === 'delete') live.batchDelete(ids);
    else if (mode === 'archive' || mode === 'unarchive') live.setArchived(ids,mode === 'archive');
    else {
      c.commit({ nodes: live.nodes.map(n => ids.includes(n.id)
        ? withNodeCollapse(n, { tier: 'work', collapsed: mode === 'collapse' }) : n) });
    }
    return { count: chosen.length };
  }, { review, deletion: mode === 'delete', geometry: folding || mode === 'copy',
    check: mode === 'delete' ? canDelete : undefined });
}

export async function editAction(name: Action, input: unknown, c: Context): Promise<object> {
  const { plan, resolve, state } = c;
  switch (name) {
    case 'canvas_nodes': return batch(c,input);
    case 'canvas_update': {
      const { nodeNumber, field, text } = actions[name].schema.parse(input);
      const node = resolve(nodeNumber), d = node.data;
      if (isFrameNode(node)) fail('Use canvas_frame.');
      if (field === 'answer' && (d.responseIndex < 0 || d.stepKind || !text.trim())) fail('No editable answer or empty replacement.');
      if (field === 'draft' && (d.initialDraftText === undefined || d.question || d.responses.length)) fail('Only unsent drafts can be changed here.');
      if (field !== 'answer' && text.length > (field === 'displayName' ? 256 : 16384)) fail('Replacement too long.');
      const label = { draft: ui('更新待发送草稿', 'Replace unsent draft'), displayName: ui('重命名节点', 'Rename node'),
        answer: ui('覆盖当前版本的回答', 'Overwrite the active answer') }[field];
      return plan([node], { field, length: text.length }, live => {
        if (field === 'answer') live.editResponse(node.id, text);
        else {
          const patch = field === 'draft' ? { initialDraftText: text }
            : { displayName: text.trim() || undefined };
          c.commit({ nodes: live.nodes.map(n => n.id === node.id ? { ...n, data: { ...n.data, ...patch } } : n) });
          if (field === 'draft') c.created({ ...node, data: { ...d, initialDraftText: text } });
        }
        return { field, sent: false };
      }, { review: label + '\n' + text });
    }
    case 'canvas_model': {
      const { nodeNumber, ...options } = actions[name].schema.parse(input);
      if (!Object.keys(options).length) fail('Specify kind, model, effort or fast.');
      const node = resolve(nodeNumber);
      if (node.data.stepKind) fail('Expected a dialogue node.');
      await loadDraftModels(options.kind);
      c.checkCurrent();
      const { choices, selection } = draftSelection(options, node.data);
      const settings = executionDetails(withQuestionExecution(node.data, selection, undefined, choices));
      return plan([node], { ...selection, ...settings }, live => {
        c.commit({ nodes: live.nodes.map(n => n.id !== node.id ? n : { ...n, data: withQuestionExecution(n.data, selection, undefined, choices) }) });
        return { ...selection, ...settings, sent: false };
      }, { review: ui('修改模型和推理配置，不发送。', 'Change model and reasoning settings without sending.') + '\n' + JSON.stringify(settings),
        check: () => draftSelection(options, node.data).selection.model === selection.model });
    }
    case 'canvas_version': {
      const { nodeNumber, mode, version } = actions[name].schema.parse(input);
      const node = resolve(nodeNumber), size = node.data.responses.length, index = node.data.responseIndex;
      if (isRunnableKind(node.data.stepKind) || size < 2 || (mode === 'delete') !== !!version || (version && version > size)) fail('Version unavailable.');
      const next = mode === 'delete' ? version! : ((index + (mode === 'prev' ? -1 : 1) + size) % size) + 1;
      return plan([node], { mode, version: next }, live => {
        if (mode === 'delete') live.deleteVersion(node.id,next - 1); else live.navigateVersion(node.id,mode);
        const d = c.checkCurrent().nodes.find(n => n.id === node.id)!.data;
        return { version: d.responseIndex + 1, versions: d.responses.length };
      }, { deletion: mode === 'delete', review: (mode === 'delete' ? ui('删除问答版本 ', 'Delete answer version ')
        : ui('切换下游使用的问答版本 ', 'Switch the answer used downstream to version ')) + next });
    }
    case 'canvas_history': {
      const { mode } = actions[name].schema.parse(input);
      const { history, historyIndex } = state;
      const current = history[historyIndex];
      const dirty = !current || !sameGraph(current,state);
      const target = history[historyIndex + (mode === 'redo' ? 1 : dirty ? 0 : -1)];
      if (!target || !target.nodes.some(n => n.id === c.nodeId) || mode === 'redo' && !undoState(state).canRedo) fail('History step unavailable.');
      const added = target.nodes.filter(n => !c.byId.has(n.id)).length;
      const removed = c.nodes.length + added - target.nodes.length;
      const review = (mode === 'undo' ? ui('撤销上一步画布操作。', 'Undo the last canvas step.') : ui('重做下一步画布操作。', 'Redo the next canvas step.'))
        + ui('仅影响本地历史，不能撤回外部操作。新增 / 移除对象 ', 'Local history only. External effects remain. Added / removed objects ') + added + ' / ' + removed;
      return plan([], { mode, added, removed }, live => {
        live[mode]();
        if (sameGraph(live,c.checkCurrent())) fail('History change blocked or unavailable.');
      }, { review });
    }
    case 'canvas_marks': {
      const { nodeNumber, mode, source, text, index, offset } = actions[name].schema.parse(input);
      const node = c.read(nodeNumber), d = node.data;
      if (!c.text.has(node.id) && (d.highlights.some(mark => mark.attachmentId || mark.guidanceId)
        || (isRunnableKind(d.stepKind) && (mode === 'list' || mode === 'add' && source !== 'question')))) {
        fail('Request text access to the full node before working with these marks.');
      }
      if (mode === 'list') {
        const result = page(d.highlights,offset);
        return { mode: d.highlightMode, ...result, rows: result.rows.map((h,i) => ({
          index: (offset ?? 0) + i + 1, text: h.text.slice(0, 160), source: h.attachmentId ? 'attachment' : h.source ?? 'answer' })) };
      }
      const mark = index ? d.highlights[index - 1] : undefined;
      if (mode === 'remove' && !mark) fail('Invalid highlight index.');
      const question = source === 'question' || (!source && !d.response);
      if (mode === 'add' && (!text?.trim() || !(question ? d.question : d.response).includes(text))) fail('Expected an exact passage.');
      return plan([node], { mode, index }, live => {
        if (mode === 'add') live.addHighlight(node.id,{ id: generateId(), text: text!, ...(question && { source: 'question' as const }) });
        else if (mode === 'remove') live.removeHighlight(node.id,mark!.id);
        else live.setHighlightMode(node.id,mode);
      }, { deletion: mode === 'remove', review: ui('更改高亮可能影响下游上下文。', 'Highlight changes can affect downstream context.')
        + '\n' + mode + ' ' + (text ?? mark?.text ?? '') });
    }
    case 'canvas_summary': {
      const { nodeNumber, text, topic } = actions[name].schema.parse(input);
      const node = resolve(nodeNumber), d = node.data;
      const material = ['file','link','markdown'].includes(d.stepKind ?? '');
      if (!material && (d.responseIndex < 0 || d.responses.indexOf(d.response) !== d.responseIndex)) fail('Missing or ambiguous answer version.');
      return plan([node], { length: text.length }, live => {
        if (material) live.setMaterialSummary(node.id,text,topic);
        else live.setSummary(node.id,text,d.response,undefined,topic);
        return { derived: true };
      }, { review: ui('覆盖显示摘要，不改变正文。', 'Replace the display summary. The body stays unchanged.') + '\n' + (topic ?? '') + '\n' + text });
    }
    default: return fail('Unknown edit operation.');
  }
}
