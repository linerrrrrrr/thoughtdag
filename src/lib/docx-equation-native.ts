import type { SuperDoc } from 'superdoc';
import type { SuperDoc as CjkHost } from 'superdoc-legacy';
import type { DocumentVersion, SelectionTarget } from 'superdoc/ui';
import type { Selection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { activeCjkStory } from './docx-cjk-paragraph';
import { flushDocxAnnotations, hasPendingDocxAnnotations } from './docx-annotation-queue';
import { runDocxEquationOperation } from './docx-equation-operations';
import { equationNativeTree, equationNamespaces, extractEquationXml, nativeEquationXml, type NativeEquationXml } from './docx-equation-xml';

type LegacyEditor = NonNullable<CjkHost['activeEditor']>;
type NativeNode = LegacyEditor['state']['doc'];
type NativeDoc = NonNullable<NonNullable<SuperDoc['activeEditor']>['doc']>;
type Extracted = Awaited<ReturnType<NativeDoc['selection']['extractOoxml']>>;
type Mutation = Pick<Awaited<ReturnType<NativeDoc['insert']>>, 'success' | 'effects'>
  & { failure?: { code: string; message: string } };
type Story = NonNullable<SelectionTarget['story']>;
export type DocxEquationCapture = Readonly<{
  key: string;
  sourceXml: string;
  placement: 'inline' | 'display';
  version: DocumentVersion;
  instanceToken: string;
}>;
export type DocxEquationCaptureOptions = { element?: Element; point?: { x: number; y: number }; insertion?: boolean; signal?: AbortSignal };
type Base = { instance: SuperDoc; version: DocumentVersion; editor: NonNullable<SuperDoc['activeEditor']>; storyKey: string; used?: boolean; painted?: Element; paintedPageIndex?: string | null };
type LegacyCapture = Base & { kind: 'legacy'; native: LegacyEditor; document: NativeNode; node: NativeNode | null; from: number; to: number };
type WorkerCapture = Base & { kind: 'worker'; target: SelectionTarget; revision: string; extracted?: Extracted };
const held = new WeakMap<DocxEquationCapture, LegacyCapture | WorkerCapture>();
const instanceTokens = new WeakMap<SuperDoc, string>();
const MATH_SELECTOR = '.sd-math, sd-math-inline, sd-math-block';
type EquationRect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;

export class DocxEquationError extends Error {
  readonly code: 'not-ready' | 'not-editable' | 'stale' | 'unsupported' | 'unsupported-story' | 'invalid-selection' | 'native-failed';
  constructor(code: DocxEquationError['code'], message: string) { super(message); this.name = 'DocxEquationError'; this.code = code; }
}
const fail = (code: DocxEquationError['code'], message: string): never => { throw new DocxEquationError(code, message); };
const isMath = (node: NativeNode | null | undefined): node is NativeNode => !!node && ['mathInline', 'mathBlock'].includes(node.type.name);
const storyKey = (story?: SelectionTarget['story'] | null): string => {
  if (!story || story.storyType === 'body') return 'body';
  if (story.storyType === 'headerFooterPart') return `headerFooter:${story.refId}`;
  if (story.storyType === 'footnote' || story.storyType === 'endnote') return `${story.storyType}:${story.noteId}`;
  if (story.storyType === 'textbox') return `textbox:${story.textboxId}`;
  return `headerFooterSlot:${story.section.sectionId}:${story.headerFooterKind}:${story.variant}`;
};
const targetStory = (target: SelectionTarget | null | undefined) => target?.story
  ?? (target?.start.kind === 'text' ? target.start.story : target?.start.node.story);
function nativeEditor(instance: SuperDoc): LegacyEditor | null {
  const editor = activeCjkStory(instance as unknown as CjkHost);
  return editor?.state?.doc ? editor : null;
}
function documentApi(editor: NonNullable<SuperDoc['activeEditor']>): NativeDoc {
  return editor.doc ?? fail('not-ready', 'The native document API is not available');
}
function legacyStory(instance: SuperDoc): Story | undefined {
  return (instance as unknown as CjkHost).activeEditor?.presentationEditor?.getActiveStoryLocator() as Story | undefined;
}
function assertLegacyEquationStory(instance: SuperDoc, element?: Element) {
  const story = legacyStory(instance);
  const paintedStory = element?.closest('[data-layout-story]')?.getAttribute('data-layout-story');
  const blockId = element?.closest('[data-block-id]')?.getAttribute('data-block-id');
  // Notes have independent PM coordinates. Never interpret a painted note's
  // offset against the body if native story activation has not completed.
  if ((story && !['body', 'headerFooterPart', 'headerFooterSlot'].includes(story.storyType))
    || (paintedStory && !['body', 'header', 'footer'].includes(paintedStory.split(':', 1)[0]))
    || (blockId && /^(?:footnote-|endnote-|__sd_semantic_footnote-)/.test(blockId))) {
    return fail('unsupported-story', 'Equation editing is available in the document body, headers and footers');
  }
}
function editable(instance: SuperDoc): DocumentVersion {
  const document = instance.ui.document.getSnapshot();
  if (!document.ready || !instance.activeEditor) return fail('not-ready', 'The document is not ready for equation editing');
  if (document.mode !== 'editing') return fail('not-editable', 'Equation changes require editing mode');
  const version = instance.ui.document.getVersion();
  if (!version) return fail('not-ready', 'The document version is not available');
  return version;
}
function remember(sourceXml: string, key: string, data: LegacyCapture | WorkerCapture): DocxEquationCapture {
  let instanceToken = instanceTokens.get(data.instance);
  if (!instanceToken) {
    instanceToken = crypto.randomUUID();
    instanceTokens.set(data.instance, instanceToken);
  }
  const capture = Object.freeze({ sourceXml, key, version: data.version,
    instanceToken,
    placement: sourceXml && equationNativeTree(sourceXml).placement === 'display' ? 'display' as const : 'inline' as const });
  held.set(capture, data);
  return capture;
}

/** This only recognizes the native painted atom; it never scans a document. */
export function isDocxEquationElement(element: Element | null): boolean {
  return !!element?.closest(MATH_SELECTOR);
}
function mathBounds(element: Element): EquationRect {
  const wrapper = element.getBoundingClientRect();
  // The worker painter positions MathML absolutely; its glyph box can extend
  // beyond the inline wrapper's typographic box.
  const math = element.querySelector?.('math')?.getBoundingClientRect();
  if (!math || math.width <= 0 || math.height <= 0) return wrapper;
  if (wrapper.width <= 0 || wrapper.height <= 0) return math;
  const left = Math.min(wrapper.left, math.left), top = Math.min(wrapper.top, math.top);
  const right = Math.max(wrapper.right, math.right), bottom = Math.max(wrapper.bottom, math.bottom);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
/** The legacy selection overlay can own the DOM event target. Hit-test only
 * mounted pages and the formulas on the hit page, once on explicit activation. */
export function docxEquationAtPoint(instance: SuperDoc, point: { x: number; y: number }): Element | null {
  const root = instance.element;
  if (!root) return null;
  const contains = (rect: EquationRect) => rect.width > 0 && rect.height > 0
    && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  for (const page of root.querySelectorAll('.superdoc-page')) {
    if (!contains(page.getBoundingClientRect())) continue;
    for (const equation of page.querySelectorAll(MATH_SELECTOR)) {
      if (contains(mathBounds(equation))) return equation;
    }
  }
  return null;
}
function selectedNative(editor: LegacyEditor) {
  const { from, to } = editor.state.selection;
  const node = editor.state.doc.nodeAt(from);
  return isMath(node) && to === from + node.nodeSize ? { node, from, to } : null;
}
function nativeSelection(editor: LegacyEditor): typeof Selection {
  // Subclasses override fromJSON. Find the public base registry on the same
  // bundled class hierarchy rather than constructing an external PM class.
  let constructor = editor.state.selection.constructor;
  while (constructor && !Object.hasOwn(constructor, 'jsonID')) constructor = Object.getPrototypeOf(constructor) as typeof constructor;
  return constructor as typeof Selection;
}
function inlineRange(target: SelectionTarget | null | undefined) {
  return target?.start.kind === 'text' && target.end.kind === 'text'
    && target.start.blockId === target.end.blockId && target.end.offset > target.start.offset;
}
function collapsed(target: SelectionTarget) {
  return target.start.kind === 'text' && target.end.kind === 'text'
    ? target.start.blockId === target.end.blockId && target.start.offset === target.end.offset
    : target.start.kind === 'nodeEdge' && target.end.kind === 'nodeEdge'
      && target.start.node.nodeId === target.end.node.nodeId && target.start.edge === target.end.edge;
}

/** Keyboard handlers can decide synchronously whether Enter belongs to an
 * equation. Ordinary text, stale selections and ambiguous geometry fail closed. */
export function hasSelectedDocxEquation(instance: SuperDoc): boolean {
  const legacy = nativeEditor(instance);
  if (legacy) return !!selectedNative(legacy);
  const selection = instance.ui.selection.getSnapshot();
  if (selection.status !== 'ready' || selection.empty || !inlineRange(selection.selectionTarget)) return false;
  const result = instance.ui.viewport.getRect({ target: selection.selectionTarget! });
  if (!result.found || result.rects.length !== 1) return false;
  const root = instance.element;
  if (!root) return false;
  const rect = result.rects[0];
  const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const element = root.ownerDocument.elementFromPoint(point.x, point.y);
  const equation = element?.closest(MATH_SELECTOR) ?? docxEquationAtPoint(instance, point);
  return !!equation && root.contains(equation) && targetOverMath(instance, selection.selectionTarget, mathBounds(equation));
}

function legacyPositionKey(editor: LegacyEditor, from: number, story: string, insertion: boolean) {
  const position = editor.state.doc.resolve(from);
  for (let depth = position.depth; depth > 0; depth--) {
    const node = position.node(depth), id = node.attrs.paraId ?? node.attrs.sdBlockId;
    if (id) return `${story}:${String(id)}:${from - position.start(depth)}:${insertion ? 'insert' : 'math'}`;
  }
  return `${story}:${from}:${insertion ? 'insert' : 'math'}`;
}
function namespacesFor(instance: SuperDoc, story?: Story) {
  // Active header/footer editors own their PM document, but their converters
  // do not own the source package. Resolve parts from the same host's body
  // editor without copying package resources into a story editor.
  const owner = (instance as unknown as CjkHost).activeEditor;
  const parts = owner?.converter.convertedXml as Record<string, { elements?: NativeEquationXml[] } | undefined> | undefined;
  let path = 'word/document.xml';
  if (story?.storyType === 'headerFooterPart') {
    const relationshipName = (node: NativeEquationXml, localName: string, parent?: NativeEquationXml) => {
      const [prefix, local] = node.name?.includes(':') ? node.name.split(':') : ['', node.name];
      const namespace = prefix ? `xmlns:${prefix}` : 'xmlns';
      return local === localName && (node.attributes?.[namespace] ?? parent?.attributes?.[namespace])
        === 'http://schemas.openxmlformats.org/package/2006/relationships';
    };
    const relationships = parts?.['word/_rels/document.xml.rels']?.elements?.find(node => relationshipName(node, 'Relationships'));
    const relationship = relationships?.elements?.find(node => relationshipName(node, 'Relationship', relationships)
      && node.attributes?.Id === story.refId);
    const target = relationship?.attributes?.Target;
    if (relationships?.name !== 'Relationships' || relationship?.name !== 'Relationship'
      || typeof target !== 'string' || String(relationship?.attributes?.TargetMode).toLowerCase() === 'external') {
      return fail('unsupported-story', 'The native editor cannot persist this equation story representation');
    }
    try {
      const resolved = new URL(target, 'https://document.invalid/word/document.xml');
      if (resolved.origin !== 'https://document.invalid' || resolved.search || resolved.hash) throw new Error();
      path = decodeURIComponent(resolved.pathname.slice(1));
      if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) throw new Error();
    } catch { return fail('unsupported-story', 'The equation source story cannot be resolved'); }
    // The pinned native synchronizer uses literal relationship names and
    // standard headerN/footerN parts. Namespace-aware discovery alone cannot
    // promise that a custom part will be written back by its DOCX exporter.
    const nativePath = `word/${target.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '').replace(/^word\//, '')}`;
    const part = /^word\/(header|footer)\d+\.xml$/.exec(path);
    if (nativePath !== path || !part
      || relationship.attributes?.Type !== `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${part[1]}`) {
      return fail('unsupported-story', 'The native editor cannot persist this equation story part');
    }
  } else if (story && story.storyType !== 'body') {
    return fail('unsupported-story', 'The equation story must resolve to a supported document part');
  }
  const root = parts?.[path]?.elements?.find(node => node.name && (!node.type || node.type === 'element'));
  // Export can replace the main part's converted root with its body. The
  // native converter retains the original document declarations separately.
  const documentAttributes = path === 'word/document.xml' ? owner?.converter.documentAttributes : undefined;
  const inherited = documentAttributes && typeof documentAttributes === 'object' && !Array.isArray(documentAttributes)
    ? documentAttributes as Record<string, unknown> : undefined;
  if (!root && !inherited) return fail(story?.storyType === 'headerFooterPart' ? 'unsupported-story' : 'unsupported', 'The equation source part is unavailable');
  return Object.fromEntries(Object.entries({ ...inherited, ...root?.attributes })
    .filter(([name, value]) => (name === 'xmlns' || name.startsWith('xmlns:')) && typeof value === 'string')
    .map(([name, value]) => [name, String(value)]));
}
function captureLegacy(instance: SuperDoc, editor: LegacyEditor, version: DocumentVersion, options: DocxEquationCaptureOptions) {
  assertLegacyEquationStory(instance, options.element);
  const story = legacyStory(instance), key = storyKey(story);
  // Validate non-body persistence for both replacement and empty insertion.
  const storyNamespaces = story && story.storyType !== 'body' ? namespacesFor(instance, story) : undefined;
  let selection = selectedNative(editor);
  const element = options.element?.closest(MATH_SELECTOR);
  if (element) {
    const ref = element.closest('[data-sd-headerfooter-ref-id]')?.getAttribute('data-sd-headerfooter-ref-id');
    if (ref && ref !== editor.options.headerFooterRefId) return fail('stale', 'Activate the equation story before editing it');
    if (!ref && editor.options.isHeaderOrFooter && instance.element?.contains(element)) return fail('stale', 'The active equation story changed');
    const raw = element.getAttribute('data-pm-start');
    let from = raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
    if (from === undefined && editor.view?.dom.contains(element)) from = editor.view.posAtDOM(element, 0);
    if (from === undefined || from < 0 || from >= editor.state.doc.content.size) return null;
    const node = editor.state.doc.nodeAt(from);
    if (!isMath(node)) return fail('stale', 'The painted equation no longer matches the document');
    selection = { node, from, to: from + node.nodeSize };
  }
  if (selection) {
    if (!selection.node.attrs.originalXml) return fail('unsupported', 'The original equation XML is unavailable');
    const xml = nativeEquationXml(selection.node.attrs.originalXml as NativeEquationXml, storyNamespaces ?? namespacesFor(instance, story));
    return remember(xml, legacyPositionKey(editor, selection.from, key, false), { kind: 'legacy', instance,
      editor: instance.activeEditor!, native: editor, document: editor.state.doc, version, storyKey: key, ...selection });
  }
  if (!options.insertion) return null;
  if (!editor.state.selection.empty) return fail('invalid-selection', 'Place the caret or select one complete equation');
  const from = editor.state.selection.from;
  return remember('', legacyPositionKey(editor, from, key, true), { kind: 'legacy', instance,
    editor: instance.activeEditor!, native: editor, document: editor.state.doc, version, storyKey: key, node: null, from, to: from });
}
function targetKey(target: SelectionTarget, insertion: boolean) {
  const start = target.start;
  return `${storyKey(targetStory(target))}:${start.kind === 'text' ? `${start.blockId}:${start.offset}` : `${start.node.nodeId}:${start.edge}`}:${insertion ? 'insert' : 'math'}`;
}
async function hitTarget(instance: SuperDoc, rect: EquationRect, signal?: AbortSignal): Promise<SelectionTarget | null> {
  if (rect.width <= 0 || rect.height <= 0) return null;
  // positionAt is latest-wins in the worker renderer: concurrent edge reads
  // cancel each other. Resolve the two ends sequentially within one capture.
  const left = await instance.ui.viewport.positionAt({ x: rect.left + Math.min(1, rect.width / 4), y: rect.top + rect.height / 2, signal });
  if (left.status !== 'resolved') return null;
  const right = await instance.ui.viewport.positionAt({ x: rect.right - Math.min(1, rect.width / 4), y: rect.top + rect.height / 2, signal });
  if (left.status !== 'resolved' || right.status !== 'resolved'
    || storyKey(targetStory(left.target)) !== storyKey(targetStory(right.target))) return null;
  return { ...left.target, start: left.target.start, end: right.target.end };
}
function targetOverMath(instance: SuperDoc, target: SelectionTarget | null | undefined, equation: EquationRect): target is SelectionTarget {
  if (!inlineRange(target)) return false;
  const result = instance.ui.viewport.getRect({ target: target! });
  return result.found && result.rects.length === 1 && result.rects.every(rect => rect.width > 0 && rect.height > 0
    && rect.left >= equation.left - 1 && rect.left + rect.width <= equation.right + 1
    && rect.top < equation.bottom && rect.top + rect.height > equation.top);
}
async function captureWorker(instance: SuperDoc, version: DocumentVersion, options: DocxEquationCaptureOptions, geometry?: EquationRect): Promise<DocxEquationCapture | null> {
  const editor = instance.activeEditor!, doc = documentApi(editor);
  const current = await doc.selection.current();
  options.signal?.throwIfAborted();
  // Native double-click can already select the exact atomic range. Preserve
  // that public target when its geometry identifies the clicked formula.
  const resolvedTarget = geometry ? targetOverMath(instance, current.selectionTarget, geometry)
    ? current.selectionTarget : await hitTarget(instance, geometry, options.signal) : current.selectionTarget;
  const target = resolvedTarget ? structuredClone(resolvedTarget) : null;
  options.signal?.throwIfAborted();
  if (!target) return options.insertion ? fail('invalid-selection', 'Place the caret in the document before inserting an equation') : null;
  if (storyKey(targetStory(current.selectionTarget)) !== storyKey(targetStory(target))) {
    return fail('stale', 'Activate the equation story before editing it');
  }
  if (storyKey(targetStory(target)) !== 'body') {
    return fail('unsupported-story', 'This native editor can only write equations in the document body');
  }
  if (collapsed(target)) {
    if (!options.insertion || geometry) return null;
    const start = target.start;
    const within = start.kind === 'text'
      ? { kind: 'block' as const, nodeType: 'paragraph' as const, nodeId: start.blockId }
      : start.node;
    // A scoped native read supplies the engine's revision. The UI version is
    // opaque and must never be parsed or substituted for expectedRevision.
    const result = await doc.query.match({ select: { type: 'node', nodeType: 'paragraph' }, within,
      in: targetStory(target), limit: 1 });
    options.signal?.throwIfAborted();
    if (editable(instance) !== version || instance.activeEditor !== editor) return fail('stale', 'The document changed while capturing the equation');
    return remember('', targetKey(target, true), { kind: 'worker', instance, editor, version, target,
      revision: result.evaluatedRevision, storyKey: storyKey(targetStory(target)) });
  }
  // Portable offsets count native visible text, which can span several UTF-16
  // units for one atomic equation. Extraction, not an assumed length, proves
  // that the complete selection contains exactly one formula.
  if (!geometry && !inlineRange(target)) return options.insertion
    ? fail('invalid-selection', 'Place the caret or select one complete equation') : null;
  const extracted = await doc.selection.extractOoxml({ at: target });
  options.signal?.throwIfAborted();
  let sourceXml: string;
  try { sourceXml = extractEquationXml(extracted.fragment.xml, extracted.fragment.namespaces); }
  catch (error) {
    if (geometry || options.insertion) return fail('unsupported', error instanceof Error ? error.message : 'This equation cannot be edited safely');
    return null;
  }
  if (editable(instance) !== version || instance.activeEditor !== editor) return fail('stale', 'The document changed while capturing the equation');
  return remember(sourceXml, targetKey(target, false), { kind: 'worker', instance, editor, version, target,
    revision: extracted.evaluatedRevision, extracted, storyKey: storyKey(targetStory(target)) });
}

async function waitForNativeStory(instance: SuperDoc, element: Element, signal?: AbortSignal) {
  const ref = element.closest('[data-sd-headerfooter-ref-id]')?.getAttribute('data-sd-headerfooter-ref-id');
  const matches = () => {
    const editor = nativeEditor(instance);
    return !!editor && (ref ? editor.options.headerFooterRefId === ref : !editor.options.isHeaderOrFooter);
  };
  if (matches()) return;
  // Double-clicking a decoration starts the renderer's asynchronous story
  // activation. Observe that public state once, rather than reading the body
  // at a header's PM coordinates or repeatedly querying the document.
  await new Promise<void>((resolve, reject) => {
    let unsubscribe = () => {};
    let done = false;
    const finish = (error?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      unsubscribe();
      signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => finish(signal?.reason ?? new DOMException('Equation capture cancelled', 'AbortError'));
    const check = () => { if (matches()) finish(); };
    const timeout = setTimeout(() => finish(new DocxEquationError('not-ready', 'The equation story did not become active')), 5000);
    unsubscribe = instance.ui.selection.subscribe(check);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort(); else check();
    if (done) unsubscribe();
  });
}

async function settleLegacyStory(instance: SuperDoc, editor: LegacyEditor, signal?: AbortSignal) {
  const key = storyKey(legacyStory(instance));
  let previous = editor.state.doc;
  // Page-number NodeViews queue a zero-delay marksAsAttrs normalization when
  // a story mounts. Capture after that native work, never rebase during Apply.
  for (let attempt = 0; attempt < 3; attempt++) {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }, 0);
      const abort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(signal?.reason ?? new DOMException('Equation capture cancelled', 'AbortError'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
    signal?.throwIfAborted();
    if (nativeEditor(instance) !== editor || storyKey(legacyStory(instance)) !== key || editor.isDestroyed) {
      return fail('stale', 'The equation story changed while preparing its editor');
    }
    const document = editor.state.doc;
    if (document === previous) return;
    previous = document;
  }
  return fail('not-ready', 'The equation story is still initializing. Reopen it when ready');
}

export async function captureDocxEquation(instance: SuperDoc, options: DocxEquationCaptureOptions = {}): Promise<DocxEquationCapture | null> {
  options.signal?.throwIfAborted();
  let element = options.element;
  const owns = (candidate: Element) => instance.element?.contains(candidate) || nativeEditor(instance)?.view?.dom.contains(candidate);
  if (element && !owns(element) && options.point) element = docxEquationAtPoint(instance, options.point) ?? undefined;
  if (!element && options.point) element = docxEquationAtPoint(instance, options.point) ?? undefined;
  if ((options.element || options.point) && !element) return null;
  if (element) {
    if (!owns(element)) return null;
    if (!isDocxEquationElement(element)) return null;
    element = element.closest(MATH_SELECTOR)!;
  }
  if (nativeEditor(instance)) assertLegacyEquationStory(instance, element);
  // Native selection painting may replace the span during the first awaited
  // read. Keep the owned geometry before yielding, without reading stale DOM.
  const geometry = element ? mathBounds(element) : undefined;
  const paintedPageIndex = element?.closest('.superdoc-page')?.getAttribute('data-page-index') ?? null;
  if (hasPendingDocxAnnotations(instance)) await flushDocxAnnotations(instance);
  options.signal?.throwIfAborted();
  editable(instance);
  if (element && nativeEditor(instance)) await waitForNativeStory(instance, element, options.signal);
  options.signal?.throwIfAborted();
  const storyEditor = nativeEditor(instance);
  if (storyEditor?.options.isHeaderOrFooter) await settleLegacyStory(instance, storyEditor, options.signal);
  options.signal?.throwIfAborted();
  const version = editable(instance), editor = nativeEditor(instance);
  const capture = editor ? captureLegacy(instance, editor, version, { ...options, element })
    : await captureWorker(instance, version, { ...options, element }, geometry);
  if (capture && element) Object.assign(held.get(capture)!, { painted: element, paintedPageIndex });
  return capture;
}

export type DocxEquationInlineGeometry = {
  rect: EquationRect;
  /** Only the painted atom is hidden; the native model and layout stay intact. */
  equation: HTMLElement | null;
  fontElement: Element | null;
};

/** The capture owns this address. Selection can move inside the inline input
 * without changing which native atom supplies its geometry. */
export function docxEquationInlineContext(capture: DocxEquationCapture) {
  const data = held.get(capture);
  if (!data) return null;
  try { current(data); } catch { return null; }
  const { instance } = data;
  const host = instance.element;
  if (!(host instanceof HTMLElement) || !host.isConnected) return null;
  let painted = data.painted?.closest<HTMLElement>(MATH_SELECTOR) ?? null;
  // Activating a header/footer can replace its painter before capture ends.
  // Its repeated copies share PM offsets, so keep the originally hit page.
  let pageIndex = data.paintedPageIndex ?? painted?.closest('.superdoc-page')?.getAttribute('data-page-index') ?? null;
  const usable = (element: HTMLElement | null) => !!element && element.isConnected && host.contains(element);
  const geometry = (): DocxEquationInlineGeometry | null => {
    try { current(data); } catch { return null; }
    if (!host.isConnected || instance.element !== host) return null;
    if (data.kind === 'legacy') {
      const presentation = (instance as unknown as CjkHost).activeEditor?.presentationEditor;
      if (!presentation) return null;
      if (!data.node) {
        const rect = presentation.coordsAtPos(data.from);
        if (!rect || rect.height <= 0) return null;
        return { rect, equation: null, fontElement: presentation.getElementAtPos(data.from) };
      }
      if (!usable(painted)) {
        // A repaint can replace an atom without changing the document. Limit
        // recovery to the known page and exact PM address, including story.
        const scope = pageIndex === null ? host : host.querySelector(`.superdoc-page[data-page-index="${CSS.escape(pageIndex)}"]`);
        if (!scope) return null;
        const matches = [...scope.querySelectorAll<HTMLElement>(`.sd-math[data-pm-start="${data.from}"]`)]
          .filter(candidate => {
            const ref = candidate.closest('[data-sd-headerfooter-ref-id]')?.getAttribute('data-sd-headerfooter-ref-id');
            return data.native.options.isHeaderOrFooter ? ref === data.native.options.headerFooterRefId : !ref;
          });
        if (matches.length === 1) painted = matches[0];
        else if (matches.length > 1) {
          const caret = presentation.coordsAtPos(data.from);
          if (!caret) return null;
          painted = matches.find(candidate => {
            const box = mathBounds(candidate);
            return caret.left >= box.left - 2 && caret.left <= box.right + 2
              && caret.top < box.bottom && caret.bottom > box.top;
          }) ?? null;
        } else painted = null;
      }
    } else if (!capture.sourceXml || !usable(painted)) {
      const result = instance.ui.viewport.getRect({ target: data.target });
      if (!result.found || result.rects.length !== 1) return null;
      const rect = result.rects[0];
      if (!capture.sourceXml) {
        return { rect: { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }, equation: null,
          fontElement: host.ownerDocument.elementsFromPoint(rect.left, rect.top + rect.height / 2)
            .find(element => host.contains(element) && element.matches('.superdoc-text-run')) ?? null };
      }
      // Extraction already proved this address is one complete equation.
      // Native selection boxes include typographic advance and can be wider
      // than MathML ink (notably fractions). Reuse the owned atom while its
      // document version is unchanged; only recover it after a repaint.
      painted = docxEquationAtPoint(instance, { x: rect.left + Math.min(1, rect.width / 4), y: rect.top + rect.height / 2 }) as HTMLElement | null;
    }
    if (!usable(painted)) return null;
    pageIndex ??= painted!.closest('.superdoc-page')?.getAttribute('data-page-index') ?? null;
    const rect = mathBounds(painted!);
    return rect.width > 0 && rect.height > 0 ? { rect, equation: painted, fontElement: painted!.querySelector('math') ?? painted } : null;
  };
  return { instance, host, geometry };
}

function current(data: LegacyCapture | WorkerCapture) {
  if (data.used || editable(data.instance) !== data.version || data.instance.activeEditor !== data.editor) {
    return fail('stale', 'The document changed. Reopen the equation before applying this draft');
  }
  if (data.kind === 'legacy' && (nativeEditor(data.instance) !== data.native || data.native.state.doc !== data.document
    || storyKey(legacyStory(data.instance)) !== data.storyKey)) return fail('stale', 'The equation story changed');
}
async function commitLegacy(data: LegacyCapture, capture: DocxEquationCapture, xml: string | null): Promise<DocxEquationCapture | null> {
  const editor = data.native;
  if (!editor.isEditable || editor.isDestroyed) return fail('not-editable', 'The equation document is not editable');
  const protection = await editor.doc.protection.get();
  if (protection.editingRestriction.enforced && protection.editingRestriction.mode !== 'none') {
    return fail('not-editable', 'The document editing restriction prevents equation changes');
  }
  current(data);
  const next = xml === null ? null : equationNativeTree(xml);
  const position = editor.state.doc.resolve(data.from);
  for (let depth = position.depth; depth > 0; depth--) {
    const node = position.node(depth);
    if (['contentLocked', 'sdtContentLocked'].includes(String(node.attrs.lockMode))) return fail('not-editable', 'The equation is in a locked content control');
    // Fitting a block through an inline SDT can split its wrapper, even when
    // the native SDT filter sees the old id survive. Keep that structure intact.
    if (next?.placement === 'display' && node.isInline && node.type.name !== 'run') {
      return fail('unsupported', 'A display equation cannot split its enclosing inline content control or field');
    }
    if (node.marks.some(mark => /track(insert|delete)/i.test(mark.type.name))) return fail('unsupported', 'The surrounding tracked revision cannot be replaced safely');
  }
  if (data.node && editor.state.doc.nodeAt(data.from) !== data.node) return fail('stale', 'The equation no longer matches its captured location');
  if (xml === null && !data.node) return null;
  if (next?.xml === capture.sourceXml) return capture;
  const tr = editor.state.tr;
  let tree: NativeEquationXml | undefined;
  if (!next) tr.delete(data.from, data.to);
  else {
    tree = next.tree;
    const type = editor.state.schema.nodes[next.placement === 'inline' ? 'mathInline' : 'mathBlock'];
    if (!type) return fail('unsupported', 'The native equation node is unavailable');
    let paragraphProperties = data.node?.attrs.paragraphProperties ?? null;
    if (!paragraphProperties) for (let depth = position.depth; depth > 0; depth--) {
      if (position.node(depth).type.name === 'paragraph') { paragraphProperties = position.node(depth).attrs.paragraphProperties; break; }
    }
    const attrs = { ...data.node?.attrs, originalXml: next.tree, textContent: next.text,
      ...(next.placement === 'display' ? { justification: next.justification, paragraphProperties } : {}) };
    const node = type.create(attrs);
    if (data.node?.type === type) tr.setNodeMarkup(data.from, undefined, attrs);
    else if (data.node?.type.name === 'mathBlock' && node.isInline) {
      const paragraph = editor.state.schema.nodes.paragraph.create({ paragraphProperties }, node);
      tr.replaceWith(data.from, data.to, paragraph);
    } else tr.replaceRangeWith(data.from, data.to, node);
  }
  if (!tr.docChanged) return fail('native-failed', 'The native equation transaction made no change');
  let inserted = -1;
  if (tree) {
    // Only inspect ranges changed by this transaction, never the document.
    tr.mapping.maps.forEach((map, index) => map.forEach((_oldStart, _oldEnd, from, to) => {
      const rest = tr.mapping.slice(index + 1);
      const first = Math.max(0, rest.map(from, -1)), last = Math.min(tr.doc.content.size, rest.map(to, 1));
      tr.doc.nodesBetween(first, last, (node, pos) => {
        if (isMath(node) && node.attrs.originalXml === tree) { inserted = pos; return false; }
        return inserted < 0;
      });
    }));
    // Attribute-only steps have an empty position map.
    if (inserted < 0 && isMath(tr.doc.nodeAt(data.from)) && tr.doc.nodeAt(data.from)?.attrs.originalXml === tree) inserted = data.from;
    if (inserted < 0) return fail('unsupported', 'The equation does not fit the native insertion context');
    // Use the native Selection registry: the legacy bundle owns its own PM classes.
    const NativeSelection = nativeSelection(editor);
    tr.setSelection(NativeSelection.fromJSON(tr.doc, { type: 'node', anchor: inserted }));
  }
  // Open one history group for Apply, including native appended transactions.
  editor.dispatch(closeHistory(tr));
  if (editor.state.doc === data.document) {
    return fail('native-failed', 'The native editor rejected the equation transaction');
  }
  // The native run normalizer can append steps. Close after those steps, with
  // no document change or history item, so subsequent typing stays separate.
  const boundary = closeHistory(editor.state.tr).setMeta('addToHistory', false);
  data.used = true;
  if (!next) { editor.dispatch(boundary); return null; }
  const selected = selectedNative(editor);
  if (selected && selected.node.attrs.originalXml === tree) inserted = selected.from;
  let node = editor.state.doc.nodeAt(inserted);
  if (!isMath(node) || node.attrs.originalXml !== tree) {
    // Native run normalization can move a newly inserted inline atom out of
    // its enclosing text run. Resolve within that one paragraph after append.
    const local = editor.state.doc.resolve(Math.min(inserted, editor.state.doc.content.size));
    for (let depth = local.depth; depth > 0; depth--) {
      if (local.node(depth).type.name !== 'paragraph') continue;
      const start = local.start(depth);
      local.node(depth).descendants((item, offset) => {
        if (isMath(item) && item.attrs.originalXml === tree) { inserted = start + offset; node = item; return false; }
        return !isMath(item);
      });
      break;
    }
  }
  if (!isMath(node) || node.attrs.originalXml !== tree) { editor.dispatch(boundary); return null; }
  boundary.setSelection(nativeSelection(editor).fromJSON(boundary.doc, { type: 'node', anchor: inserted }));
  editor.dispatch(boundary);
  return remember(next.xml, legacyPositionKey(editor, inserted, data.storyKey, false), { ...data, used: false,
    version: editable(data.instance), document: editor.state.doc, node, from: inserted, to: inserted + node.nodeSize });
}
function createdTarget(receipt: Mutation): SelectionTarget | null {
  const spans = receipt.effects?.insertedText;
  if (spans?.length === 1) return structuredClone(spans[0].selectionTarget);
  const blocks = receipt.effects?.insertedBlocks;
  if (blocks?.length === 1) {
    if (blocks[0].insertedText) return structuredClone(blocks[0].insertedText.selectionTarget);
  }
  const result = receipt.effects?.resultText;
  if (result?.segments.length === 1) {
    const segment = result.segments[0];
    return { kind: 'selection', story: result.story,
      start: { kind: 'text', blockId: segment.blockId, offset: segment.range.start },
      end: { kind: 'text', blockId: segment.blockId, offset: segment.range.end } };
  }
  return null;
}
async function commitWorker(data: WorkerCapture, capture: DocxEquationCapture, xml: string | null): Promise<DocxEquationCapture | null> {
  const doc = documentApi(data.editor);
  const selection = await doc.selection.current();
  if (storyKey(targetStory(selection.selectionTarget)) !== data.storyKey) return fail('stale', 'The active equation story changed');
  current(data);
  if (xml === null && !capture.sourceXml) return null;
  const next = xml === null ? null : equationNativeTree(xml);
  if (next?.xml === capture.sourceXml) return capture;
  const options = { changeMode: 'direct' as const, expectedRevision: data.revision };
  let result: Mutation;
  if (!next) result = await doc.delete({ target: data.target, behavior: 'exact' }, options);
  else {
    // This capture is guarded to the same document and story. Its referenced
    // resources already exist in the package; importing an extraction's broad
    // dependency manifest would turn a leaf edit into a cross-package paste.
    const input = { type: 'ooxml' as const, value: next.xml, namespaces: equationNamespaces(next.xml), target: data.target,
      ...(data.extracted ? { sourcePartUri: data.extracted.source.partUri } : {}) };
    result = capture.sourceXml ? await doc.replace(input, options) : await doc.insert(input, options);
  }
  if (!result.success) {
    if (result.failure?.code === 'NO_OP') return capture;
    const stale = ['REVISION_MISMATCH', 'ADDRESS_STALE', 'PRECONDITION_FAILED'].includes(result.failure?.code ?? '');
    const restricted = ['PERMISSION_DENIED', 'LOCK_VIOLATION'].includes(result.failure?.code ?? '');
    const unsupported = ['PRESERVE_ONLY_VIOLATION', 'CAPABILITY_UNSUPPORTED', 'RAW_MODE_REQUIRED', 'INVALID_NESTING',
      'INVALID_PLACEMENT', 'UNSUPPORTED_SOURCE', 'UNSUPPORTED_TEMPLATE_CONTENT'].includes(result.failure?.code ?? '');
    return fail(stale ? 'stale' : restricted ? 'not-editable' : unsupported ? 'unsupported' : 'native-failed',
      result.failure?.message ?? 'The native editor rejected the equation change');
  }
  data.used = true;
  if (!next) return null;
  const target = createdTarget(result);
  if (!target) return null;
  // A successful commit must never be reported as failed just because the
  // engine cannot provide a follow-up address for its newly created block.
  try {
    const extracted = await doc.selection.extractOoxml({ at: target });
    const sourceXml = extractEquationXml(extracted.fragment.xml, extracted.fragment.namespaces);
    return remember(sourceXml, targetKey(target, false), { ...data, used: false, target, extracted,
      version: editable(data.instance), revision: extracted.evaluatedRevision });
  } catch { return null; }
}

/** Apply is one native edit. Local field changes and preview never enter this
 * path. Save/freeze share its barrier and cannot export an in-flight mutation. */
export function commitDocxEquation(capture: DocxEquationCapture, xml: string | null): Promise<DocxEquationCapture | null> {
  const data = held.get(capture);
  if (!data) return Promise.reject(new DocxEquationError('stale', 'This equation capture is no longer available'));
  return runDocxEquationOperation(data.instance, async () => {
    await flushDocxAnnotations(data.instance);
    current(data);
    return data.kind === 'legacy' ? commitLegacy(data, capture, xml) : commitWorker(data, capture, xml);
  });
}

/** Leave the atomic equation at a collapsed text caret. Focusing the native
 * atom itself would let the next character replace the entire formula. */
export function focusDocxEquationBoundary(capture: DocxEquationCapture, edge: 'before' | 'after'): boolean {
  const data = held.get(capture);
  if (!data) return false;
  try {
    current(data);
    if (data.kind === 'legacy') {
      const editor = data.native;
      const position = edge === 'before' ? data.from : data.to;
      const NativeSelection = nativeSelection(editor);
      const resolved = editor.state.doc.resolve(position);
      const selection = resolved.parent.inlineContent
        ? NativeSelection.fromJSON(editor.state.doc, { type: 'text', anchor: position, head: position })
        : NativeSelection.findFrom(resolved, edge === 'before' ? -1 : 1, true);
      if (!selection) return false;
      editor.dispatch(editor.state.tr.setSelection(selection).setMeta('addToHistory', false));
    } else {
      const point = edge === 'before' ? data.target.start : data.target.end;
      const result = data.instance.ui.selection.apply({ ...data.target, start: point, end: point });
      if (!result.ok) return false;
    }
    data.instance.focus({ preventScroll: true, restoreSelection: true });
    return true;
  } catch { return false; }
}
