import { fmt, t } from '../../i18n';
import type { StoreState } from '../../store/types';
import type { Attachment, ThoughtNode } from '../../types';
import { decodeBytes, encodeBytes } from '../attachment-vault';
import { condenseGuard } from '../condense-guard';
import { saveContentNodeSource } from '../content';
import { nodeDraftKey } from '../node-draft-key';
import { readMaterialChange } from '../node-file-material';
import { hasNodeFileHost, isFileMaterial, nodeAttachmentBytes, openNodeFile, saveNodeFile } from '../node-files';
import { attachmentOfficeFormat, hasNativeOfficeSource } from '../office-formats';
import { useUiStore } from '../ui-store';
import { reviewOfficeEdits } from './office-review';
import type { officeTools } from './office-tools';

type Documents = ReturnType<typeof officeTools>;
type Paragraph = { value: string; heading?: number; editable: boolean; start?: number };
type Snapshot = {
  revision: string;
  nodeId: string;
  paragraphs: Paragraph[];
  file?: Attachment;
  source?: string;
  shown: Map<number, { start: number; end: number }>;
};
const stale = () => new Error('The paragraph, file or draft changed. Read it again and obtain a new review.');
const unsupported = () => new Error('Expected one DOCX, UTF-8 Markdown or TXT file, or a Markdown node.');
const singleFile = (node: ThoughtNode) => {
  const files = node.data.attachments?.filter(isFileMaterial);
  return node.data.stepKind === 'file' && files?.length === 1 ? files[0] : undefined;
};

/** Preserve every separator, including CRLF, indentation and the optional BOM.
 * Fenced code is a single protected block, even when it contains blank lines. */
function textBlocks(source: string, plain: boolean) {
  const blocks: Paragraph[] = [];
  let start = -1, end = 0, fence = '';
  function close(editable = true) {
    if (start < 0) return;
    const value = source.slice(start, end);
    const heading = !plain && /^ {0,3}(#{1,6})[ \t]/.exec(value)?.[1].length;
    blocks.push({ start, value, editable, heading: heading || undefined });
    start = -1;
  }
  const bom = source.startsWith('\uFEFF') ? 1 : 0;
  for (const line of source.slice(bom).matchAll(/[^\r\n]+|\r\n|\n|\r/g)) {
    const body = line[0], position = line.index + bom;
    if (/^[\r\n]/.test(body)) {
      if (!fence && position === end) continue;
      if (!fence) close();
      continue;
    }
    if (fence) {
      end = position + body.length;
      const trimmed = body.trim();
      if (trimmed.startsWith(fence) && [...trimmed].every(c => c === fence[0])) { close(false); fence = ''; }
      continue;
    }
    if (!body.trim()) { close(); continue; }
    const marker = plain ? undefined : /^ {0,3}(\x60{3,}|~{3,})/.exec(body)?.[1];
    const heading = !plain && /^ {0,3}#{1,6}[ \t]/.test(body);
    if (marker || heading) close();
    if (start < 0) start = position;
    end = position + body.length;
    if (marker) fence = marker;
    else if (plain || heading) close();
  }
  close(!fence);
  return blocks;
}

function replacement(original: string, args: Record<string, unknown>) {
  const { before, after, match = 'whole' } = args;
  if (typeof before !== 'string' || !before || typeof after !== 'string' || before === after ||
    after.length > 100000 || Array.from(after).some(c => c.charCodeAt(0) < 32 && !'\t\r\n'.includes(c))) {
    throw new Error('Supply distinct before and after text.');
  }
  if (match === 'whole' && original === before) return after;
  if (match !== 'span') throw stale();
  const index = original.indexOf(before);
  if (index < 0 || original.lastIndexOf(before) !== index) {
    throw new Error('The span must occur exactly once in the chosen paragraph. Include more surrounding text.');
  }
  return original.slice(0, index) + after + original.slice(index + before.length);
}

export function paragraphTools(canvasId: string, resolve: (number: number) => ThoughtNode, office: Documents, signal?: AbortSignal) {
  const snapshots = new Map<number, Snapshot>();

  return async (action: string, args: Record<string, unknown>, guard: () => StoreState) => {
    guard();
    const n = Number(args.nodeNumber);
    if (!Number.isSafeInteger(n) || n < 1) throw unsupported();
    const node = resolve(n);
    const file = singleFile(node);
    const docx = file && hasNativeOfficeSource(file) && attachmentOfficeFormat(file) === 'docx';
    const material = node.data.stepKind === 'markdown';
    const plain = !!file && /\.txt$/i.test(file.name);
    if (!material && !docx && (!file || !/\.(md|markdown|txt)$/i.test(file.name) || file.editedHtml !== undefined
      || file.editedText !== undefined || hasNativeOfficeSource(file))) throw unsupported();
    const paragraph = args.paragraph === undefined ? undefined : Number(args.paragraph);
    if (paragraph !== undefined && (!Number.isSafeInteger(paragraph) || paragraph < 1)) throw new Error('Paragraph numbers start at 1.');

    if (action === 'canvas_read_paragraphs') {
      const search = typeof args.search === 'string' ? args.search.toLowerCase() : '';
      const offset = Number(args.offset ?? 0), limit = Number(args.limit ?? 12), around = Number(args.around ?? 0);
      const charOffset = Number(args.charOffset ?? 0), charLimit = Number(args.charLimit ?? 24000);
      if ((!paragraph && (args.charOffset !== undefined || args.charLimit !== undefined)) ||
        !Number.isSafeInteger(charOffset) || charOffset < 0 || !Number.isSafeInteger(charLimit) || charLimit < 1 || charLimit > 24000) {
        throw new Error('Character paging requires one numbered paragraph and a limit of 1 to 24000.');
      }
      if ((paragraph && (search || offset)) || (!paragraph && around) || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 40 || !Number.isSafeInteger(around) || around < 0 || around > 5) {
        throw new Error('Choose paragraph and optional around, or search with offset and limit.');
      }
      let revision: string = crypto.randomUUID(), source: string | undefined;
      let current = file;
      let paragraphs: Paragraph[];
      let destination = material ? 'canvas-node' : 'canvas-file', unsaved = false, truncated = false;
      if (docx) {
        const inspection = await office.readFields(n, {}, guard);
        revision = inspection.revision;
        const basis = office.inspect(n, revision);
        current = basis.file;
        destination = inspection.destination;
        unsaved = inspection.unsaved;
        paragraphs = inspection.editableParagraph ? basis.index.fields : basis.index.fields.map(p => ({ ...p, editable: false }));
        truncated = !!basis.index.overview.truncated;
      } else {
        if (file && hasNodeFileHost()) await openNodeFile(canvasId, node.id, file);
        guard();
        const live = resolve(n);
        current = singleFile(live);
        if (live.id !== node.id || file?.id !== current?.id) throw stale();
        source = current ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(decodeBytes(await nodeAttachmentBytes(current)))
          : live.data.question;
        if (source.includes('\0') || source.length > 8_000_000) throw unsupported();
        paragraphs = textBlocks(source, plain);
      }
      guard();
      if (paragraph && paragraph > paragraphs.length) throw new Error('No paragraph at this number in the readable part of the document.');
      const indices = paragraphs.flatMap((p,i) => (paragraph ? Math.abs(i + 1 - paragraph) <= around :
        !search || p.value.toLowerCase().includes(search)) ? [i] : []);
      const shown = new Map<number, { start: number; end: number }>();
      const rows = [];
      let budget = 24000;
      for (const index of indices.slice(offset, offset + (paragraph ? 11 : limit))) {
        const p = paragraphs[index];
        if (budget < 1000 && rows.length) break;
        // Reserve enough space for the requested paragraph even when a neighbor is very long.
        const neighbor = paragraph && index + 1 !== paragraph;
        const start = paragraph === index + 1 ? charOffset : 0;
        if (start > p.value.length || start > 0 && start === p.value.length) throw new Error('Character offset outside this paragraph.');
        if (start > 0 && /[\uDC00-\uDFFF]/.test(p.value[start])) throw new Error('Offset splits a character. Use nextCharOffset.');
        let end = Math.min(p.value.length, start + Math.min(budget, neighbor ? 1200 : charLimit));
        if (end < p.value.length && /[\uDC00-\uDFFF]/.test(p.value[end])) end--;
        if (end === start && p.value.length) throw new Error('Increase charLimit to include the entire character.');
        const text = p.value.slice(start, end);
        budget -= text.length;
        shown.set(index + 1, { start, end });
        rows.push({ paragraph: index + 1, target: 'p:' + (index + 1), text, length: p.value.length,
          charOffset: start, nextCharOffset: end < p.value.length ? end : undefined,
          truncated: text.length < p.value.length, heading: p.heading, editable: p.editable && !current?.documentFrozen });
      }
      snapshots.set(n, { nodeId: node.id, revision, file: current, paragraphs, source, shown });
      return { nodeNumber: n, revision, destination, unsaved, format: docx ? 'docx' : plain ? 'txt' : 'markdown',
        count: paragraphs.length, truncated, matches: indices.length, rows,
        nextOffset: !paragraph && offset + rows.length < indices.length ? offset + rows.length : undefined };
    }

    const basis = snapshots.get(n);
    if (!basis || basis.revision !== args.revision || basis.nodeId !== node.id || !paragraph || !basis.shown.has(paragraph)) throw stale();
    const target = 'p:' + paragraph;
    const field = basis.paragraphs[paragraph - 1];
    if (!field?.editable || file?.documentFrozen) throw new Error('This paragraph is read-only. No changes made.');
    const before = field.value, after = replacement(before, args);
    const shown = basis.shown.get(paragraph)!;
    if (args.match === 'span' && !before.slice(shown.start, shown.end).includes(String(args.before))) {
      throw new Error('Read the section containing this span before editing it.');
    }
    if (after.length > 100000 || ((docx || plain) && /[\r\n]/.test(after)) || docx && /\t/.test(after)) {
      throw new Error('The replacement must fit in a single paragraph.');
    }
    if (docx) {
      office.inspect(n, basis.revision);
      return office.propose([{ nodeNumber: n, revision: basis.revision, target, before, after }], guard);
    }
    const start = field.start!;
    const next = basis.source!.slice(0,start) + after + basis.source!.slice(start + before.length);
    // A heading or a fence can otherwise swallow neighboring text without touching its bytes.
    const rewritten = textBlocks(next, plain);
    const expected = basis.paragraphs.length - (after ? 0 : 1);
    if (rewritten.length !== expected || rewritten.some((item, index) => {
      if (after && index === paragraph - 1) return !item.editable || item.value !== after;
      const previous = basis.paragraphs[index + (!after && index >= paragraph - 1 ? 1 : 0)];
      return item.value !== previous.value || item.editable !== previous.editable;
    })) throw new Error('The change would alter paragraph boundaries. Edit one paragraph at a time.');
    const assertCurrent = () => {
      guard();
      const live = resolve(n);
      const ui = useUiStore.getState();
      const activeDraft = ui.drafts[nodeDraftKey('markdown', canvasId, node.id)];
      const extra = file && ui.drafts[nodeDraftKey('extraction',canvasId,node.id,file.id)];
      if (snapshots.get(n) !== basis || live.id !== node.id || condenseGuard() || live.data.isEditing ||
        activeDraft !== undefined || extra !== undefined || live.data.stepKind !== node.data.stepKind ||
        singleFile(live) !== basis.file || (material && live.data.question !== basis.source)) throw stale();
    };
    assertCurrent();
    const name = file?.name ?? node.data.displayName ?? 'Markdown';
    const row = { nodeNumber: n, name, target, before, after, draft: false, card: material,
      location: fmt(t('officeReview.paragraph'), { n: paragraph }) };
    const approved = await reviewOfficeEdits([row], signal);
    if (!approved.has(0)) return { results: [{ nodeNumber: n, status: 'cancelled', omitted: [target] }] };
    assertCurrent();
    if (material) {
      if (!saveContentNodeSource(node.id, 'markdown', next, undefined, guard())) throw stale();
    } else if (file) {
      const encoded = encodeBytes(new TextEncoder().encode(next));
      const patch = await readMaterialChange(file, encoded);
      if (!file.opaqueFile && next.startsWith('\uFEFF')) patch.content = next;
      await saveNodeFile(canvasId, node.id, file, encoded, assertCurrent, revision => {
        const live = guard();
        live.pushHistory();
        live.setAttachmentData(node.id, file.id, { ...patch, nodeFileRevision: revision });
        live.pushHistory();
      });
    }
    snapshots.delete(n);
    return { results: [{ nodeNumber: n, name, status: 'written-to-canvas', applied: [target], undo: 'canvas' }] };
  };
}
