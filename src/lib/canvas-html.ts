import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CanvasExportReader } from '../components/MaterialReader';
import FocusPanel from '../components/focus-panel';
import { FrameNavigationMenu } from '../components/FrameNode';
import { useI18n } from '../i18n';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { isRunnableKind } from '../types';
import { canvasHtmlAssets, mathStyles } from './canvas-html-assets';
import { escapeHtml, renderNodeReadingHtml } from './canvas-html-content';
import { captureNativeGraph } from './canvas-html-native-graph';
import { readDesignRuleTokens } from './design-rule-tokens';
import { canvasFunctionStyles } from './canvas-function-styles';
import { useCanvasTypographyPreferences } from './canvas-typography-preferences';
import { captureCanvasSurface, clonePassiveElement } from './canvas-html-surface';
import { applyReadonlyCanvas } from './canvas-html-readonly';
import { READER_STRIP_WIDTH, type ReaderDock } from './reader-dock';
import { useUiStore } from './ui-store';
import { isContentKind } from './content';
import { isFrameNode } from './frames';
import { isStructuralEdge } from './graph';
import { visibleOverviewRulerMarks } from './overview-ruler';
import { overviewRulerVisibility } from './overview-ruler-visibility';
import readerStyles from './canvas-html-viewer.css?raw';
import offlineTypography from '../design-system/typography-offline.css?raw';
import cursorStyles from '../../runtime/design-system/cursors.css?raw';
import thoughtDagMark from '/favicon.svg?inline';
import navigation from 'virtual:thoughtdag-offline-canvas';

/** Freeze the actual application at export time. The file carries its DOM and
 * styles, plus navigation code. Application event handlers never enter the file. */
export async function buildCanvasHtml(name: string, nodes: ThoughtNode[], edges: ThoughtEdge[], kind: 'chat' | 'paradigm' = 'chat'): Promise<string> {
  const visibility = overviewRulerVisibility(nodes, edges);
  if (visibility.hiddenNodeIds.size) nodes = nodes.map(node => visibility.hiddenNodeIds.has(node.id) ? { ...node, hidden: true } : node);
  if (visibility.hiddenEdgeIds.size) edges = edges.map(edge => visibility.hiddenEdgeIds.has(edge.id) ? { ...edge, hidden: true } : edge);
  const lang = useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en';
  const assets = canvasHtmlAssets(document.documentElement.dataset.theme === 'dark');
  const { readerMode, readerWidth, readerNodeId, wheelPans } = useUiStore.getState();
  const overlay: ReaderDock = { docked: false, collapsed: false, width: 0, maxWidth: 0 };
  const dock = { ...overlay, docked: true, width: readerWidth, maxWidth: readerWidth };
  const typography = useCanvasTypographyPreferences.getState().document;
  const source = document.querySelector<HTMLElement>('[data-canvas-workspace] .react-flow') ?? document.body;
  const context = Object.keys(typography.overrides).length ? {
    tokens: readDesignRuleTokens(source), width: source.clientWidth, height: source.clientHeight,
  } : undefined;
  const [surface, graph] = await Promise.all([captureCanvasSurface(assets), captureNativeGraph(nodes, edges, kind, assets)]);
  if (!surface) throw new Error('The canvas is not mounted');
  const flow = surface.root.querySelector<HTMLElement>('.react-flow')!;
  flow.dataset.exportCamera = JSON.stringify(surface.camera);
  flow.dataset.exportTypography = JSON.stringify(typography);
  if (context) flow.dataset.exportFunctionContext = JSON.stringify(context);
  flow.style.setProperty('--tdag-zoom', String(surface.camera.zoom));
  for (const [key, value] of Object.entries(canvasFunctionStyles(typography, context)(surface.camera.zoom))) {
    flow.style.setProperty(key, String(value));
  }
  flow.dataset.readerMode = readerMode;
  if (wheelPans) flow.dataset.wheelPans = '';
  if (readerNodeId) flow.dataset.openReader = readerNodeId;
  flow.dataset.readerWidth = String(readerWidth);
  const readers: string[] = [];
  const editingMarkdown = surface.root.querySelector<HTMLElement>('[data-reader-markdown-editor]');
  const capturedReader = editingMarkdown?.closest<HTMLElement>('[data-material-reader]');
  const readings = new Map<string, string>();
  const readableNodes = new Map(nodes.filter(node => !node.hidden && !isFrameNode(node)).map(node => [node.id, node]));
  const relatedByParent = new Map<string, Set<ThoughtNode>>();
  for (const edge of edges) {
    const child = readableNodes.get(edge.target);
    if (!child || edge.hidden || child.data.digestOf || !isStructuralEdge(edge)) continue;
    const related = relatedByParent.get(edge.source) ?? new Set<ThoughtNode>();
    related.add(child);
    relatedByParent.set(edge.source, related);
  }
  for (const node of readableNodes.values()) {
    const text = await renderNodeReadingHtml(node, kind === 'paradigm' && !isContentKind(node.data.stepKind), assets);
    readings.set(node.id, text);
    const relatedQuestions = [...(relatedByParent.get(node.id) ?? [])];
    const markup = renderToStaticMarkup(createElement(CanvasExportReader, { node, body: text, dock: overlay, relatedQuestions }));
    if (capturedReader && editingMarkdown?.dataset.readerMarkdownEditor === node.id) {
      // The initially visible panel comes from the live DOM. Freeze the saved reading view even when its draft is open.
      const savedReader = document.createElement('template');
      savedReader.innerHTML = capturedReader.hasAttribute('data-reader-docked')
        ? renderToStaticMarkup(createElement(CanvasExportReader, { node, body: text, relatedQuestions,
          dock: { ...dock, width: parseFloat(capturedReader.style.width) || dock.width } }))
        : markup;
      capturedReader.replaceWith(savedReader.content);
    }
    const markIds = visibleOverviewRulerMarks(node.data).map(mark => mark.id);
    readers.push(`<template data-reading-node="${escapeHtml(node.id)}" data-mark-ids="${escapeHtml(JSON.stringify(markIds))}">${markup}</template>`);
    const dockMarkup = renderToStaticMarkup(createElement(CanvasExportReader, { node, body: '', dock, relatedQuestions }));
    readers.push(`<template data-reading-dock="${escapeHtml(node.id)}">${dockMarkup}</template>`);
    const strip = renderToStaticMarkup(createElement(CanvasExportReader, { node, body: '', dock: { ...dock, collapsed: true, width: READER_STRIP_WIDTH } }));
    readers.push(`<template data-reading-strip="${escapeHtml(node.id)}">${strip}</template>`);
    if (kind === 'chat' && !isContentKind(node.data.stepKind) && !isRunnableKind(node.data.stepKind)) {
      const holder = document.createElement('template');
      holder.innerHTML = renderToStaticMarkup(createElement(FocusPanel, { nodeId: node.id, snapshotNode: node }));
      const panel = holder.content.querySelector('[data-focus-panel]');
      const copy = panel && await clonePassiveElement(panel, assets);
      if (copy) readers.push(`<template data-reading-details="${escapeHtml(node.id)}">${copy.outerHTML}</template>`);
    }
  }
  graph.mount(surface.root, readings);
  const frames = nodes.filter(node => !node.hidden && isFrameNode(node));
  if (frames.length) readers.push(`<template data-offline-frame-menu>${renderToStaticMarkup(createElement(FrameNavigationMenu, { frames }))}</template>`);
  const windows = document.createElement('template');
  windows.innerHTML = readers.join('');
  applyReadonlyCanvas(windows.content);
  applyReadonlyCanvas(surface.root);
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const policy = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html data-type-surface="offline-viewer" lang="${lang}" ${surface.htmlAttributes.replace(/\b(?:lang|data-type-surface)="[^"]*"/g, '')}><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/svg+xml" href="${escapeHtml(thoughtDagMark)}">
<meta name="referrer" content="no-referrer"><title>${escapeHtml(name)}</title><style>${surface.css}
${assets.hasMath ? mathStyles : ''}
${readerStyles}
${offlineTypography}
${cursorStyles}</style></head>
<body ${surface.bodyAttributes}>${surface.root.outerHTML}${windows.innerHTML}<script nonce="${nonce}">${navigation}</script></body></html>`;
}
