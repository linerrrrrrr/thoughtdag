import type { Node as DocumentNode } from '@tiptap/pm/model';
import type { SuperDoc } from 'superdoc';
import type { SelectionInfo } from 'superdoc/ui';
import { wordHighlightColor } from './document-highlights';
import { readNativeDocxParagraphs, type NativeDocxParagraph } from './native-docx-highlight-index';

const namedInk: Record<string, string> = {
  black: '#000000', white: '#ffffff', yellow: '#ffff00', cyan: '#00ffff', magenta: '#ff00ff',
  blue: '#0000ff', red: '#ff0000', silver: '#c0c0c0', gray: '#808080',
};

// null is explicit clear/no ink; undefined requires a native fallback.
function inkColor(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value === 'object' && 'w:val' in value) return inkColor(value['w:val']);
  if (typeof value !== 'string') return undefined;
  if (/^(none|auto|transparent)$/i.test(value)) return null;
  const color = wordHighlightColor(value);
  if (!color) return null;
  if (/^#?[0-9a-f]{6}$/i.test(color)) return '#' + color.replace(/^#/, '').toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(color)) return '#' + [...color.slice(1)].map(part => part + part).join('').toLowerCase();
  return namedInk[color.toLowerCase()];
}

function textInk(node: DocumentNode, runProperties?: Record<string, unknown>): string | null | undefined {
  const properties = runProperties ?? node.marks.find(mark => mark.type.name === 'runProperties')?.attrs;
  const textStyle = node.marks.find(mark => mark.type.name === 'textStyle')?.attrs;
  const native = node.marks.find(mark => mark.type.name === 'highlight')?.attrs;
  const highlight = properties?.highlight ?? textStyle?.highlight;
  if (highlight != null) {
    const color = inkColor(highlight);
    return color !== undefined ? color : native ? inkColor(native.color) : undefined;
  }
  const shading = properties?.shading ?? textStyle?.shading;
  if (shading != null) {
    if (typeof shading !== 'object') return undefined;
    const value = shading as Record<string, unknown>;
    // Theme fills and patterns need the renderer's resolved styles. Explicit
    // ink written by our pen is a plain fill; explicit erasure is nil/auto.
    if (/^(nil|none)$/i.test(String(value.val))) return null;
    if (value.themeFill || value.themeColor) return native ? inkColor(native.color) : undefined;
    return inkColor(value.fill);
  }
  // The legacy renderer also projects Word shading to its native highlight
  // mark. Reading only query.match().runs.styles.highlight loses that ink.
  if (native) return inkColor(native.color);
  return inkColor(textStyle?.backgroundColor);
}

type BodyParagraphs = { nodes: Map<string, DocumentNode>; canonical: Map<string, string> };
const bodyCache = new WeakMap<DocumentNode, BodyParagraphs | null>();

function bodyParagraphs(instance: SuperDoc): BodyParagraphs | undefined {
  const editor = instance.activeEditor as { state?: { doc?: DocumentNode } } | null;
  const document = editor?.state?.doc;
  // The worker-backed renderer intentionally exposes no ProseMirror tree.
  if (!document || typeof document.descendants !== 'function') return;
  if (bodyCache.has(document)) return bodyCache.get(document) ?? undefined;
  const paragraphs = new Map<string, DocumentNode>();
  const canonical = new Map<string, string>();
  let valid = true;
  document.descendants(node => {
    if (node.type.name !== 'paragraph') return;
    // These are the native adapter's public paragraph identities, in the
    // same precedence order. Missing/ambiguous IDs use its query resolver.
    const id = node.attrs.paraId || node.attrs.sdBlockId;
    if (typeof id !== 'string' || !id || paragraphs.has(id)) valid = false;
    else {
      paragraphs.set(id, node);
      // Query results use paraId, while native selection can use sdBlockId.
      // Both address the same paragraph; persistent wire identities must not
      // depend on which API delivered a selection.
      for (const alias of [id, node.attrs.sdBlockId, node.attrs.id, node.attrs.blockId]) {
        if (typeof alias !== 'string' || !alias) continue;
        if (canonical.has(alias) && canonical.get(alias) !== id) valid = false;
        else canonical.set(alias, id);
      }
    }
    return false;
  });
  const snapshot = valid ? { nodes: paragraphs, canonical } : null;
  bodyCache.set(document, snapshot);
  return snapshot ?? undefined;
}

export function nativeDocxHighlightSegments(instance: SuperDoc, info: SelectionInfo) {
  const body = bodyParagraphs(instance);
  return (info.target?.segments ?? []).filter(segment => segment.range.end > segment.range.start)
    .map(segment => ({ ...segment, blockId: body?.canonical.get(segment.blockId) ?? segment.blockId }));
}

type ParagraphProjection = {
  paragraph: NativeDocxParagraph;
  unresolved: Array<{ start: number; end: number }>;
  nativeText: boolean;
};

function projectParagraph(blockId: string, node: DocumentNode): ParagraphProjection {
  const paragraph: NativeDocxParagraph = { blockId, text: '', bands: [] };
  const projection: ParagraphProjection = { paragraph, unresolved: [], nativeText: false };
  const append = (child: DocumentNode, properties?: Record<string, unknown>): void => {
    // Match the native visible-text coordinates: containers add no width,
    // text uses UTF-16 offsets, and each inline leaf occupies one position.
    if (!child.isText && !child.isLeaf) {
      const inherited = child.type.name === 'run' ? child.attrs.runProperties ?? properties : properties;
      for (let index = 0; index < child.childCount; index++) {
        const nested = child.child(index);
        if (nested.isBlock && index > 0) paragraph.text += ' ';
        append(nested, inherited);
      }
      return;
    }
    if (child.marks.some(mark => mark.type.name === 'trackDelete')) return;
    let text = child.text ?? '';
    let paintsText = child.isText;
    if (!child.isText) {
      text = child.type.spec.leafText?.(child) ?? '\ufffc';
      // A field can display multiple characters at one native position. Its
      // adapter supplies the text; subsequent ink still uses native offsets.
      if (text.length !== 1) projection.nativeText = true;
      // Word applies run formatting to its tabs and line breaks too. Keeping
      // those spaces inside a colored run preserves a stroke across lines.
      paintsText = /^[\t\n\r\v]$/.test(text);
      if (text.length !== 1) text = '\ufffc';
    }
    const start = paragraph.text.length;
    paragraph.text += text.replace(/[\t\n\r\v]/g, ' ');
    const end = paragraph.text.length;
    const color = paintsText ? textInk(child, properties) : null;
    if (color === undefined) projection.unresolved.push({ start, end });
    if (!color || start === end) return;
    const previous = paragraph.bands.at(-1);
    if (previous?.end === start && previous.color === color) previous.end = end;
    else paragraph.bands.push({ start, end, color });
  };
  for (let index = 0; index < node.childCount; index++) {
    const child = node.child(index);
    if (child.isBlock && index > 0) paragraph.text += ' ';
    append(child);
  }
  return projection;
}

function resolveProjection(projection: ParagraphProjection, native?: NativeDocxParagraph): NativeDocxParagraph {
  const { paragraph, unresolved, nativeText } = projection;
  if (!native) return paragraph;
  // The legacy query adapter omits native highlight marks and run shading.
  // Use it only for unresolved spans, never to erase successfully read ink
  // elsewhere in a paragraph containing a field or an imported theme color.
  const bands = [...paragraph.bands];
  for (const band of native.bands) for (const range of unresolved) {
    const start = Math.max(band.start, range.start), end = Math.min(band.end, range.end);
    if (start < end) bands.push({ start, end, color: band.color });
  }
  bands.sort((left, right) => left.start - right.start);
  const merged: NativeDocxParagraph['bands'] = [];
  for (const band of bands) {
    const previous = merged.at(-1);
    if (previous?.end === band.start && previous.color === band.color) previous.end = band.end;
    else merged.push({ ...band });
  }
  return { ...paragraph, text: nativeText ? native.text : paragraph.text, bands: merged };
}

/** An eraser no-op check shares the index's native ink/offset semantics. */
export function readNativeDocxSelectionHasInk(instance: SuperDoc, info: SelectionInfo): boolean | undefined {
  const body = bodyParagraphs(instance);
  const segments = nativeDocxHighlightSegments(instance, info);
  if (!body || !segments.length) return;
  for (const { blockId, range } of segments) {
    const node = body.nodes.get(blockId);
    const projection = node && projectParagraph(blockId, node);
    if (!projection) return;
    const { paragraph, unresolved } = projection;
    if (paragraph.bands.some(band => band.start < range.end && band.end > range.start)) return true;
    if (unresolved.some(span => span.start < range.end && span.end > range.start)) return;
  }
  return false;
}

/** Keep expensive run reads proportional to changed paragraphs. Native
 * selection/formatting remains authoritative; this is only the ruler index. */
export function createNativeDocxParagraphReader(instance: SuperDoc) {
  const nodeCache = new WeakMap<DocumentNode, NativeDocxParagraph>();
  let previous: NativeDocxParagraph[] | undefined;
  return async (knownBlocks?: ReadonlySet<string>) => {
    const editor = instance.activeEditor;
    const version = instance.ui.document.getVersion();
    const nodes = bodyParagraphs(instance)?.nodes;
    let next: NativeDocxParagraph[] | undefined;
    const additions: Array<readonly [DocumentNode, NativeDocxParagraph]> = [];
    if (nodes) {
      const resolved = new Map<string, NativeDocxParagraph>();
      const unresolved: Array<readonly [string, DocumentNode, ParagraphProjection]> = [];
      for (const [id, node] of nodes) {
        const cached = nodeCache.get(node);
        const projection = cached ? undefined : projectParagraph(id, node);
        const paragraph = cached ?? (projection && !projection.nativeText && !projection.unresolved.length ? projection.paragraph : undefined);
        if (paragraph) { resolved.set(id, paragraph); additions.push([node, paragraph]); }
        else unresolved.push([id, node, projection!]);
      }
      if (unresolved.length) {
        // A complex import gets one full native read. Subsequent edits to an
        // ordinary paragraph never repeat it, even when other pages contain
        // fields/images. Large structural edits use one read, not N searches.
        const readAll = !previous || unresolved.length > 8;
        const all = readAll ? await readNativeDocxParagraphs(instance) : undefined;
        if (readAll && !all) return;
        const byId = all && new Map(all.map(paragraph => [paragraph.blockId, paragraph]));
        for (const [id, node, projection] of unresolved) {
          const matches = byId ? undefined : await readNativeDocxParagraphs(instance, id);
          if (!byId && !matches) return;
          const paragraph = byId ? byId.get(id) : matches?.find(item => item.blockId === id);
          const value = resolveProjection(projection, paragraph);
          resolved.set(id, value);
          additions.push([node, value]);
        }
      }
      next = [...nodes.keys()].map(id => resolved.get(id)!).filter(paragraph => paragraph.text.length > 0);
    } else if (previous && knownBlocks?.size && knownBlocks.size <= 8
      && [...knownBlocks].every(id => previous!.some(paragraph => paragraph.blockId === id))) {
      const replacements = new Map<string, NativeDocxParagraph>();
      for (const id of knownBlocks) {
        const matches = await readNativeDocxParagraphs(instance, id);
        if (!matches) return;
        const paragraph = matches.find(item => item.blockId === id);
        if (paragraph) replacements.set(id, paragraph);
      }
      next = previous.flatMap(paragraph => knownBlocks.has(paragraph.blockId)
        ? replacements.has(paragraph.blockId) ? [replacements.get(paragraph.blockId)!] : [] : [paragraph]);
    } else next = await readNativeDocxParagraphs(instance);
    // A keystroke may arrive while the worker answers a query. Do not bless
    // a mixed revision as the next incremental baseline.
    if (next && instance.activeEditor === editor && instance.ui.document.getVersion() === version) {
      for (const [node, paragraph] of additions) nodeCache.set(node, paragraph);
      previous = next;
    }
    return next;
  };
}
