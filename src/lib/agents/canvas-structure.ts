import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import { isRunnableKind, type ThoughtNode, type ThoughtEdge } from '../../types';
import { generateId } from '../../utils';
import { arrangeNodes } from '../arrange-selection';
import { planCanvasLayout } from '../canvas-layout';
import { buildContentNode } from '../content';
import { applyEdgeSettings, readEdgeSettings } from '../edge-edit';
import { fitFrameNodes, frameContentIds, isFrameNode } from '../frames';
import { getDescendantIds, type EdgeRelation } from '../graph';
import { withQuestionExecution } from '../node-execution';
import { canReorderNodeLayer } from '../node-layer';
import { newQuestionWidth, applySelectionGeometry } from '../node-geometry';
import { buildQuestionDraft } from '../question-draft';
import { useUiStore } from '../ui-store';
import { ensureAgentsFresh, getModelsOnce } from '../use-models';
import { LAYOUT_V_GAP } from '../constants';
import { draftSelection, executionDetails } from './canvas-draft';
import { createCanvasSpatial } from './canvas-spatial';
import { canvasView } from './canvas-view';
import { fail, requireValue, ui, type Action, type Context } from './canvas-operations';

function geometryPlan(c: Context, nodes: ThoughtNode[], check?: () => boolean) {
  const before = createCanvasSpatial(c.nodes), after = createCanvasSpatial(nodes);
  const changed = nodes.filter(n => n !== c.byId.get(n.id));
  if (changed.some(n => !c.visible(n))) fail('Unscoped objects would also move. Request their geometry first.');
  if (!changed.length) return { changed: false };
  const targets = changed.map(n => c.byId.get(n.id)!);
  function box(node: ThoughtNode, spatial: typeof before) {
    const { x, y, width, height } = spatial.geometry(node);
    return [x, y, width, height];
  }
  const changes = changed.slice(0, 20).map((n,i) => ({ target: c.ref(n), before: box(targets[i], before), after: box(n, after) }));
  return c.plan(targets, { changes, units: 'x,y,width,height' }, live => {
    const map = new Map(changed.map(n => [n.id, n]));
    // Preserve any stream and editor data that advanced while the preview was open.
    c.commit({ nodes: live.nodes.map(node => {
      const draft = map.get(node.id);
      if (!draft) return node;
      const old = c.byId.get(node.id)!;
      const data = { ...node.data };
      for (const key of ['layoutDirection','edgeRouteDefault','lockAspectRatio','contentHeightIntent','fitContentHeight',
        'heightBeforeFit','keepOverviewHeight','overviewResizeHeight','mindMap'] as const) {
        if (draft.data[key] !== old.data[key]) Object.assign(data, { [key]: draft.data[key] });
      }
      return { ...node, data, position: draft.position, width: draft.width, height: draft.height,
        style: draft.style === old.style ? node.style : draft.style,
        measured: draft.measured === old.measured ? node.measured : draft.measured };
    }) });
    const saved = c.checkCurrent().nodes;
    const spatial = createCanvasSpatial(saved);
    return { changed: changed.length, geometry: saved.filter(n => map.has(n.id)).slice(0, 20)
      .map(n => ({ target: c.ref(n), ...spatial.geometry(n) })) };
  }, { geometry: true, check, allowOwner: true, allowBusy: true });
}

function newEdge(nodes: ThoughtNode[], edges: ThoughtEdge[], source: ThoughtNode, target: ThoughtNode, relation: EdgeRelation) {
  if (source === target || [source,target].some(n => isFrameNode(n) || n.connectable === false)) fail('Invalid endpoints.');
  if (edges.some(e => e.source === source.id && e.target === target.id)) fail('Connection already exists.');
  const edge = requireValue(buildQuestionDraft({ nodes }, { parentId: source.id }, target.id)?.edge, 'connection');
  // Always transition into a structural edge so the editor checks the evolving DAG.
  edge.id = generateId();
  edge.data = { isAssociation: true, ...(relation === 'reference' && { isCrossLink: true }) };
  if (relation === 'association') edge.style = { ...edge.style, strokeDasharray: '2 5' };
  const result = applyEdgeSettings(edge, nodes, edges, { ...readEdgeSettings(edge), relation });
  if (!result.ok) fail(result.error);
  return result.edge;
}

async function edgePlan(c: Context, input: unknown) {
  const { changes, previewContext } = actions.canvas_edges.schema.parse(input);
  const touched = new Set<ThoughtNode>();
  let edges = c.edges;
  const impact = new Set<string>();
  const details = changes.map(({ from, to, mode, contextOrder, ...patch }) => {
    const a = c.resolve(from), b = c.resolve(to);
    if (a.id === b.id || b.id === c.nodeId || b.data.isLoading) fail('Invalid or busy target.');
    touched.add(a); touched.add(b);
    let edge: ThoughtEdge;
    if (mode === 'add') {
      edge = newEdge(c.nodes, edges, a, b, requireValue(patch.relation,'relation'));
      edges = [...edges, edge];
    } else {
      const matches = edges.filter(e => e.source === a.id && e.target === b.id);
      if (matches.length !== 1) fail('Missing or ambiguous connection.');
      edge = matches[0];
    }
    const before = mode === 'add' ? undefined : readEdgeSettings(edge).relation;
    if (mode === 'remove') {
      if (Object.keys(patch).length || contextOrder !== undefined) fail('Remove only accepts endpoints.');
      edges = edges.filter(e => e.id !== edge.id);
    } else {
      const result = applyEdgeSettings(edge, c.nodes, edges, { ...readEdgeSettings(edge), ...patch });
      if (!result.ok) fail(result.error);
      const next = result.edge;
      if (contextOrder !== undefined) next.data = { ...next.data, contextOrder };
      edges = edges.map(e => e.id === edge.id ? next : e);
    }
    impact.add(b.id);
    for (const id of getDescendantIds(b.id, edges)) impact.add(id);
    return { from, to, before, after: mode === 'remove' ? undefined : patch.relation ?? before };
  });
  const affected = c.nodes.filter(n => impact.has(n.id) && c.visible(n));
  const incoming = previewContext && (await import('./canvas-query')).incoming;
  const delta = incoming ? affected.slice(0,20).map(node => {
    const before = incoming(c,node), after = incoming(c,node,edges);
    return { target: c.ref(node), tokens: after.tokens - before.tokens, images: after.images - before.images };
  }) : undefined;
  return c.plan([...touched], { changes: details.slice(0,20), affected: affected.slice(0,20).map(c.ref), affectedCount: affected.length, delta }, live => {
    const selected = new Set(live.edges.filter(e => e.selected).map(e => e.id));
    c.commit({ edges: edges.map(edge => !!edge.selected === selected.has(edge.id) ? edge : { ...edge, selected: selected.has(edge.id) }) });
    return { connections: changes.length };
  }, { allowOwner: true, allowBusy: true, deletion: changes.some(change => change.mode === 'remove'),
    check: () => c.checkCurrent().edges.every((edge,i) => edge.data === c.edges[i]?.data),
    review: ui('修改连线可能改变下游提问使用的内容。', 'Connection changes can affect future context.') + '\n' +
      changes.map(change => '#' + change.from + ' → #' + change.to + '  ' + change.mode + ' ' + JSON.stringify(change)).join('\n') });
}

async function buildPlan(c: Context, input: unknown) {
  const args = actions.canvas_build.schema.parse(input);
  if (args.nodes.some(n => n.kind === 'api' || n.kind === 'chat')) await getModelsOnce();
  if (args.nodes.some(n => ['agent','chat','codex','codex-chat'].includes(n.kind))) await ensureAgentsFresh();
  c.checkCurrent();
  const batch = new Map<string, ThoughtNode>();
  let anchor = args.anchorNumber ? c.resolve(args.anchorNumber) : c.byId.get(c.surfaceId)!;
  const nodes = [...c.nodes], edges = [...c.edges];
  for (const spec of args.nodes) {
    const { kind, key, model, displayName, text } = spec;
    if (batch.has(key)) fail('Duplicate batch key.');
    const width = newQuestionWidth();
    if ((spec.x === undefined) !== (spec.y === undefined)) fail('Supply x and y together.');
    const { x, y } = spec.x !== undefined && spec.y !== undefined ? { x: spec.x, y: spec.y }
      : createCanvasSpatial(nodes).placement(anchor, width, 'right', LAYOUT_V_GAP);
    let node: ThoughtNode;
    if (kind === 'markdown' || isRunnableKind(kind)) {
      if (model || spec.effort !== undefined || spec.fast !== undefined) fail('Execution settings require a dialogue draft.');
      node = buildContentNode(kind, { x, y }, { question: text, displayName });
    } else {
      node = buildQuestionDraft({ nodes }, { position: { x, y } }, generateId())!.node;
      node.selected = false;
      node.data = { ...node.data, displayName, isEditing: false, questionEditor: undefined };
      const { choices, selection } = draftSelection(spec);
      node.data = { ...withQuestionExecution(node.data, selection, undefined, choices), initialDraftText: text };
    }
    nodes.push(node);
    batch.set(key, node);
    anchor = node;
  }
  for (const { from, to, relation } of args.edges ?? []) {
    const a = typeof from === 'number' ? c.resolve(from) : requireValue(batch.get(from),'source key');
    edges.push(newEdge(nodes, edges, a, requireValue(batch.get(to),'target key'), relation));
  }
  return c.plan([], { create: [...batch.keys()], edges: edges.length - c.edges.length, sent: false }, live => {
    c.commit({ nodes: [...live.nodes, ...batch.values()], edges: [...live.edges, ...edges.slice(c.edges.length)] });
    const current = c.checkCurrent();
    const created = [...batch].map(([key, node]) => {
      const saved = current.nodes.find(n => n.id === node.id)!;
      c.created(saved);
      return { key, nodeNumber: c.grant(saved), ...(saved.data.stepKind ? { kind: saved.data.stepKind } : executionDetails(saved.data)) };
    });
    return { created, sent: false };
  }, { geometry: true, review: ui('批量新建节点和连线，不发送。', 'Create nodes and connections without sending.') +
    '\n' + args.nodes.map(n => [n.key, n.kind, batch.get(n.key)?.data.model, n.effort, n.text].filter(Boolean).join(' · ')).join('\n') + '\n' + JSON.stringify(args.edges ?? []) });
}

export function copyReceipt(c: Context) {
  const copies = c.checkCurrent().nodes.filter(n => !c.byId.has(n.id));
  if (!copies.length) return fail('Nothing copied.');
  return { count: copies.length, created: copies.map(n => c.grant(n)).slice(0,20) };
}

export async function structureAction(name: Action, input: unknown, c: Context): Promise<object> {
  const { nodes, edges, many, plan } = c;
  switch (name) {
    case 'canvas_transform': {
      const { changes } = actions[name].schema.parse(input);
      const targets = many(changes.map(a => a.target));
      let next = nodes;
      changes.forEach(({ target, ...patch }, index) => {
        if (!Object.keys(patch).length) fail('Empty transformation for ' + target);
        const node = targets[index];
        if (patch.dx !== undefined || patch.dy !== undefined) {
          if (patch.x !== undefined || patch.y !== undefined) fail('Use absolute x/y or relative dx/dy, not both.');
          const box = createCanvasSpatial(nodes).geometry(node);
          patch.x = box.x + (patch.dx ?? 0);
          patch.y = box.y + (patch.dy ?? 0);
          delete patch.dx;
          delete patch.dy;
        }
        if (patch.x !== undefined || patch.y !== undefined) {
          const world = createCanvasSpatial(next).geometry(next.find(n => n.id === node.id)!);
          const local = next.find(n => n.id === node.id)!.position;
          if (patch.x !== undefined) patch.x += local.x - world.x;
          if (patch.y !== undefined) patch.y += local.y - world.y;
        }
        next = applySelectionGeometry(next, [node.id], patch);
      });
      return geometryPlan(c, next);
    }
    case 'canvas_arrange': {
      const { targets, mode, reference } = actions[name].schema.parse(input);
      const rect = reference === 'viewport' ? canvasView(c.canvasId).rect : undefined;
      const result = arrangeNodes(nodes, many(targets).map(n => n.id), mode, reference, rect);
      if (result.reason) fail(result.reason);
      return geometryPlan(c, result.nodes, rect && (() => JSON.stringify(canvasView(c.canvasId).rect) === JSON.stringify(rect)));
    }
    case 'canvas_layout': {
      const { targets, direction, method = 'chains', density = 'standard', route = 'auto' } = actions[name].schema.parse(input);
      const result = await planCanvasLayout(nodes, edges, { direction, method, density, route }, many(targets).map(n => n.id));
      if (result.error) fail(result.error);
      return geometryPlan(c, result.nodes);
    }
    case 'canvas_layer': {
      const { targets, mode } = actions[name].schema.parse(input);
      const chosen = many(targets), ids = chosen.map(n => n.id);
      if (!canReorderNodeLayer(nodes, ids, mode)) return { changed: false };
      return plan(chosen, { mode }, live => live.reorderSelection(ids,mode), { geometry: true, allowOwner: true, allowBusy: true });
    }
    case 'canvas_select': {
      const { targets = [], mode, x, y, zoom } = actions[name].schema.parse(input);
      const chosen = many(targets), ids = chosen.map(n => n.id);
      if ((mode === 'clear' || mode === 'center') !== !chosen.length || mode === 'focus' && chosen.length !== 1
        || mode === 'center' && (x === undefined || y === undefined)
        || mode !== 'center' && (x !== undefined || y !== undefined || zoom !== undefined)) fail('Invalid view arguments.');
      return plan(chosen, { mode }, async live => {
        if (mode === 'select' || mode === 'clear' || mode === 'focus') live.setSelectedNodeIds(ids);
        if (mode === 'focus') useUiStore.getState().setPanelOpen(true,ids[0]);
        if (mode === 'fit' || mode === 'focus' || mode === 'center') {
          const { flow } = canvasView(c.canvasId);
          const moved = mode === 'center' ? await flow.setCenter(x!, y!, { zoom: zoom ?? flow.getZoom() })
            : await flow.fitView({ nodes: ids.map(id => ({ id })), padding: 0.15 });
          return { moved };
        }
      }, { geometry: true, allowOwner: true, allowBusy: true });
    }
    case 'canvas_frame': {
      const { targets, mode, ...patch } = actions[name].schema.parse(input);
      const chosen = many(targets), ids = chosen.map(n => n.id);
      if (chosen.some(n => isFrameNode(n) === (mode === 'create'))) fail('Expected frames, or content nodes for create.');
      if ((mode === 'edit') !== !!Object.keys(patch).length || (patch.title !== undefined && ids.length !== 1)) fail('Invalid frame properties.');
      if (mode === 'fit') return geometryPlan(c, fitFrameNodes(nodes, ids));
      const include = mode === 'contents' || mode === 'copyWithContents';
      const members = include ? frameContentIds(nodes, ids, mode === 'copyWithContents').map(id => c.byId.get(id)!) : [];
      if (members.some(n => !c.visible(n))) fail('Frame contains objects outside the granted scope.');
      const copying = mode === 'copyWithContents' || mode === 'copy';
      return plan([...new Set([...chosen, ...members])], { mode, ...patch }, live => {
        if (mode === 'create') {
          const id = requireValue(live.createFrameFromSelection(ids), 'new frame');
          return { frame: c.grant(c.checkCurrent().nodes.find(n => n.id === id)!) };
        }
        if (mode === 'edit') live.setFrameProperties(ids,patch);
        else if (mode === 'contents') live.selectFrameContents(ids);
        else {
          live.duplicateFrames(ids,include);
          return copyReceipt(c);
        }
      }, { geometry: mode !== 'edit', allowOwner: !copying, allowBusy: !copying, review: copying
        ? ui('复制分区，包含成员数量 ', 'Copy frames. Included member count ') + members.length
        : mode === 'edit' ? ui('修改分区属性 ', 'Edit frames ') + JSON.stringify(patch) : undefined });
    }
    case 'canvas_edges': return edgePlan(c,input);
    case 'canvas_build': return buildPlan(c,input);
    default: return fail('Unknown structure operation.');
  }
}
