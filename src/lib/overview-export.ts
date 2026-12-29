import type { Attachment, MindMapTopicData, ThoughtData, ThoughtEdge, ThoughtNode } from '../types';
import { countTokens } from '../utils';
import { officeFormat, officeMime } from './office-formats';
import type { OverviewScene } from './overview-canvases';
import { scanNodes } from './sensitive-scan';
import { isToolStep } from './turn-insight';
import type { VisualScene } from './visual-frame';
import { retainedOfficePreviews } from './visual-scene';

export interface OverviewExport {
  sample: VisualScene & { format: 'thoughtdag-overview'; version: 1; id: 'overview.default'; name: string };
  bytes: Blob;
  count: number;
  excluded: number;
  omitted: number;
  flagged: boolean;
  files: { key: string; name: string }[];
}

// Paths also occur in pasted Markdown, outside the structured provenance fields.
const localPath = /(?:file:\/|(?<![\w./])(?:\/?[a-z]:[\\/]|\\\\[^\\/\s]+[\\/]|~\/|\/(?:Users|home|private|tmp|mnt|var|Volumes|root|opt|etc|usr|workspace)\/))[^\n\r<>"'\x60)\]，。；]*/gi;
function text(value: unknown) {
  if (typeof value !== 'string') return;
  return value.replace(/:{1,2}codex-file-citation\{[^{}\r\n]*\}/g, '…').replace(localPath, '…');
}
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const flag = (value: unknown) => typeof value === 'boolean' ? value : undefined;
function choice<T extends string>(value: string | null | undefined, ...allowed: T[]) {
  return allowed.find(item => item === value);
}

const fileTypes = new Map([
  ['pdf', 'application/pdf'], ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['txt', 'text/plain'], ['md', 'text/markdown'],
]);

function binarySize(value: string) {
  if (typeof value !== 'string' || !value || /[^a-z0-9+/=]/i.test(value)) return 0;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const length = value.length - padding;
  if (length % 4 === 1 || (padding && value.length % 4) || value.indexOf('=') !== (padding ? length : -1)) return 0;
  return Math.floor(length * .75);
}

// Work only with embedded copies. Never resolve a vault ID or read a local path
// from an uploaded canvas. A missing current revision cannot expose its original.
function material(file: Attachment, id: string): Attachment | undefined {
  if (!file || file.isExtracting || file.opaqueFile || typeof file.name !== 'string' || isToolStep(file)) return;
  const name = file.name.split(/[\\/]/).pop()?.trim();
  if (!name) return;
  const format = officeFormat(name);
  const type = format ? officeMime(format) : fileTypes.get(/\.([a-z]+)$/i.exec(name)?.[1].toLowerCase() ?? '');
  if (!type) return;
  let content = file.content;
  if (format && (file.editedDocxRevision || file.editedDocxContent !== undefined)) content = file.editedDocxContent ?? '';
  if (type === 'application/pdf' && (file.pdfFileRevision || file.pdfFileContent !== undefined)) content = file.pdfFileContent ?? '';
  if (typeof content !== 'string' || !content) return;
  const plain = type.startsWith('text/');
  if (plain) content = text(content)!;
  const size = plain ? new Blob([content]).size : binarySize(content);
  if (!size) return;
  return { id, name, type, size, content };
}

function topic(data: MindMapTopicData): MindMapTopicData {
  return {
    color: typeof data.color === 'string' && /^#[a-f0-9]{3,8}$/i.test(data.color) ? data.color : '', body: text(data.body),
    bodyFolded: flag(data.bodyFolded), fixedWidth: flag(data.fixedWidth), canvasHeight: finite(data.canvasHeight),
    folded: flag(data.folded), side: choice(data.side, 'left', 'right'), layout: choice(data.layout, 'left', 'right', 'both'),
    spacing: choice(data.spacing, 'compact', 'standard', 'relaxed'), size: choice(data.size, 'small', 'standard', 'large'),
    shape: choice(data.shape, 'rectangle', 'rounded', 'pill'), filled: flag(data.filled),
    paddingX: finite(data.paddingX), paddingY: finite(data.paddingY),
  };
}

function presentation(data: ThoughtData, attachments: Attachment[]): ThoughtData {
  const question = text(data.question) ?? '', response = text(data.response) ?? '';
  return {
    question, response, responses: [response], responseIndex: 0, tokenCount: countTokens(question + response),
    stepKind: data.stepKind === 'link' ? 'markdown' : data.stepKind || undefined,
    displayName: text(data.displayName), displaySummary: text(data.displaySummary),
    frameColor: choice(data.frameColor, 'gray', 'violet', 'amber', 'green', 'sky', 'rose'), frameCarry: flag(data.frameCarry),
    layoutDirection: choice(data.layoutDirection, 'vertical', 'horizontal'),
    edgeRouteDefault: choice(data.edgeRouteDefault, 'auto', 'curve', 'orthogonal'),
    detailLevel: choice(data.detailLevel, 'compact', 'summary', 'full'), fitContentHeight: flag(data.fitContentHeight),
    overviewResizeHeight: finite(data.overviewResizeHeight), lockAspectRatio: flag(data.lockAspectRatio),
    mindMap: data.mindMap ? topic(data.mindMap) : undefined,
    isCollapsed: data.isCollapsed === true, isEditing: false, isEditingResponse: false, isLoading: false,
    highlights: [], highlightMode: 'tag', attachments, excludedAttachmentIds: [], includedAttachmentIds: [],
  };
}

const handle = (value: ThoughtEdge['sourceHandle']) => choice(value, 'continue', 'top', 'left', 'right', 'bottom', 'input', 'output');

function flagged(sample: OverviewExport['sample']) {
  // scanNodes already covers questions, answers, topic bodies and text files.
  // Scan the remaining captions as plain text, without JSON escaping quotes.
  const { nodes, edges } = sample.graph;
  const captions = [
    sample.name, ...edges.map(edge => edge.data?.label),
    ...nodes.flatMap(({ data }) => [data.displayName, data.displaySummary, ...data.attachments.map(file => file.name)]),
  ];
  const extra: ThoughtNode = {
    id: 'captions', type: 'thought', position: { x: 0, y: 0 },
    data: { ...nodes[0].data, question: '', response: captions.join('\n'), responses: [], attachments: [] },
  };
  return scanNodes([...nodes, extra]).length > 0;
}

export async function prepareOverviewExport(
  scene: OverviewScene, name: string, center: VisualScene['center'],
): Promise<OverviewExport | null> {
  const nodes: ThoughtNode[] = [], edges: ThoughtEdge[] = [], files: OverviewExport['files'] = [];
  const kept = new Map<string, string>();
  let omitted = 0;
  for (const node of scene.graph.nodes) {
    const d = node.data;
    if (node.hidden || d.archived || d.sideChatMember || d.promptReservation
      || (d.stepKind && !['frame', 'file', 'markdown', 'link'].includes(d.stepKind))) continue;
    const attachments: Attachment[] = [];
    for (const original of Array.isArray(d.attachments) ? d.attachments : []) {
      const file = !d.stepKind || d.stepKind === 'file' ? material(original, 'file-' + (files.length + 1)) : undefined;
      if (!file) { omitted++; continue; }
      attachments.push(file);
      files.push({ key: file.id, name: file.name });
    }
    if (d.stepKind === 'file' && !attachments.length) continue;
    const id = 'node-' + (nodes.length + 1);
    kept.set(node.id, id);
    nodes.push({
      id, type: 'thought', dragHandle: '.drag-handle',
      position: { x: finite(node.position.x) ?? 0, y: finite(node.position.y) ?? 0 },
      width: finite(node.width) ?? finite(node.measured?.width), height: finite(node.height),
      data: presentation(d, attachments),
    });
  }
  if (!nodes.some(node => node.data.stepKind !== 'frame')) return null;
  for (const edge of scene.graph.edges) {
    const source = kept.get(edge.source), target = kept.get(edge.target), d = edge.data;
    if (edge.hidden || !source || !target) continue;
    edges.push({
      id: 'edge-' + (edges.length + 1), source, target, type: 'smoothstep',
      sourceHandle: handle(edge.sourceHandle), targetHandle: handle(edge.targetHandle),
      data: {
        mindMap: flag(d?.mindMap), isBidirectional: flag(d?.isBidirectional), reverseContextOrder: finite(d?.reverseContextOrder),
        route: choice(d?.route, 'auto', 'curve', 'orthogonal'), label: text(d?.label), isCrossLink: flag(d?.isCrossLink),
        isAssociation: flag(d?.isAssociation), contextOrder: finite(d?.contextOrder),
      },
    });
  }
  const graph: VisualScene['graph'] = { nodes, edges };
  const previews = await retainedOfficePreviews(nodes, scene.graph.officePreviews);
  if (previews) {
    const pages = Object.entries(previews).filter(([, content]) => binarySize(content));
    if (pages.length) graph.officePreviews = Object.fromEntries(pages);
  }
  const sample: OverviewExport['sample'] = {
    format: 'thoughtdag-overview', version: 1, id: 'overview.default', name: text(name) ?? '',
    graph, center: { x: finite(center.x) ?? 0, y: finite(center.y) ?? 0, zoom: finite(center.zoom) ?? 1 },
  };
  const bytes = new Blob([JSON.stringify(sample)], { type: 'application/json' });
  return { sample, bytes, count: files.length, excluded: scene.graph.nodes.length - nodes.length, omitted, flagged: flagged(sample), files };
}
