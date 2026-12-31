import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import { isRunnableKind, type ThoughtNode } from '../../types';
import { countTokens } from '../../utils';
import { buildQuestionContext } from '../../store/context-builder';
import { searchCanvas, canvasNodeKind } from '../canvas-search';
import { frameMembers, isFrameNode } from '../frames';
import { edgeRelation } from '../graph';
import { useUiStore } from '../ui-store';
import { hasNativeOfficeSource } from '../office-formats';
import { executionDetails } from './canvas-draft';
import { supportsPromptQueue } from '../../store/prompt-queues';
import { createCanvasSpatial } from './canvas-spatial';
import { canvasView } from './canvas-view';
import { fail, page, ui, type Context, type Action } from './canvas-operations';

export function incoming(c: Context, node: ThoughtNode, edges = c.edges) {
  const context = buildQuestionContext(node, c.nodes, edges, c.state.staleIds, useUiStore.getState().explicitContextOnly);
  const tokens = context.messages.reduce((sum, m) => sum + countTokens(m.content), 0);
  const ids = new Set([...context.sources.map(s => s.refSourceId ?? s.nodeId), ...context.imageSources.map(s => s.nodeId)]);
  ids.delete(undefined);
  const sources = c.nodes.filter(n => ids.has(n.id));
  return { tokens, layerTokens: context.layerTokens, images: context.images.length, sources };
}

function accessTargets(c: Context, args: ReturnType<typeof actions.canvas_access.schema.parse>) {
  if ((args.scope === 'nodes') !== !!args.nodeNumbers) fail('Use nodeNumbers only for the nodes scope.');
  const numbers = new Set(args.nodeNumbers);
  const state = c.checkCurrent();
  const selection = new Set([...state.selectedNodeIds, state.selectedNodeId]);
  const targets = state.nodes.filter(n => !n.hidden && !n.data.mindMap && !n.data.promptReservation && (isFrameNode(n) || n.data.nodeNumber)
    && (args.access !== 'edit' || (n.id !== c.nodeId && (isRunnableKind(n.data.stepKind) || n.data.stepKind === 'markdown'
      || n.data.stepKind === 'file' && n.data.attachments?.some(file => hasNativeOfficeSource(file) || /\.(md|markdown|txt)$/i.test(file.name)))))
    && (args.scope === 'canvas' || (args.scope === 'selection' ? selection.has(n.id) : numbers.has(n.data.nodeNumber!))));
  if (!targets.length || (args.nodeNumbers && targets.length !== numbers.size)) fail('Scope empty or unavailable.');
  return targets;
}

export async function queryAction(name: Action, input: unknown, c: Context): Promise<object> {
  const { state, nodes, edges, visible, byId, resolve, ref, selected, canRead } = c;
  const spatial = createCanvasSpatial(nodes);
  switch (name) {
    case 'canvas_access': {
      const args = actions[name].schema.parse(input);
      const targets = accessTargets(c, args);
      const readable = args.access === 'text';
      const scope = args.scope === 'canvas' ? ui('当前画布全部对象', 'All objects on this canvas')
        : args.scope === 'selection' ? ui('当前选区', 'Current selection') : ui('指定节点', 'Named nodes');
      const detail = args.access === 'edit'
        ? ui('允许本轮助手读取并直接改写所列 Markdown 和代码节点，每次保存都检查读取版本。不会运行代码。文档仅允许检查字段和提交人工审阅。', 'Allow this turn to read and directly edit listed Markdown and code with revision checks. No execution. Office access is limited to inspection and reviewed proposals.')
        : readable
        ? ui('允许本轮助手读取位置、已保存的正文、历史问答、高亮和附件名称。不会读取输入框草稿或文件原件。', 'Allow this turn to read geometry, saved text, answer history, highlights and attachment names. Excludes editor drafts and file bytes.')
        : ui('允许本轮助手查询位置、分区、连线和状态。', 'Allow this turn to inspect geometry, frames, edges and status.');
      const labels = args.scope === 'canvas' && args.access !== 'edit' ? '' : targets.map(n => isFrameNode(n) ? n.data.question : '#' + ref(n)).join(', ');
      await c.approve([scope + ' (' + targets.length + ')', detail, labels].filter(Boolean).join('\n'));
      const now = accessTargets(c, args);
      if (now.length !== targets.length || now.some((n, i) => n.id !== targets[i].id)) fail('Scope changed. No access granted.');
      if (args.access === 'edit') for (const n of now) c.grantedEdits.add(n.id);
      const refs = now.map(n => c.grant(n, readable));
      return { access: args.access, count: refs.length, targets: refs.slice(0, 20) };
    }
    case 'canvas_view': {
      const { offset } = actions[name].schema.parse(input);
      const { rect, zoom } = canvasView(c.canvasId);
      const uiState = useUiStore.getState();
      const focus = byId.get(uiState.readerNodeId ?? uiState.panelNodeId ?? state.selectedNodeId ?? '');
      const inScope = nodes.filter(n => visible(n) && selected.has(n.id));
      const inView = nodes.filter(visible).filter(node => {
        const b = spatial.geometry(node);
        return b.x < rect.x + rect.width && b.y < rect.y + rect.height && b.right > rect.x && b.bottom > rect.y;
      });
      return { rect, zoom, focus: focus && visible(focus) ? ref(focus) : undefined,
        selection: page(inScope.map(ref), offset), visible: page(inView.map(ref), offset) };
    }
    case 'canvas_inspect': {
      const { target } = actions[name].schema.parse(input);
      const node = resolve(target), d = node.data;
      const frame = isFrameNode(node), kind = canvasNodeKind(node);
      const draft = d.initialDraftText !== undefined;
      const locked = useUiStore.getState().condenseRun.status === 'building';
      const blocker = locked ? 'locked' : node.id === c.nodeId ? 'running-owner' : c.blocker(node);
      const readable = canRead(node);
      const available = ['canvas_select', ...(frame ? ['canvas_frames'] : ['canvas_graph', 'canvas_nearby'])];
      if (readable && !frame) available.push('canvas_text', 'canvas_marks');
      else if (c.ownDraft(node)) available.push('canvas_text');
      if (!frame) available.push('canvas_attachments');
      if (blocker === 'running' && (d.isLoading || isRunnableKind(kind))) {
        available.push(d.isLoading ? 'canvas_generate' : 'canvas_execute');
      }
      if (!blocker) {
        available.push('canvas_transform', 'canvas_arrange', 'canvas_layout', 'canvas_layer', 'canvas_nodes');
        if (frame) available.push('canvas_frame');
        else {
          available.push('canvas_edges', 'canvas_update');
          if (!d.stepKind) available.push('canvas_generate');
          if (!d.stepKind) available.push('canvas_model');
          if (d.responses.length > 1) available.push('canvas_version');
          if (isRunnableKind(kind)) available.push('canvas_execute');
          if (supportsPromptQueue(node)) available.push('canvas_queue');
        }
      }
      return { target, kind, draft, readable, draftReadable: draft && (c.text.has(node.id) || c.ownDraft(node)),
        blocker, model: d.model, lane: d.executionKind, collapsed: d.isCollapsed,
        execution: d.stepKind ? undefined : executionDetails(d),
        archived: !!d.archived, version: d.responseIndex + 1, versions: d.responses.length,
        run: d.runResult && { status: d.runResult.status, exitCode: d.runResult.exitCode, sourceChanged: d.runResult.source !== d.question },
        stale: state.staleIds.includes(node.id), judgedRelevant: state.staleVerdicts[node.id]?.p, available };
    }
    case 'canvas_text': {
      const { nodeNumber, part, offset = 0, limit = 1000, version } = actions[name].schema.parse(input);
      const node = resolve(nodeNumber), d = node.data;
      const ownDraft = part === 'draft' && c.ownDraft(node);
      if (!ownDraft) c.read(nodeNumber);
      if (!ownDraft && !c.text.has(node.id) && (version !== undefined && d.stepKind || part !== 'question' && (part !== 'answer' || d.stepKind))) {
        fail('Request canvas_access with text scope to read additional fields.');
      }
      if (version !== undefined && (version > d.responses.length || part === 'draft' || part === 'output')) fail('Version unavailable.');
      const index = version === undefined ? d.responseIndex : version - 1;
      const value = part === 'question' ? (version ? d.questions?.[index] : undefined) ?? d.question
        : part === 'answer' ? d.responses[index] : part === 'draft' ? d.initialDraftText
          : part === 'output' ? d.runResult?.output : d.summaries?.[Math.max(0,index)] ?? (index === d.responseIndex ? d.summary : undefined);
      if (value === undefined) fail('No saved text for this field.');
      return { nodeNumber, part, version: index >= 0 ? index + 1 : undefined, length: value.length,
        text: value.slice(offset, offset + limit), nextOffset: offset + limit < value.length ? offset + limit : undefined };
    }
    case 'canvas_search': {
      const { query, selection, nodeNumbers, offset } = actions[name].schema.parse(input);
      const eligible = (nodeNumbers ? c.many(nodeNumbers) : nodes)
        .filter(n => canRead(n) && (!selection || selected.has(n.id)) && !isFrameNode(n));
      // The implicit grant is for the actual source only, never adjacent fields.
      const results = searchCanvas(eligible.map(n => c.text.has(n.id) ? n : {
        ...n, data: { ...n.data, response: n.data.stepKind ? '' : n.data.response,
          highlights: [], attachments: [], summaries: [], summary: undefined, promptGuidance: undefined },
      }), query);
      const hits = page(results, offset);
      return { searched: eligible.length, hits: hits.rows.map(({ nodeId, ...hit }) => ({ target: ref(byId.get(nodeId)!), ...hit })), nextOffset: hits.nextOffset };
    }
    case 'canvas_frames': {
      const { frame, offset } = actions[name].schema.parse(input);
      if (frame !== undefined) {
        const node = resolve(frame);
        if (!isFrameNode(node)) fail('Expected a frame ref.');
        return page(frameMembers(node, nodes).filter(visible).map(ref), offset);
      }
      const result = page(nodes.filter(n => isFrameNode(n) && visible(n)), offset);
      return { ...result, rows: result.rows.map(n => ({ frame: ref(n), title: n.data.question.slice(0, 120),
        carry: n.data.frameCarry !== false, color: n.data.frameColor ?? 'gray', ...spatial.geometry(n),
        members: frameMembers(n, nodes).filter(visible).length })) };
    }
    case 'canvas_nearby': {
      const { nodeNumber, nodeNumbers, offset, overlapOnly } = actions[name].schema.parse(input);
      const node = resolve(nodeNumber), a = spatial.geometry(node);
      const others = (nodeNumbers ? c.many(nodeNumbers) : nodes.filter(visible)).filter(n => n !== node && !isFrameNode(n));
      const bounds = { x: a.x, y: a.y, right: a.right, bottom: a.bottom };
      const hits = others.map(n => {
        const b = spatial.geometry(n);
        bounds.x = Math.min(bounds.x, b.x); bounds.y = Math.min(bounds.y, b.y);
        bounds.right = Math.max(bounds.right, b.right); bounds.bottom = Math.max(bounds.bottom, b.bottom);
        const gapX = Math.max(b.x - a.right, a.x - b.right), gapY = Math.max(b.y - a.bottom, a.y - b.bottom);
        const dx = b.center.x - a.center.x, dy = b.center.y - a.center.y;
        return { nodeNumber: ref(n), dx, dy, gapX, gapY, overlap: gapX < 0 && gapY < 0,
          distance: Math.hypot(Math.max(gapX, 0), Math.max(gapY, 0)), sameTop: a.y === b.y, sameLeft: a.x === b.x };
      }).filter(row => !overlapOnly || row.overlap).sort((a,b) => a.distance - b.distance);
      return { bounds, frames: nodes.filter(n => visible(n) && isFrameNode(n) && frameMembers(n, nodes).includes(node)).map(ref).slice(0, 20),
        ...page(hits, offset) };
    }
    case 'canvas_graph': {
      const { nodeNumber, direction, depth = 100, include = 'continue', offset } = actions[name].schema.parse(input);
      const start = resolve(nodeNumber);
      const neighbors = new Map<string, Set<string>>();
      function add(from: string, to: string) {
        const set = neighbors.get(from) ?? new Set<string>();
        set.add(to); neighbors.set(from, set);
      }
      for (const edge of edges) {
        const relation = edgeRelation(edge);
        if (include !== 'all' && (relation === 'association' || (include === 'continue' && relation !== 'continue'))) continue;
        if (direction !== 'up') add(edge.source, edge.target);
        if (direction !== 'down') add(edge.target, edge.source);
      }
      const queue = [{ node: start, depth: 0 }], seen = new Set([start.id]);
      for (const entry of queue) {
        if (entry.depth >= depth) continue;
        for (const id of neighbors.get(entry.node.id) ?? []) {
          const node = byId.get(id);
          if (!node || !visible(node) || seen.has(id)) continue;
          seen.add(id); queue.push({ node, depth: entry.depth + 1 });
        }
      }
      return page(queue.slice(1).map(hit => ({ nodeNumber: ref(hit.node), depth: hit.depth })), offset);
    }
    case 'canvas_preview_context': {
      const { nodeNumber, offset } = actions[name].schema.parse(input);
      const node = resolve(nodeNumber);
      const { sources, ...stats } = incoming(c, node);
      const baseline = c.messages.filter(m => m.canvasSource && m.canvasSource.layer !== 'system'
        && m.canvasSource.nodeId !== c.nodeId).reduce((sum,m) => sum + countTokens(m.content), 0);
      const visibleSources = sources.filter(visible);
      return { ...stats, deltaVsTurn: stats.tokens - baseline, hidden: sources.length - visibleSources.length,
        excludedAttachments: node.data.excludedAttachmentIds?.length ?? 0,
        ...page(visibleSources.map(n => ({ nodeNumber: ref(n), version: n.data.responseIndex + 1 })), offset) };
    }
    default: return fail('Unknown read operation.');
  }
}
