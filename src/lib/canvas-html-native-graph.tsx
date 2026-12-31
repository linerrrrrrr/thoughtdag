import { topicAppearance } from './mind-map-geometry';
import { researchLabel } from './research/label';
import { topicReadingFlow } from './mind-map-reflow';
import { renderToStaticMarkup } from 'react-dom/server';
import { BookOpen } from 'lucide-react';
import { Position, ReactFlow, ReactFlowProvider, type EdgeProps, type NodeProps } from '@xyflow/react';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { isRunnableKind } from '../types';
import RunnableNode from '../components/RunnableNode';
import FolderNode from '../components/FolderNode';
import ThoughtNodeView from '../components/ThoughtNode';
import ContentNode from '../components/ContentNode';
import FrameNode from '../components/FrameNode';
import ThoughtEdgeView from '../components/ThoughtEdgeView';
import NodeConnectionHandles from '../components/NodeConnectionHandles';
import { TopicBody } from '../components/TopicBody';
import { exportTopicPages } from './canvas-html-pdf';
import { currentNativeGraph, currentNativeZoom } from './canvas-html-native-source';
import { semanticZoomSnapshot, type SemanticZoomSnapshot } from './semantic-zoom-state';
import { StaticSemanticZoom } from './use-map-mode';
import { useUiStore } from './ui-store';
import { clonePassiveElement } from './canvas-html-surface';
import { canvasHtmlAssets } from './canvas-html-assets';
import { isContentKind } from './content';
import { effectiveNodeGeometry } from './node-geometry';
import { nodeLayerIndices } from './node-layer';
import { handleSide, resolveEdgeAnchors } from './edge-anchors';
import { createEdgeRoutingContext, resolveEdgeRoute } from './edge-path';
import { edgeArrowSlots } from './edge-adornments';
import { useEdgeRoutingPreferences } from './edge-routing-preferences';
import { useConnectionLayoutPreferences, type ConnectionLayout } from './connection-layout-preferences';
import { CanvasEdgeRouting, CanvasConnectionLayout, StaticEdgeLabels } from './edge-routing-context';
import { isOverviewRulerHandle, rulerDisplay, rulerGeometry } from './overview-ruler';
import { chapterNumbers } from './ruler-glyph';
import { getNodeNameSource } from './node-display-name';
import { activeSummary } from '../utils';
import { t } from '../i18n';

type Assets = ReturnType<typeof canvasHtmlAssets>;
const nodeLayer = '.react-flow__nodes', edgeLayer = '.react-flow__edges', labelLayer = '.react-flow__edgelabel-renderer';

/** Preserve what the user actually saw. The template is only used for material
 * that has no mounted page renderer, such as a compact document card. */
export function fillNativeGraphReading(root: HTMLElement, readings: ReadonlyMap<string, string>) {
  for (const mark of root.querySelectorAll<HTMLElement>('[data-file-preview-original]')) mark.replaceWith(mark.dataset.filePreviewOriginal ?? '');
  // An open Office reader and its canvas card can share a dirty editing
  // session. Replace only that page viewport with the saved document's pages.
  const documents = [...root.querySelectorAll<HTMLElement>('[data-office-document]')];
  const missingPages = [...root.querySelectorAll<HTMLImageElement>('img[data-export-missing-pdf-page]')];
  if (documents.length || missingPages.length) {
    const pending = new Set([...documents.map(editor => editor.dataset.officeDocument),
      ...missingPages.map(img => img.closest<HTMLElement>('[data-pdf-document]')?.dataset.pdfDocument)]);
    const saved = new Map<string | undefined, Element>();
    for (const html of readings.values()) {
      const template = document.createElement('template');
      template.innerHTML = html;
      for (const file of template.content.querySelectorAll<HTMLElement>('[data-reading-file]')) {
        if (pending.delete(file.dataset.readingFile)) saved.set(file.dataset.readingFile, file);
      }
      if (!pending.size) break;
    }
    for (const editor of documents) {
      // The editing iframe is detached from the card and the reading
      // viewport can show a newer draft. Never publish either in an export.
      const file = saved.get(editor.dataset.officeDocument);
      editor.replaceChildren(...(file ? [file.cloneNode(true)] : []));
      editor.style.overflow = 'auto';
      editor.dataset.officeDirty = 'false';
    }
    for (const img of missingPages) {
      const id = img.closest<HTMLElement>('[data-pdf-document]')?.dataset.pdfDocument;
      const page = img.closest<HTMLElement>('[data-pdf-page]');
      const number = Number(page?.dataset.page);
      const original = saved.get(id)?.querySelector<HTMLImageElement>(`.pdf-sheet[data-page="${number}"] img`);
      const src = original?.getAttribute('src');
      if (src) img.setAttribute('src', src);
      if (page && original?.width && original.height && !page.hasAttribute('data-pdf-sized')) {
        // A page outside the live reading viewport still has its estimated height.
        page.style.height = `${Math.round(parseFloat(page.style.width) * original.height / original.width)}px`;
        img.style.height = '100%';
      }
    }
  }
  for (const draft of root.querySelectorAll('.pdf-document-mark-draft')) {
    const id = draft.getAttribute('data-pdf-annotation');
    if (id) draft.closest('[data-pdf-document]')?.querySelector('[data-pdf-comment-editor="' + CSS.escape(id) + '"]')?.remove();
    draft.parentElement?.remove();
  }
  for (const node of root.querySelectorAll<HTMLElement>('[data-export-node]')) {
    const cards = [...node.querySelectorAll<HTMLElement>('[data-document-card]')].filter(card =>
      !card.querySelector('[data-pdf-page] img, [data-pdf-page] canvas, .document-rich-body, [data-reading-file]'));
    const imageSlots = [...node.querySelectorAll<HTMLImageElement>('[data-file-header] + [data-content-body] img')].filter(img =>
      !img.getAttribute('src') || img.getAttribute('src')?.endsWith('base64,'));
    if (!cards.length && !imageSlots.length) continue;
    const html = readings.get(node.dataset.exportNode!);
    if (!html) continue;
    const template = document.createElement('template');
    template.innerHTML = html;
    const files = new Map([...template.content.querySelectorAll<HTMLElement>('[data-reading-file]')].map(el => [el.dataset.readingFile, el]));
    for (const card of cards) {
      const file = files.get(card.dataset.documentCard);
      if (!file) continue;
      const header = card.querySelector(':scope > [data-file-header]');
      const port = card.querySelector<HTMLElement>('[data-document-body], .pdf-page-viewport, [data-export-document-body]');
      if (port) {
        port.replaceChildren(file);
        port.style.overflow = 'auto';
      }
      else {
        const scroll = document.createElement('div');
        scroll.className = 'min-h-0 flex-auto overflow-auto overscroll-contain nowheel nopan';
        scroll.dataset.exportDocumentBody = '';
        scroll.append(file);
        card.replaceChildren(...(header ? [header, scroll] : [scroll]));
      }
    }
    for (const img of imageSlots) {
      const id = img.closest('[data-content-body]')?.previousElementSibling?.getAttribute('data-file-header');
      const src = id && files.get(id)?.querySelector('img')?.getAttribute('src');
      if (src) img.src = src;
    }
  }
}

function markNativeNode(element: HTMLElement, node: ThoughtNode, mounted: boolean) {
  element.dataset.exportNode = node.id;
  if (node.data.stepKind === 'frame') element.dataset.exportFrame = '';
  const marks = rulerDisplay(node.data).visible;
  const numbers = chapterNumbers(marks);
  const indices = new Map(marks.map((mark, index) => [mark.id, index]));
  // A card without a live renderer can still have a measured port.
  // Place the static tick at that same height, including when the text wraps.
  const trackHeight = (node.measured?.height ?? 0) - 2 * rulerGeometry.inset;
  const frozenTops = new Map<string, number>();
  if (!mounted && trackHeight > 0 && marks.length) {
    for (const handle of node.handles ?? []) {
      if (handle.type !== 'source' || !handle.id || !indices.has(handle.id)) continue;
      frozenTops.set(handle.id, (handle.y + (handle.height ?? 0) / 2 - rulerGeometry.inset) / trackHeight * 100);
    }
  }
  for (const tick of element.querySelectorAll<HTMLElement>('[data-overview-ruler-mark]')) {
    const id = tick.dataset.overviewRulerMark!;
    const index = indices.get(id);
    if (index === undefined) tick.remove();
    else {
      tick.dataset.rulerIndex = String(index);
      const number = tick.dataset.rulerNumber ?? numbers.get(id);
      if (number) tick.dataset.exportChapter = number;
      const top = frozenTops.get(id);
      if (top !== undefined) tick.style.top = `${top}%`;
    }
  }
  for (const button of element.querySelectorAll('button[aria-label]')) {
    if (button.getAttribute('aria-label') === t('reader.open')) button.setAttribute('data-open-export-reader', node.id);
  }
  // While a project is exported, a field can still show a session draft.
  // Keep the same control and fill it with the committed model value.
  const { data } = node;
  const textFields: [string, string | undefined][] = [
    ['[data-frame-title-editor]', data.question],
    ['[data-markdown-editor] textarea,.node-question-composer textarea', data.question],
    ['[data-canvas-response-editor]', data.response],
    ['[data-node-title-input]', getNodeNameSource(data, '')],
    ['[data-node-summary-input]', data.displaySummary ?? activeSummary(data) ?? ''],
  ];
  for (const [selector, value] of textFields) {
    for (const field of element.querySelectorAll(selector)) {
      if (field.tagName === 'INPUT') field.setAttribute('value', value ?? '');
      else field.textContent = value ?? '';
    }
  }
  const frameLabel = element.querySelector('[data-frame-label-measure]');
  if (frameLabel && element.querySelector('[data-frame-title-editor]')) frameLabel.textContent = data.question;
  for (const editor of element.querySelectorAll('[data-extraction-editor]')) {
    const attId = editor.parentElement?.querySelector('[data-file-header]')?.getAttribute('data-file-header');
    const textarea = editor.querySelector('textarea');
    if (textarea) textarea.textContent = data.attachments?.find(att => att.id === attId)?.extractedText ?? '';
  }
  for (const editor of element.querySelectorAll<HTMLElement>('[data-pdf-comment-editor]')) {
    const id = editor.closest<HTMLElement>('[data-pdf-document]')?.dataset.pdfDocument;
    const annotation = data.attachments?.find(att => att.id === id)?.pdfAnnotations?.find(mark => mark.id === editor.dataset.pdfCommentEditor);
    const textarea = editor.querySelector('textarea');
    if (textarea && annotation) textarea.textContent = annotation.comment ?? '';
  }
}

function nativeProjection(snapshot: ThoughtNode[], inputEdges: ThoughtEdge[], layout: ConnectionLayout | undefined, flow: ReturnType<typeof currentNativeGraph>) {
  const nodes = snapshot.map(node => {
    const internal = flow?.nodeLookup.get(node.id);
    const size = internal?.measured?.width && internal.measured.height ? internal.measured : effectiveNodeGeometry(node);
    const bounds = internal?.internals.handleBounds;
    const handles: NonNullable<ThoughtNode['handles']> = [...(bounds?.source ?? []), ...(bounds?.target ?? [])];
    return { ...node, initialWidth: size.width, initialHeight: size.height, measured: size, handles };
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const settings = useEdgeRoutingPreferences.getState().settings;
  const edges = inputEdges.flatMap<ThoughtEdge>(edge => {
    const source = byId.get(edge.source), target = byId.get(edge.target);
    if (!source || !target || source.hidden || target.hidden || edge.hidden) return [];
    const anchors = resolveEdgeAnchors(edge, byId, undefined, undefined, layout, settings);
    if (!anchors) return [];
    const { sourceAnchor, targetAnchor, sourceSide, targetSide } = anchors;
    // Mounted edges already have the canvas resolver's stable display ports.
    // Unmounted snapshots must resolve ordinary legacy IDs through the same
    // candidate planner rather than pinning them to yesterday's geometry.
    const mounted = flow?.edgeLookup.get(edge.id);
    const display = mounted?.hidden ? undefined : mounted;
    const sourceHandle = display?.sourceHandle && !isOverviewRulerHandle(display.sourceHandle) ? display.sourceHandle : anchors.sourceHandle;
    const targetHandle = display?.targetHandle || anchors.targetHandle;
    for (const [node, type, id, point, side] of [[source, 'source', sourceHandle, sourceAnchor, sourceSide],
      [target, 'target', targetHandle, targetAnchor, targetSide]] as const) {
      if (!node.handles.some(handle => handle.type === type && handle.id === id)) {
        node.handles.push({ id, type, position: side as Position, width: 0, height: 0,
          x: point.x - node.position.x, y: point.y - node.position.y });
      }
    }
    return [{ ...flow?.defaultEdgeOptions, ...edge, type: edge.type || 'smoothstep', sourceHandle, targetHandle }];
  });
  return { nodes, edges };
}

// Each resolved tier has one view, regardless of how the user reached it.
const readingViews = {
  glyph: { tier: 'glyph', level: 0 },
  map: { tier: 'map', level: 2 },
  work: { tier: 'work', level: 3 },
} as const;

// Expanding every folded report in place would stack long bodies over
// adjacent branches. The offline reader can show the saved Markdown while
// keeping the native topic geometry. Rich document pages stay on canvas.
export function foldedTopicText(topic: ThoughtNode['data']['mindMap']) {
  return topic?.bodyFolded && !topic.bodyDocument && !topic.figures?.length ? topic.body : undefined;
}

/** Render missing nodes and the other automatic views in one static pass.
 * The live camera, node locks and editing sessions stay in the application. */
function missingNativeElements(nodes: ThoughtNode[], edges: ThoughtEdge[], zoom: number,
  visibleNodes: Set<string>, visibleEdges: Set<string>, layout: ConnectionLayout | undefined,
  snapshot: SemanticZoomSnapshot, automatic: boolean) {
  const branches = new Set(edges.filter(edge => edge.data?.mindMap).map(edge => edge.target));
  function NativeNode(props: NodeProps<ThoughtNode>) {
    const mounted = visibleNodes.has(props.id);
    const step = props.data.stepKind;
    if (step === 'frame') return mounted ? null : <FrameNode {...props} />;
    if (props.data.mindMap) {
      if (mounted) return null;
      const reading = foldedTopicText(props.data.mindMap);
      // A topic has one visual form at all zoom levels. Do not render it as
      // a material card, or mount the editable topic's hooks in the export.
      return <div className="mind-map-topic" data-mindmap-topic data-export-static-topic data-type-surface="canvas-geometry" data-cursor="neutral"
        data-body-open={!!props.data.mindMap.body && !reading || undefined}
        data-root-topic={!branches.has(props.id) || undefined}
        {...topicAppearance(props.data.mindMap)}>
        <CanvasConnectionLayout.Provider value={undefined}><NodeConnectionHandles id={props.id} centered /></CanvasConnectionLayout.Provider>
        <div className="mind-map-topic-label" data-type-surface="topic-title">
          <span>{props.data.question}{(props.data.mindMap.research || props.data.mindMap.researchMark) && <span
            data-research-topic={props.data.mindMap.research?.verdict} data-topic-priority={props.data.mindMap.researchMark}
            className={`block text-meta font-normal ${props.data.mindMap.researchMark ? 'text-accent' : 'text-ink-muted'}`}>
            {researchLabel(props.data.mindMap.research, props.data.mindMap.researchMark)}
          </span>}</span>
          {reading && <button type="button" data-topic-toggle-body data-open-export-reader={props.id}
            className="topic-toggle-body nodrag nopan" aria-label={t('reader.open')}><BookOpen size={15} aria-hidden /></button>}
        </div>
        {!reading && <TopicBody body={props.data.mindMap.body} figures={props.data.mindMap.figures} width={props.width}
          canvasHeight={props.data.mindMap.canvasHeight} bodyDocument={props.data.mindMap.bodyDocument} />}
      </div>;
    }
    const adaptive = automatic && !props.data.detailLevel;
    if (mounted && !adaptive) return null;
    const card = step === 'folder' ? <FolderNode {...props} readOnly />
      : isRunnableKind(step) ? <RunnableNode {...props} readOnly />
      : isContentKind(step) ? <ContentNode {...props} />
      : <ThoughtNodeView {...props} />;
    if (!adaptive) return card;
    return <>
      {!mounted && card}
      {Object.entries(readingViews).map(([view, state]) => {
        if (view === snapshot.tier) return null;
        return <div key={view} data-export-view={view} data-initial-view={snapshot.tier}>
          <StaticSemanticZoom.Provider value={state}>{card}</StaticSemanticZoom.Provider>
        </div>;
      })}
    </>;
  }
  function NativeEdge(props: EdgeProps<ThoughtEdge>) {
    return visibleEdges.has(props.id) ? null : <ThoughtEdgeView {...props} />;
  }
  const routing = createEdgeRoutingContext(nodes, edges, useEdgeRoutingPreferences.getState().settings);
  const html = renderToStaticMarkup(<ReactFlowProvider initialNodes={nodes} initialEdges={edges}
    initialWidth={1000} initialHeight={1000} initialMinZoom={zoom} initialMaxZoom={zoom} fitView>
    <CanvasEdgeRouting.Provider value={routing}><CanvasConnectionLayout.Provider value={layout}><StaticEdgeLabels.Provider value>
      <StaticSemanticZoom.Provider value={snapshot}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={{ thought: NativeNode }} edgeTypes={{ smoothstep: NativeEdge }}
          elevateNodesOnSelect={false} proOptions={{ hideAttribution: true }} />
      </StaticSemanticZoom.Provider>
    </StaticEdgeLabels.Provider></CanvasConnectionLayout.Provider></CanvasEdgeRouting.Provider>
  </ReactFlowProvider>);
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

/** Freeze mounted objects immediately and render any missing objects using
 * the same node components, edge component, markers and React Flow wrappers. */
export async function captureNativeGraph(rawNodes: ThoughtNode[], rawEdges: ThoughtEdge[],
  assets: Assets = canvasHtmlAssets(document.documentElement.dataset.theme === 'dark')) {
  const flow = currentNativeGraph();
  const snapshot = currentNativeZoom() ?? semanticZoomSnapshot(1);
  const projected = flow && rawNodes.length === flow.nodes.length && rawNodes.every(node => flow.nodeLookup.has(node.id)) ? flow : undefined;
  const view = !flow || projected ? document.querySelector<HTMLElement>('#root .react-flow__viewport') : null;
  const prefs = useConnectionLayoutPreferences.getState().settings;
  const layout = prefs.enabled ? prefs.layout : undefined;
  // A static file has no fold controls. Export the complete map even when
  // the mounted renderer has temporarily hidden some descendants.
  const expandTopics = rawNodes.some(node => node.data.mindMap?.folded);
  const { nodes, edges } = nativeProjection(
    expandTopics ? rawNodes : projected?.nodes ?? rawNodes,
    expandTopics ? rawEdges : projected?.edges ?? rawEdges, layout, projected,
  );
  const automatic = useUiStore.getState().canvasDetail === 'auto'
    && nodes.some(node => !node.hidden && node.data.stepKind !== 'frame' && !node.data.detailLevel);
  const byId = new Map(nodes.filter(node => !node.hidden).map(node => [node.id, node]));
  const edgeIds = new Set(edges.map(edge => edge.id));
  const visibleNodes = new Set<string>(), visibleEdges = new Set<string>();
  // The mounted wrappers may be temporarily raised for pointer interaction.
  const layers = nodeLayerIndices(rawNodes);
  const copy = (el: Element) => clonePassiveElement(el, assets);
  const nodeJobs = [...(view?.querySelectorAll<HTMLElement>(nodeLayer + ' > .react-flow__node[data-id]') ?? [])].flatMap(el => {
    const node = byId.get(el.dataset.id!);
    // Render a passive card even when mounted. Its live DOM includes private paths and filenames.
    if (!node || node.data.stepKind === 'folder') return [];
    if (node.data.mindMap?.bodyFolded || el.querySelector('[data-topic-body-editor]')) return [];
    visibleNodes.add(el.dataset.id!);
    return [copy(el)];
  });
  const edgeJobs = [...(view?.querySelector(edgeLayer)?.children ?? [])].flatMap(el => {
    const id = el.querySelector('.react-flow__edge[data-id]')?.getAttribute('data-id');
    if (id && !edgeIds.has(id)) return [];
    if (id) visibleEdges.add(id);
    return [copy(el)];
  });
  const labelJobs = [...(view?.querySelector(labelLayer)?.children ?? [])].map(copy);
  if (automatic || visibleNodes.size < byId.size || visibleEdges.size < edgeIds.size) {
    const missing = missingNativeElements(nodes, edges, flow?.transform[2] ?? 1, visibleNodes, visibleEdges, layout, snapshot, automatic);
    for (const node of missing.querySelectorAll<HTMLElement>(nodeLayer + ' > .react-flow__node[data-id]')) {
      for (const variant of node.querySelectorAll<HTMLElement>(':scope > [data-export-view]')) {
        variant.remove();
        variant.dataset.id = node.dataset.id;
        // Reuse the original ports and measured ruler across all views. Edges
        // keep their live endpoint elements even when the card body changes.
        for (const port of variant.querySelectorAll(':scope > [data-node-detail-level] > :is(.react-flow__handle, [data-overview-ruler], .node-input-stem)')) port.remove();
        nodeJobs.push(copy(variant));
      }
      if (byId.has(node.dataset.id!) && !visibleNodes.has(node.dataset.id!)) nodeJobs.push(copy(node));
    }
    for (const svg of missing.querySelector(edgeLayer)?.children ?? []) {
      const id = svg.querySelector('.react-flow__edge[data-id]')?.getAttribute('data-id');
      if (!id) {
        if (svg.querySelector('marker') && !view?.querySelector(edgeLayer + ' marker')) edgeJobs.push(copy(svg));
        continue;
      }
      if (visibleEdges.has(id)) continue;
      for (const label of svg.querySelectorAll('foreignObject')) {
        for (const el of label.children) labelJobs.push(copy(el));
        label.remove();
      }
      edgeJobs.push(copy(svg));
    }
  }
  const [objects, wires, labels] = await Promise.all([Promise.all(nodeJobs), Promise.all(edgeJobs), Promise.all(labelJobs)]);
  const copies = new Map<string, HTMLElement>();
  const variants = document.createElement('div');
  for (const object of objects) {
    const id = object?.getAttribute('data-id');
    const node = id && byId.get(id);
    if (object && node) {
      markNativeNode(object as HTMLElement, node, visibleNodes.has(node.id));
      const topic = node.data.mindMap;
      const pages = object.querySelector<HTMLElement>('[data-topic-pdf] .topic-pages');
      if (topic?.bodyDocument && pages) {
        await exportTopicPages(pages, topic.bodyDocument.pdf, topic.body ?? '');
      }
      const flow = object.querySelector<HTMLElement>('[data-topic-flow]');
      if (topic?.bodyDocument && flow) {
        try { flow.replaceChildren(await topicReadingFlow(topic.bodyDocument)); }
        catch { flow.textContent = topic.body ?? ''; }
      }
      if (object.hasAttribute('data-export-view')) variants.append(object);
      else {
        const card = object as HTMLElement;
        card.style.zIndex = String(layers.get(node.id));
        copies.set(node.id, card);
      }
    }
  }
  const routing = createEdgeRoutingContext(nodes, edges, useEdgeRoutingPreferences.getState().settings);
  const slots = edgeArrowSlots(edges);
  // Keep the route and port choices from the visible canvas. Reflow in a
  // standalone file only requires geometry, including for offscreen objects.
  const wireGeometry = edges.map(edge => {
    return {
      id: edge.id, source: edge.source, target: edge.target,
      sourceHandle: edge.sourceHandle, targetHandle: edge.targetHandle,
      sourceSide: handleSide(edge.sourceHandle), targetSide: handleSide(edge.targetHandle),
      mode: resolveEdgeRoute(edge.data?.route, byId.get(edge.source)?.data.edgeRouteDefault, routing.settings.defaultRoute),
      lane: routing.lanes.get(edge.id), arrowSlot: slots.get(edge.id),
    };
  });
  return {
    mount(root: HTMLElement, readings?: ReadonlyMap<string, string>) {
      const viewport = root.querySelector('.react-flow__viewport');
      const canvas = viewport?.closest<HTMLElement>('.react-flow');
      if (canvas) {
        canvas.dataset.exportRoutes = JSON.stringify({ settings: routing.settings, edges: wireGeometry });
        canvas.dataset.exportSemanticZoom = JSON.stringify(snapshot);
      }
      const ordered = nodes.flatMap(node => copies.has(node.id) ? [copies.get(node.id)!] : []);
      viewport?.querySelector(nodeLayer)?.replaceChildren(...ordered);
      viewport?.querySelector(edgeLayer)?.replaceChildren(...wires.filter((el): el is Element => !!el));
      viewport?.querySelector(labelLayer)?.replaceChildren(...labels.filter((el): el is Element => !!el));
      if (readings) fillNativeGraphReading(root, readings);
      if (readings && variants.childElementCount) fillNativeGraphReading(variants, readings);
      for (const variant of variants.querySelectorAll<HTMLElement>(':scope > [data-export-view]')) {
        const node = copies.get(variant.dataset.exportNode!);
        if (!node || !variant.firstElementChild) continue;
        const template = root.ownerDocument.createElement('template');
        node.dataset.initialView = variant.dataset.initialView;
        template.dataset.exportView = variant.dataset.exportView;
        template.content.append(variant.firstElementChild);
        node.append(template);
      }
    },
  };
}
