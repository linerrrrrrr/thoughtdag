import type { SuperDoc } from 'superdoc';
import type { OperationInput, SelectionInfo } from 'superdoc/ui';

type Batch = OperationInput<'format.paragraph.applyBatch'>;
type Spacing = Omit<OperationInput<'format.paragraph.setSpacing'>, 'target'>;
type Indentation = Omit<OperationInput<'format.paragraph.setIndentation'>, 'target'>;
type LineRule = 'auto' | 'exact' | 'atLeast';
type SpecialIndent = 'none' | 'firstLine' | 'hanging';

interface DocxStyleCatalog {
  styles: readonly { id: string; name: string; locked: boolean; provenance: string }[];
  defaults: { paragraphStyleId?: string | null };
}

export interface DocxParagraphAdapter {
  styleCatalog(): DocxStyleCatalog;
  applyBatches(batches: Batch[]): boolean;
}

export const docxParagraphAdapters = new WeakMap<SuperDoc, DocxParagraphAdapter>();

export async function readDocxStyleCatalog(instance: SuperDoc): Promise<DocxStyleCatalog | undefined> {
  const adapter = docxParagraphAdapters.get(instance);
  if (adapter) return adapter.styleCatalog();
  return instance.activeEditor?.doc?.styles.getCatalog({ view: 'currentDocument', types: ['paragraph', 'linked'], includeHidden: true });
}

export interface ParagraphFields {
  before: string;
  after: string;
  line: string;
  rule: LineRule | '';
  left: string;
  right: string;
  special: SpecialIndent | '';
  amount: string;
}

const numberField = (value?: number) => value == null ? '' : String(value);

export async function readDocxParagraphs(instance: SuperDoc, selection: Pick<SelectionInfo, 'target'> | null) {
  const doc = instance.activeEditor?.doc;
  if (!doc) throw new Error('Document unavailable');
  const target = selection?.target ?? (await doc.selection.current({})).target;
  if (!target) throw new Error('No paragraph selected');
  // An endpoint at the beginning of the next paragraph selects its preceding break.
  const segments = target.segments.filter(({ range }, index) =>
    index === 0 || index < target.segments.length - 1 || range.end !== 0);
  const ids = [...new Set(segments.map(segment => segment.blockId))];
  if (!ids.length) throw new Error('No paragraph selected');
  const paragraphs = await Promise.all(ids.map(async nodeId => {
    const { node, address } = await doc.getNodeById({ nodeId, story: target.story });
    const paragraph = node.kind === 'paragraph' ? node.paragraph : node.kind === 'heading' ? node.heading : undefined;
    if (!paragraph || address.kind !== 'block' ||
      (address.nodeType !== 'paragraph' && address.nodeType !== 'heading' && address.nodeType !== 'listItem')) {
      throw new Error('Unsupported paragraph');
    }
    const spacing = { ...paragraph.props?.spacing, ...paragraph.resolved?.spacing };
    const indent = { ...paragraph.props?.indent, ...paragraph.resolved?.indent };
    const rule = spacing.lineRule === 'multiple' ? 'auto' : spacing.lineRule ?? (spacing.line == null ? '' : 'auto');
    const fields: ParagraphFields = {
      before: numberField(spacing.before), after: numberField(spacing.after), line: numberField(spacing.line), rule,
      left: numberField(indent.left ?? indent.start), right: numberField(indent.right ?? indent.end),
      special: indent.hanging ? 'hanging' : indent.firstLine ? 'firstLine' :
        indent.hanging != null || indent.firstLine != null ? 'none' : '',
      amount: numberField(indent.hanging ?? indent.firstLine),
    };
    const direct = paragraph.props?.spacing;
    const spacingInput: Spacing = {};
    if (direct?.before != null) spacingInput.before = Math.round(direct.before * 20);
    if (direct?.after != null) spacingInput.after = Math.round(direct.after * 20);
    if (direct?.lineRule) spacingInput.lineRule = direct.lineRule === 'multiple' ? 'auto' : direct.lineRule;
    if (direct?.line != null) spacingInput.line = Math.round(direct.line * (!spacingInput.lineRule || spacingInput.lineRule === 'auto' ? 240 : 20));
    const directIndent = paragraph.props?.indent;
    const indentationInput: Indentation = {};
    const indents = { ...directIndent, left: directIndent?.left ?? directIndent?.start, right: directIndent?.right ?? directIndent?.end };
    for (const key of ['left', 'right', 'firstLine', 'hanging'] as const) {
      const value = indents[key];
      if (value != null) indentationInput[key] = Math.round(value * 20);
    }
    return { target: { ...address, nodeType: address.nodeType, story: target.story }, fields, spacingInput, indentationInput };
  }));
  const fields = { ...paragraphs[0].fields };
  const mixed = new Set<keyof ParagraphFields>();
  for (const key of Object.keys(fields) as (keyof ParagraphFields)[]) {
    if (paragraphs.some(paragraph => paragraph.fields[key] !== fields[key])) { fields[key] = ''; mixed.add(key); }
  }
  return { paragraphs, fields, mixed };
}

/** Empty mixed fields stay untouched. The model reads points, while Word writes
 * twentieths of a point, or 240ths of a line for proportional line spacing. */
export function paragraphOperations(original: ParagraphFields, draft: ParagraphFields): Batch['operations'] | null {
  const operations: Batch['operations'] = [];
  const spacing: Spacing = {};
  const indentation: Indentation = {};
  const valid = (value: string, min: number) => value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= min;
  for (const key of ['before', 'after', 'left', 'right'] as const) {
    if (original[key] === draft[key]) continue;
    const space = key === 'before' || key === 'after';
    if (!valid(draft[key], space ? 0 : -Infinity)) return null;
    const twips = Math.round(Number(draft[key]) * 20);
    if (space) spacing[key] = twips;
    else indentation[key] = twips;
  }
  if (draft.rule !== original.rule || draft.line !== original.line) {
    if (!draft.rule || !valid(draft.line, 0)) return null;
    spacing.lineRule = draft.rule;
    spacing.line = Math.round(Number(draft.line) * (draft.rule === 'auto' ? 240 : 20));
    if (!spacing.line) return null;
  }
  if (draft.special !== original.special || draft.amount !== original.amount) {
    if (!draft.special || (draft.special !== 'none' && !valid(draft.amount, 0))) return null;
    if (draft.special === 'none') indentation.firstLine = 0;
    else indentation[draft.special] = Math.round(Number(draft.amount) * 20);
  }
  if (Object.keys(spacing).length) operations.push({ operationId: 'format.paragraph.setSpacing', input: spacing });
  if (Object.keys(indentation).length) operations.push({ operationId: 'format.paragraph.setIndentation', input: indentation });
  return operations;
}

type Paragraph = Awaited<ReturnType<typeof readDocxParagraphs>>['paragraphs'][number];

/** SuperDoc replaces spacing and indentation as compound properties. Keep each
 * paragraph's other direct values and commit all groups as a single undo step. */
export async function applyParagraphOperations(instance: SuperDoc, paragraphs: Paragraph[], changes: Batch['operations']) {
  const doc = instance.activeEditor?.doc;
  if (!doc) throw new Error('Document unavailable');
  const groups = new Map<string, Batch>();
  for (const paragraph of paragraphs) {
    const operations = changes.map(change => {
      if (change.operationId === 'format.paragraph.setSpacing') return { ...change, input: { ...paragraph.spacingInput, ...change.input } };
      if (change.operationId !== 'format.paragraph.setIndentation') return change;
      const input = { ...paragraph.indentationInput, ...change.input };
      if (change.input.firstLine != null) delete input.hanging;
      if (change.input.hanging != null) delete input.firstLine;
      return { ...change, input };
    });
    const key = JSON.stringify(operations);
    const group = groups.get(key) ?? { targets: [], operations };
    group.targets.push(paragraph.target);
    groups.set(key, group);
  }
  const batches: Batch[] = [];
  for (const { targets, operations } of groups.values()) {
    // Native paragraph batches accept at most 1,000 targets each.
    for (let i = 0; i < targets.length; i += 1000) {
      batches.push({ targets: targets.slice(i, i + 1000), operations });
    }
  }
  const adapter = docxParagraphAdapters.get(instance);
  if (adapter) return adapter.applyBatches(batches);
  if (batches.length === 1) {
    const result = await doc.format.paragraph.applyBatch(batches[0]);
    return result.success || result.failure.code === 'NO_OP';
  }
  const result = await doc.plan.execute({ atomic: true, entries: batches.map(input => ({ operationId: 'format.paragraph.applyBatch', input })) });
  return !result.failure;
}
