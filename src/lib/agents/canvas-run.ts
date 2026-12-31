import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import { isRunnableKind, type ThoughtNode } from '../../types';
import { ensurePromptQueue, supportsPromptQueue, queueScope, updatePrompt, deletePrompt, addPrompt,
  hidePromptQueue, setQueueEnabled, reorderPrompts } from '../../store/prompt-queues';
import { lockedPromptIds } from '../prompt-queue/model';
import { visibleHighlights } from '../highlight-match';
import { resolveNodeModel } from '../node-execution';
import { getCachedModels } from '../use-models';
import { interruptRunnableNode, isLocalRunnableApp, runnableTaskKey, runRunnableNode, useRunnableTasks } from '../runnable-node';
import { useUiStore, toast } from '../ui-store';
import { createCanvasSpatial } from './canvas-spatial';
import { incoming } from './canvas-query';
import { cancelRun, inspectRun, readResult, submitRun } from './canvas-workflow';
import { checkSelection, dialogueInputs, dispatchPlan, requireReadyInput } from './canvas-dispatch';
import { loadDraftModels } from './canvas-draft';
import { fail, requireValue, page, ui, type Action, type Context } from './canvas-operations';

function warning() {
  return ui('将向模型发送问题和上下文。可能产生费用、调用工具或触发后续步骤。已发送的内容无法撤回。',
    'Sends prompts and context to a model. May incur costs, invoke tools or trigger downstream steps. Sent data cannot be recalled.');
}
function settings() {
  const s = useUiStore.getState();
  return JSON.stringify([s.selectedModel, s.webSearchEnabled, s.scholarSearchEnabled, s.memoryEnabled, s.recallEnabled,
    s.recallOverride, s.explicitContextOnly, s.mcpEnabled]);
}
function executionModel(node: ThoughtNode) {
  return resolveNodeModel(node.data, useUiStore.getState().selectedModel, getCachedModels()?.models) ?? ui('默认模型','Default model');
}
function dispatch(c: Context, task: void | Promise<void>) {
  // Do not wait inside a tool call for a second model turn, which can itself need review.
  void Promise.resolve(task).catch(() => toast('error', ui('后续任务未完成，请查看目标节点。', 'Follow-up task failed. Check the target node.')));
  const created = c.checkCurrent().nodes.filter(n => !c.byId.has(n.id));
  return { requested: true, completed: false, created: created.map(n => c.grant(n)).slice(0,20) };
}

function queue(c: Context, input: unknown) {
  const { nodeNumber, mode, index, text, kind, order, offset } = actions.canvas_queue.schema.parse(input);
  const node = c.resolve(nodeNumber);
  if (!supportsPromptQueue(node)) fail('This node cannot host a queue.');
  const entry = Object.values(c.state.queueEntries).find(e => e.state.document.ownerNodeId === node.id);
  const doc = entry?.state.document, runtime = entry?.state.runtime;
  const items = doc?.order.map(id => doc.items[id]) ?? [];
  const locked = entry ? lockedPromptIds(entry.state) : new Set<string>();
  if (mode === 'status') {
    const result = page(items,offset);
    return { exists: !!entry, enabled: runtime?.enabled, reason: runtime?.reason, collapsed: entry?.dock.collapsed,
      ...result, rows: result.rows.map((item,i) => ({ index: (offset ?? 0) + i + 1, kind: item.mode, length: item.text.length,
        attachments: item.attachments.length, locked: locked.has(item.id) })) };
  }
  if (mode !== 'open' && !entry) fail('Open a queue first.');
  if (runtime?.enabled && !['pause','hide','open'].includes(mode)) fail('Pause the queue before editing.');
  const item = index ? items[index - 1] : undefined;
  if (['edit','delete'].includes(mode) && (!item || locked.has(item.id))) fail('Missing or locked item.');
  if (mode === 'add' && !text?.trim() || mode === 'edit' && text === undefined && kind === undefined) fail('Provide prompt changes.');
  if (mode === 'reorder' && (!order || order.length !== items.length || new Set(order).size !== items.length
    || order.some((v,i) => v > items.length || locked.has(items[i].id) && v !== i + 1))) fail('Expected a permutation preserving locked positions.');
  const preferences = settings();
  const review = ui('修改提示队列 ', 'Change prompt queue ') + mode + ' ' + (index ?? '')
    + (mode === 'start' ? '\n' + warning() + '\n' + executionModel(node) + '\n'
      + items.map((i,k) => (k+1) + ' · ' + i.mode + ' · ' + ui('附件 ', 'Attachments ') + i.attachments.length + '\n' + i.text).join('\n')
      : '\n' + JSON.stringify({ kind, text, order }));
  return c.plan([node], { mode, index, items: items.length }, live => {
    if (mode === 'open') {
      const rect = createCanvasSpatial(live.nodes).geometry(node);
      requireValue(ensurePromptQueue(c.canvasId,node.id,{ nodeId: node.id, side: 'right', offsetY: 0 },rect), 'queue');
      return { opened: true };
    }
    const scope = queueScope(entry!);
    switch (mode) {
      case 'start': case 'pause':
        setQueueEnabled(scope,mode === 'start');
        return { requested: mode, completed: false };
      case 'hide': hidePromptQueue(scope); break;
      case 'delete':
        if (!deletePrompt(scope,item!.id)) fail('Queue item unavailable.');
        break;
      case 'reorder': reorderPrompts(scope,order!.map(i => items[i-1].id)); break;
      case 'add': case 'edit': {
        live.pushHistory();
        const id = mode === 'add' ? requireValue(addPrompt(scope), 'new item') : item!.id;
        updatePrompt(scope,id,{ ...(text !== undefined && { text }), ...(kind && { mode: kind }) });
        live.pushHistory();
        const saved = c.checkCurrent().queueEntries[scope.queueId]?.state.document.items[id];
        if (!saved || text !== undefined && saved.text !== text || kind && saved.mode !== kind) fail('Queue did not accept changes. Inspect status.');
        break;
      }
    }
    return { count: c.checkCurrent().queueEntries[scope.queueId]?.state.document.order.length };
  }, { review, deletion: mode === 'delete', allowBusy: true, allowOwner: mode !== 'start', wholeGraph: mode === 'start',
    check: () => preferences === settings() && c.checkCurrent().queueEntries === c.state.queueEntries });
}

export async function runAction(name: Action, input: unknown, c: Context): Promise<object> {
  const prefs = settings();
  switch (name) {
    case 'canvas_dispatch': return dispatchPlan(c, input, settings, warning());
    case 'canvas_status':
    case 'canvas_wait': return inspectRun(c, name, input);
    case 'canvas_result': return readResult(c, input);
    case 'canvas_cancel': return cancelRun(c, input);
    case 'canvas_queue': return queue(c,input);
    case 'canvas_execute': {
      const { mode, nodeNumber } = actions[name].schema.parse(input);
      const node = c.resolve(nodeNumber), { stepKind, question, runnableEnvironment } = node.data;
      if (!isRunnableKind(stepKind)) fail('Expected a runnable node.');
      const key = runnableTaskKey(c.canvasId,node.id);
      const task = useRunnableTasks.getState().active.get(key);
      if (mode === 'interrupt') {
        if (!task) fail('No active run.');
        return c.plan([node], { mode }, async () => {
          await interruptRunnableNode(c.canvasId,node.id);
          return { requested: mode, completed: false };
        }, { review: ui('请求中断正在执行的代码。','Request interruption of running code.'), allowBusy: true,
          check: () => useRunnableTasks.getState().active.get(key)?.runId === task.runId });
      }
      if (!isLocalRunnableApp() || !useRunnableTasks.getState().available || !question.trim()) fail('Runner or saved source unavailable.');
      const review = ui('执行以下代码。可能读写文件、运行本地命令或访问网络，外部影响无法撤销。',
        'Run this code. It can change files, run commands or access the network. External effects cannot be undone.')
        + '\n' + stepKind + ' · ' + JSON.stringify(runnableEnvironment ?? { type: 'local' }) + '\n\n' + question;
      return c.plan([node], { mode, kind: stepKind, length: question.length }, () => {
        if (!runRunnableNode(node.id,stepKind,question)) fail('Code was not submitted.');
        return { requested: mode, completed: false };
      }, { review });
    }
    case 'canvas_generate': {
      const { mode, nodeNumber, question } = actions[name].schema.parse(input);
      const node = c.resolve(nodeNumber), d = node.data;
      if (d.stepKind) fail('Not a dialogue step.');
      if (mode === 'stop') {
        if (!d.isLoading) fail('Nothing running.');
        return c.plan([node], { mode }, live => {
          live.stopGeneration(node.id);
          return { requested: mode, completed: false };
        }, { review: ui('停止这次生成并暂停关联队列。', 'Stop generation and pause its queue.'), allowBusy: true,
          check: () => c.checkCurrent().nodes.some(n => n.id === node.id && n.data.isLoading && n.data.askedAt === d.askedAt
            && n.data.livePromptVersion === d.livePromptVersion) });
      }
      if ((mode === 'ask') !== (question !== undefined))
        fail('Use ask for a new question or send for a saved draft.');
      const body = mode === 'send' ? d.initialDraftText : question ?? d.question;
      if (!body?.trim() || mode === 'send' && (d.responses.length || d.question)) fail('Question or draft unavailable.');
      if (d.digestOf) fail('Use the digest controls to regenerate a file digest.');
      await loadDraftModels(undefined);
      c.checkCurrent();
      const execution = checkSelection(node);
      const { model, effort, fast } = execution;
      const { sources, tokens, images } = incoming(c,node);
      const parents = dialogueInputs(c.state, node, body).nodes;
      const all = [...new Set([...sources, ...parents])].filter(n => n.id !== node.id);
      for (const parent of all) requireReadyInput(c, parent);
      const label = { send: ui('发送草稿','Send draft'), ask: ui('修改问题并发送','Edit and send'),
        regenerate: ui('生成新的同级节点','Generate a sibling'), replay: ui('原位追加一个版本','Append an answer version') }[mode];
      const review = [[label, model, effort, fast ? 'Fast' : ''].filter(Boolean).join(' · '), warning(), ui('当前上游、提及及联动节点 ', 'Existing inputs, mentions and linked tasks ') +
        all.map(n => '#' + n.data.nodeNumber).join(', '), ui('估计上文文本量 / 图片 ', 'Estimated incoming tokens / images ') + tokens + ' / ' + images, body].join('\n\n');
      return c.plan([node], { mode, ...execution, tokens, images, sources: all.length }, () => submitRun(c, [{
        node, dependencies: [], sibling: mode === 'regenerate', valid: () => true,
        submit: live => mode === 'replay' ? live.rerunNode(node.id)
          : mode === 'regenerate' ? live.regenerate(node.id) : live.editQuestion(node.id,body),
      }]), { review, check: () => {
        const live = c.checkCurrent();
        const inputs = new Map(live.nodes.map(n => [n.id, n]));
        return prefs === settings() && JSON.stringify(checkSelection(node)) === JSON.stringify(execution)
          && all.every(old => {
            const current = inputs.get(old.id);
            return current && c.visible(current) && current.data === old.data;
          });
      } });
    }
    case 'canvas_combine': {
      const { nodeNumbers, mode, intent } = actions[name].schema.parse(input);
      const selected = c.many(nodeNumbers), ids = selected.map(n => n.id);
      if (mode === 'weave' && !selected.some(n => visibleHighlights(n.data).length)) fail('No active highlights.');
      const review = (mode === 'merge' ? ui('合并总结所选节点，保留原件。','Merge selected nodes and keep originals.')
        : ui('编织所选节点的高亮。','Weave highlights from the selected nodes.')) + '\n' + warning() + '\n' + (useUiStore.getState().selectedModel ?? '') + '\n' + (intent ?? '');
      return c.plan(selected,{ mode },live => dispatch(c,mode === 'merge' ? live.batchMergeSummarize(ids,false,intent)
        : live.weaveHighlights(ids,intent)), { review, check: () => prefs === settings() });
    }
    default: return fail('Unknown run action.');
  }
}
