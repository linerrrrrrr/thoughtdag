import type { StateCreator } from 'zustand';
import type { ThoughtNode, ThoughtEdge } from '../../types';
import { generateId } from '../../utils';
import { placeNewNodes } from '../../lib/layout';
import { graphAfterInsertion } from '../../lib/canvas-selection';
import { getContextPath, getDescendantIds, isStructuralEdge, selectionSinks } from '../../lib/graph';
import { COLORS } from '../../lib/constants';
import { newQuestionWidth } from '../../lib/node-geometry';
import { withInitialQuestionHeight } from '../../lib/node-content-height';
import type { ContextMessage } from '../../lib/api';
import { buildContext, buildIncomingContext, buildQuestionContext } from '../context-builder';
import { runNodeGeneration } from '../streaming';
import { abortNodeRun } from '../running-tasks';
import { canvasIdFor } from '../canvas-sessions';
import { useUiStore, toast, recallSnapshot } from '../../lib/ui-store';
// the stale set a request carries is the one the preview shows: the fingerprint's minus the judge's dismissals (#51)
import { shownStaleIds } from '../../lib/stale-judge';
import { t, fmt } from '../../i18n';
import type { StoreState, LlmSlice, AddQuestionOptions } from '../types';
import { condenseGuard } from '../../lib/condense-guard';
import { requestAgentStop } from '../../lib/agents/agent-runtime';
import { inheritedNodeExecution, withQuestionExecution } from '../../lib/node-execution';
import { getCachedModels, rememberDraftExecutionModel } from '../../lib/use-models';
import { canReferenceCanvasNode, resolveNodeNumberReferences } from '../../lib/node-numbers';
import { isMindMapAnchor } from '../../lib/mind-map-context';
import { pruneHighlights, resolvedHighlights, visibleHighlights } from '../../lib/highlight-match';
import { isHighlightRulerHandle, linkedHighlight } from '../../lib/overview-ruler';
import { pauseOwnerQueues } from '../prompt-queues';
import { sameContent } from '../node-content';
import { removeGraphItems } from '../../lib/side-chat-graph';
import { usesRecall } from '../../lib/context-policy';

function askPermissions(draft?: ThoughtNode['data']) {
  const ui = useUiStore.getState();
  return {
    webSearch: !ui.explicitContextOnly && (draft?.webSearch ?? ui.webSearchEnabled),
    scholarSearch: !ui.explicitContextOnly && (draft?.scholarSearch ?? ui.scholarSearchEnabled),
    // A docked composer owns the displayed choices. Leave the main
    // composer's one-ask override alone, even when the side draft has none.
    ...(draft ? { recall: usesRecall(ui, draft.recall), recallReach: draft.recallReach ?? ui.recallReach,
      recallScale: draft.recallScale ?? ui.recallScale } : recallSnapshot()),
  };
}

/** Graph anchors are local inputs to this turn, never canvas wires. */
function resolveMentions(targetId: string, question: string, nodes: ThoughtNode[], edges: ThoughtEdge[], picked: string[] = [], replay = false) {
  const numbered = resolveNodeNumberReferences(question, nodes, edges);
  const wanted = new Set([...picked, ...numbered.nodes.filter(n => !replay || !n.data.mindMap).map(node => node.id)]);
  if (!wanted.size) return { edges, graphReferenceIds: undefined };
  const graphIds: string[] = [];
  const upstream = new Set(getContextPath(targetId, nodes, edges, { wholeNodesOnly: true }).map(node => node.id));
  const extra: ThoughtEdge[] = [];
  for (const id of wanted) {
    const source = nodes.find(n => n.id === id);
    if (id === targetId || !source || !canReferenceCanvasNode(source)) continue;
    if (source.data.mindMap) {
      if (isMindMapAnchor(source, edges)) graphIds.push(id);
      continue;
    }
    if (upstream.has(id) || (replay && picked.includes(id))) continue;
    const defaultId = `crosslink-${id}-${targetId}`;
    extra.push({
      id: edges.some(edge => edge.id === defaultId) ? `crosslink-${generateId()}` : defaultId, source: id, target: targetId,
      sourceHandle: 'branch', targetHandle: 'left', type: 'smoothstep',
      style: { stroke: COLORS.accent, strokeDasharray: '8 4', strokeWidth: 2 },
      animated: true, data: { isCrossLink: true, createdAt: new Date().toISOString() },
    });
  }
  if (extra.length) toast('info', fmt(t('mention.wired'), { n: extra.length }), 6000);
  return { edges: extra.length ? [...edges, ...extra] : edges, graphReferenceIds: graphIds.length ? graphIds : undefined };
}

export const createLlmSlice: StateCreator<StoreState, [], [], LlmSlice> = (set, get) => ({
  addQuestion: async (question: string, opts: AddQuestionOptions = {}) => {
    if (condenseGuard()) return;
    const { parentId, initialAttachments, excludeAllInheritedAttachments, mentions } = opts;
    const parent = parentId ? get().nodes.find(n => n.id === parentId) : undefined;
    if (parentId && (!parent || parent.data.mindMap || !canReferenceCanvasNode(parent))) return;
    // the ask is one step, recorded when its answer lands (settleNode); settle what came before it
    get().pushHistory();
    const id = generateId();
    get().logEvent('ask', id, { chars: question.length, ...(parentId ? {} : { root: true }) });
    const execution = inheritedNodeExecution(opts.execution ?? parent?.data, useUiStore.getState().selectedModel);
    const newNode = withInitialQuestionHeight({
      id,
      type: 'thought',
      width: newQuestionWidth(parent),
      position: { x: 0, y: 0 },
      dragHandle: '.drag-handle',
      data: {
        question,
        createdAt: new Date().toISOString(),
        askedAt: new Date().toISOString(),
        ...execution,
        ...(opts.execution?.agentOptions && { agentOptions: opts.execution.agentOptions }),
        response: '',
        responses: [],
        responseIndex: -1,
        isCollapsed: false,
        isEditing: false,
        isEditingResponse: false,
        isLoading: true,
        tokenCount: 0,
        highlights: [], highlightMode: 'tag', attachments: initialAttachments || [],
        excludedAttachmentIds: excludeAllInheritedAttachments && parentId
          ? get().getInheritedAttachments(parentId).map(({ attachment }) => attachment.id).concat(
              (get().nodes.find((n) => n.id === parentId)?.data.attachments || []).map((a) => a.id)
            )
          : [],
        includedAttachmentIds: [],
        // Search permissions are per-ask: snapshot the toggles shown next to
        // the input, so reruns of this node keep behaving the same way
        ...askPermissions(),
      },
    });

    const newEdge = parentId ? {
      id: `edge-${parentId}-${id}`,
      source: parentId,
      target: id,
      sourceHandle: 'continue',
      targetHandle: 'top',
      type: 'smoothstep',
      style: { stroke: COLORS.accent, strokeWidth: 2 },
      animated: false,
      markerEnd: { type: 'arrowclosed' as const, color: COLORS.accent, width: 18, height: 18 },
      data: {},
    } : null;

    const { edges: newEdges, graphReferenceIds } = resolveMentions(id, question, [...get().nodes, newNode], newEdge ? [...get().edges, newEdge] : get().edges, mentions);
    if (graphReferenceIds) newNode.data.graphReferenceIds = graphReferenceIds;
    // Auto-collapse parent node when creating a child
    const updatedNodes = parentId
      ? get().nodes.map((n) => n.id === parentId ? { ...n, data: { ...n.data,
          isCollapsed: (n.data.detailLevel ?? useUiStore.getState().canvasDetail) !== 'full',
        } } : n)
      : get().nodes;
    const newNodes = placeNewNodes([...updatedNodes, newNode], newEdges, [id]);
    set(opts.preserveSelection ? { nodes: newNodes, edges: newEdges }
      : graphAfterInsertion(get(), id, newNodes, newEdges, { activate: true }));
    opts.onCreated?.(id);

    // The new turn already contains its saved files and question. Compile it
    // through the same path as existing turns, including per-file provenance.
    const ctx = buildContext(id, get().nodes, get().edges,
      newNode.data.excludedAttachmentIds, newNode.data.includedAttachmentIds, shownStaleIds(get()), useUiStore.getState().explicitContextOnly);
    // The public store action also accepts an empty question. Keep its final
    // user turn even though the graph compiler skips empty node fields.
    if (!question) ctx.messages.push({ role: 'user', content: question });
    await runNodeGeneration(set, get, id, { question, messages: ctx.messages, images: ctx.images, sources: ctx.sources, highlightPrompt: ctx.highlightPrompt });
  },

  editQuestion: async (nodeId, question, execution, queued, card) => {
    if (condenseGuard()) return;
    const original = get().nodes.find(n => n.id === nodeId);
    if (!original || original.data.isLoading || original.data.mindMap || original.data.stepKind === 'folder') return;
    get().pushHistory();
    get().logEvent('edit-question', nodeId, { chars: question.length });
    // Staleness seed: descendants keep answers written against the OLD
    // content — surface the blast radius now, replay stays manual.
    const prevQuestion = original.data.question;
    if (prevQuestion && prevQuestion !== question) {
      const staleCount = getDescendantIds(nodeId, get().edges)
        .filter((id) => get().nodes.find((n) => n.id === id)?.data.response).length;
      if (staleCount > 0) toast('info', fmt(t('toast.editMakesStale'), { n: staleCount }), 7000);
    }
    // A node asked for the first time (an empty card dropped on the canvas)
    // is an ask like any other: the switches shown under its question box
    // are snapshotted now, the recall menu's one-ask choice spent here. A
    // re-worded question keeps the snapshot its node was asked with.
    const sideDraft = original.hidden && original.data.sideChatMember;
    const firstAsk = !prevQuestion
      ? askPermissions(sideDraft ? original.data : undefined)
      : {};
    const sameQuestion = !!prevQuestion && question === prevQuestion;
    const refs = resolveMentions(nodeId, question, get().nodes, get().edges,
      sameQuestion ? original.data.graphReferenceIds : undefined, sameQuestion);
    set((state) => ({
      edges: refs.edges,
      nodes: state.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: {
          ...(execution ? withQuestionExecution(n.data, execution, useUiStore.getState().selectedModel, getCachedModels()?.models) : n.data),
          // Turn versions: the wording is changing — pin the OLD wording to
          // every existing version first (absent array = they all shared it),
          // so the (question, answer) pairs stay truthful after the edit.
          ...(prevQuestion && prevQuestion !== question && n.data.responses.length > 0
            ? { questions: n.data.responses.map((_, i) => n.data.questions?.[i] ?? prevQuestion) }
            : {}),
          ...firstAsk,
          graphReferenceIds: refs.graphReferenceIds,
          question, initialDraftText: undefined, sideQueued: undefined, askedAt: new Date().toISOString(), isEditing: false, isLoading: true,
          highlights: pruneHighlights(resolvedHighlights(n.data), undefined, question),
        } } : n
      ),
    }));
    const editNode = get().nodes.find((n) => n.id === nodeId);
    if (!editNode) return;
    if (execution?.model) rememberDraftExecutionModel(execution.model);
    const editCtx = buildQuestionContext(editNode, get().nodes, get().edges, shownStaleIds(get()), useUiStore.getState().explicitContextOnly);
    const contextMessages = editCtx.messages;
    contextMessages.push({ role: 'user', content: question || (editNode.data.attachments?.length ? t('promptQueue.filesOnly') : question) });

    // Append, never replace: the old (question, answer) pairs stay switchable
    // — an edited question must not orphan or erase the versions written
    // against the old wording.
    await runNodeGeneration(set, get, nodeId, { question, messages: contextMessages, images: editCtx.images, versionMode: 'append',
      sources: editCtx.sources, highlightPrompt: editCtx.highlightPrompt, queued, card });
  },

  regenerate: async (nodeId: string) => {
    const node = get().nodes.find((n) => n.id === nodeId);
    if (!node || node.data.mindMap || node.data.stepKind === 'folder') return;
    get().pushHistory();

    // Keep the usual parent and every explicit selection, including a
    // second tick on the same source or a single-turn reference.
    const { nodes, edges } = get();
    const parent = edges.find(edge => edge.target === nodeId && isStructuralEdge(edge));
    const selections = edges.filter(edge => {
      if (edge.target !== nodeId || !isHighlightRulerHandle(edge.sourceHandle)) return false;
      const source = nodes.find(candidate => candidate.id === edge.source);
      return source && linkedHighlight(source.data, edge);
    });

    // Create a new sibling node with the same question
    const id = generateId();
    get().logEvent('regenerate', nodeId);
    const newNode = withInitialQuestionHeight({
      id,
      type: 'thought',
      width: newQuestionWidth(),
      position: { x: 0, y: 0 },
      dragHandle: '.drag-handle',
      data: {
        question: node.data.question,
        response: '',
        responses: [],
        responseIndex: -1,
        isCollapsed: false,
        isEditing: false,
        isEditingResponse: false,
        isLoading: true,
        tokenCount: 0,
        highlights: [], highlightMode: 'tag', attachments: [],
        excludedAttachmentIds: selections.length ? [...(node.data.excludedAttachmentIds ?? [])] : [],
        includedAttachmentIds: selections.length ? [...(node.data.includedAttachmentIds ?? [])] : [],
        model: node.data.model, // sibling keeps the original's model override
        executionKind: node.data.executionKind,
        agentOptions: node.data.agentOptions,
      },
    });

    const parentEdges = [...edges];
    if (parent && !selections.includes(parent)) {
      parentEdges.push({ id: `edge-${parent.source}-${id}`, source: parent.source, target: id, type: 'smoothstep' });
    }
    for (const edge of selections) {
      parentEdges.push({ ...edge, id: `edge-${generateId()}`, target: id, selected: false });
    }
    const { edges: newEdges, graphReferenceIds } = resolveMentions(id, node.data.question, [...nodes, newNode], parentEdges, node.data.graphReferenceIds, true);
    if (graphReferenceIds) newNode.data.graphReferenceIds = graphReferenceIds;

    const newNodes = placeNewNodes([...get().nodes, newNode], newEdges, [id]);
    set(graphAfterInsertion(get(), id, newNodes, newEdges, { activate: true }));

    const regenSelf = get().nodes.find((n) => n.id === id);
    const regenCtx = buildIncomingContext(id, get().nodes, get().edges, regenSelf?.data.excludedAttachmentIds, regenSelf?.data.includedAttachmentIds, shownStaleIds(get()), useUiStore.getState().explicitContextOnly);
    const contextMessages = regenCtx.messages;
    contextMessages.push({ role: 'user', content: node.data.question });

    await runNodeGeneration(set, get, id, { question: node.data.question, messages: contextMessages, images: regenCtx.images,
      sources: regenCtx.sources, highlightPrompt: regenCtx.highlightPrompt });
  },

  batchMergeSummarize: async (nodeIds: string[], deleteAfter?: boolean, intent?: string) => {
    // Capture the exact originals before the first await. Never infer deletion
    // targets from the graph or the canvas selection after generation.
    const originals = new Map(get().nodes.map(node => [node.id, node]));
    const selected = [...new Set(nodeIds)]
      .map(id => originals.get(id))
      .filter((node): node is ThoughtNode => !!node && node.data.stepKind !== 'frame');
    if (!selected.length || selected.some(n => n.data.mindMap || !canReferenceCanvasNode(n))
      || (deleteAfter && selected.length < 2) || condenseGuard()) return;
    const ids = selected.map(node => node.id);
    const originalsUnchanged = () => {
      const current = new Map(get().nodes.map(node => [node.id, node.data]));
      return selected.every(({ id, data }) => {
        const live = current.get(id);
        return live && !live.isLoading && !live.isEditing && !live.isEditingResponse
          && data.promptGuidance === live.promptGuidance && sameContent(live, data)
          // History ignores automatic vault hydration. A destructive merge
          // must also preserve a same-ID file replaced while waiting.
          && (data.attachments ?? []).every((attachment, index) =>
            attachment.content === live.attachments?.[index]?.content);
      });
    };
    // Load only for an explicit merge-and-delete action, after store startup;
    // the deletion guard itself observes the store and execution service.
    const deletionBlocked = deleteAfter ? (await import('../../lib/runnable-deletion')).runnableDeletionBlocked : undefined;
    if (deleteAfter && !originalsUnchanged()) return void toast('info', t('toolbar.mergeChanged'));
    if (deletionBlocked?.(ids, canvasIdFor(get), get())) return;
    // One-Rule honest converge: the synthesis node hangs from the selection's
    // SINKS with real edges — ancestors flow in along the chains (transitive
    // reduction), nothing embedded as invisible text.
    const { nodes, edges } = get();
    const sinkIds = selectionSinks(ids, edges);

    // Create summary node — the user's intent (if any) becomes the visible
    // question, so the card says what this synthesis is FOR
    const id = generateId();
    get().logEvent('merge', id, { n: selected.length, intent: !!intent?.trim() });
    const summaryQuestion = intent?.trim() || `Merge summary of ${selected.length} nodes`;
    const newNode = withInitialQuestionHeight({
      id,
      type: 'thought',
      width: newQuestionWidth(),
      position: { x: selected[0].position.x, y: selected[0].position.y },
      dragHandle: '.drag-handle',
      data: {
        question: summaryQuestion,
        response: '',
        responses: [''],
        responseIndex: 0,
        isCollapsed: false,
        isEditing: false,
        isEditingResponse: false,
        isLoading: true,
        tokenCount: 0,
        highlights: [],
        highlightMode: 'tag',
        attachments: [],
        excludedAttachmentIds: [], includedAttachmentIds: [],
        ...askPermissions(),
      },
    });

    const mergeEdge = (nid: string): ThoughtEdge => ({
      id: `edge-${nid}-${id}`,
      source: nid,
      target: id,
      sourceHandle: 'continue',
      targetHandle: 'top',
      type: 'smoothstep',
      style: { stroke: COLORS.accent, strokeWidth: 2 },
      markerEnd: { type: 'arrowclosed' as const, color: COLORS.accent, width: 18, height: 18 },
      data: {},
    });

    get().pushHistory();
    const newEdges = [...edges, ...sinkIds.map(mergeEdge)];
    const newNodes = placeNewNodes([...nodes, newNode], newEdges, [id]);
    set(graphAfterInsertion(get(), id, newNodes, newEdges, { activate: true }));

    // Context arrives via the fan-in edges; the prompt is instruction only
    const ctx = buildContext(
      id,
      get().nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, question: '', response: '' } } : n)),
      get().edges,
      undefined, undefined, shownStaleIds(get()), useUiStore.getState().explicitContextOnly,
    );
    const messages: ContextMessage[] = [
      { role: 'system', content: `You merge conversation nodes. CRITICAL: Your output language MUST match the primary language of the user content. If the content is in Chinese, respond in Chinese. If English, respond in English. Never use German or any other language unless the content is in that language. Do not translate — use the same language as the source.` },
      ...ctx.messages,
      { role: 'user', content: `将以上讨论综合为一份完整文档。(Synthesize the discussion above into one comprehensive document.)

规则 / Rules:
1. 输出语言必须与上面内容的主要语言一致。(Output language must match the primary language of the content above.)
2. 这是综合(synthesis)，不是流水摘要：提炼出经过这些讨论后「我们现在知道什么」。(This is a SYNTHESIS, not a running summary: distill what we NOW KNOW after these discussions.)
3. 按此结构组织 / Structure:
   - **结论 (Conclusions)** — 立得住的要点，合并重复表述 (consolidated takeaways, dedup repeated points)
   - **依据 (Key evidence)** — 支撑结论的关键论据/数据/引用 (the arguments, data or citations that carry the conclusions)
   - **分歧与未决 (Open questions)** — 节点间的矛盾之处与尚未回答的问题 (contradictions between nodes and what remains unanswered)
4. 保留所有独特洞见与引用标注，丢弃寒暄和重复。(Keep every unique insight and citation marker; drop filler and repetition.)
5. 只输出综合后的内容，不要元评论。(Output ONLY the synthesis.)${intent?.trim() ? `

用户对这次综合的额外要求（优先满足，可覆盖上面的结构）/ The user's specific request for this synthesis (takes priority, may override the structure above):
${intent.trim()}` : ''}` },
    ];

    await runNodeGeneration(set, get, id, {
      question: summaryQuestion,
      messages,
      images: ctx.images,
      // the fan-in parents ARE the members, plus whatever the compiler drew
      sources: [...selected.map((n) => ({ layer: 'chain' as const, nodeId: n.id, part: 'response' as const })), ...ctx.sources],
      onSuccess: deleteAfter ? () => {
        if (!get().nodes.some(node => node.id === id) || condenseGuard() || deletionBlocked?.(ids, canvasIdFor(get), get())) return;
        if (!originalsUnchanged()) return void toast('info', t('toolbar.mergeChanged'));
        const remove = new Set(ids);
        const state = get();
        const { nodes: survivors, edges: kept } = removeGraphItems(state, remove, new Set());
        // Preserve the summary's ancestry without duplicating a connection
        // or closing a cycle through an edge added while the answer streamed.
        const blocked = new Set([id, ...getDescendantIds(id, kept),
          ...kept.filter(edge => edge.target === id).map(edge => edge.source)]);
        const parents = new Set(state.edges.filter(edge => remove.has(edge.target) && !remove.has(edge.source)
          && !blocked.has(edge.source) && isStructuralEdge(edge)).map(edge => edge.source));
        set({
          nodes: survivors,
          edges: [...kept, ...[...parents].map(mergeEdge)],
          selectedNodeId: state.selectedNodeId && remove.has(state.selectedNodeId) ? null : state.selectedNodeId,
          selectedNodeIds: state.selectedNodeIds.filter(nodeId => !remove.has(nodeId)),
        });
      } : undefined,
    });
  },

  weaveHighlights: async (nodeIds: string[], intent?: string, highlightIds?: string[]) => {
    // The other converge action. Merge compresses RAW content; weave works
    // on the user's OWN marks — highlights are already human-curated, so
    // the model's job is editorial (thread the judged pieces together), the
    // context stays small even canvas-wide, and every sentence can cite [n]
    // back to a specific mark. Human decides first, machine writes second.
    const { nodes, edges } = get();
    const selected = nodeIds
      .map((id) => nodes.find((n) => n.id === id))
      .filter((node): node is ThoughtNode => !!node && canReferenceCanvasNode(node) && !node.data.mindMap);
    // Stable numbering: canvas order (nodes array), then mark order per node
    const wanted = highlightIds ? new Set(highlightIds) : null;
    const entries: { n: number; text: string; from: string }[] = [];
    for (const node of nodes) {
      if (!selected.some((s) => s.id === node.id)) continue;
      const title = node.data.question.replace(/\s+/g, ' ').trim().slice(0, 60);
      for (const h of visibleHighlights(node.data)) {
        if (wanted && !wanted.has(h.id)) continue;
        entries.push({ n: entries.length + 1, text: h.text, from: title });
      }
    }
    if (entries.length === 0) return;
    const sinkIds = selectionSinks(selected.map((n) => n.id), edges);

    const id = generateId();
    get().logEvent('weave', id, { marks: entries.length, n: selected.length, intent: !!intent?.trim() });
    const weaveQuestion = intent?.trim() || fmt(t('weave.defaultQuestion'), { n: entries.length });
    const newNode = withInitialQuestionHeight({
      id,
      type: 'thought',
      width: newQuestionWidth(),
      position: { x: selected[0].position.x, y: selected[0].position.y },
      dragHandle: '.drag-handle',
      data: {
        question: weaveQuestion,
        response: '', responses: [''], responseIndex: 0,
        isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: true,
        tokenCount: 0, highlights: [], highlightMode: 'tag',
        attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
        webSearch: false, scholarSearch: false, // editorial task: no search
      },
    });
    const fanIn: ThoughtEdge[] = sinkIds.map((nid) => ({
      id: `edge-${nid}-${id}`,
      source: nid,
      target: id,
      sourceHandle: 'continue',
      targetHandle: 'top',
      type: 'smoothstep',
      style: { stroke: COLORS.accent, strokeWidth: 2 },
      markerEnd: { type: 'arrowclosed' as const, color: COLORS.accent, width: 18, height: 18 },
      data: {},
    }));

    get().pushHistory();
    const newEdges = [...edges, ...fanIn];
    const newNodes = placeNewNodes([...nodes, newNode], newEdges, [id]);
    set(graphAfterInsertion(get(), id, newNodes, newEdges, { activate: true }));

    // First generation feeds ONLY the marks (the whole point: human-curated
    // input). The fan-in edges carry provenance and the full upstream for
    // any follow-up question asked on this node later.
    const list = entries.map((e) => `${fmt(t('weave.entry'), { n: String(e.n), from: e.from })}\n${e.text}`).join('\n\n');
    const messages: ContextMessage[] = [
      { role: 'system', content: 'You weave a user\'s own highlighted passages into one coherent text. CRITICAL: Your output language MUST match the primary language of the highlights. Do not translate.' },
      { role: 'user', content: `以下是我在一次探索中亲手标记的 ${entries.length} 条高光，按画布顺序编号，每条注明出处节点。(Below are the ${entries.length} passages I highlighted myself during an exploration, numbered in canvas order, each with its source node.)

${list}` },
      { role: 'user', content: `把这些高光串联成一段连贯的文字。(Weave these highlights into one coherent passage.)

规则 / Rules:
1. 输出语言与高光的主要语言一致。(Match the highlights' primary language.)
2. 这些是我自己判断过的重点：忠实串联与衔接，不要引入高光之外的新论断。(These are MY judged marks: thread and connect them faithfully; introduce no claims beyond the highlights.)
3. 每个来自高光的表述标注 [n] 引用其编号，方便我回溯。(Cite [n] for every statement drawn from a highlight.)
4. 高光之间的矛盾要点明，不要抹平。(Name contradictions between highlights; do not smooth them over.)
5. 只输出串联后的文字。(Output only the woven passage.)${intent?.trim() ? `

用户对这次串联的额外要求（优先满足）/ The user's specific request (takes priority):
${intent.trim()}` : ''}` },
    ];

    await runNodeGeneration(set, get, id, { question: weaveQuestion, messages, sources: selected.map(({ id }) => ({ layer: 'chain' as const, nodeId: id, part: 'response' as const })) });
  },

  stopGeneration: (nodeId: string) => {
    const projectId = canvasIdFor(get);
    pauseOwnerQueues(nodeId, projectId);
    if (!requestAgentStop(nodeId, projectId)) abortNodeRun(get, nodeId);
  },
});
