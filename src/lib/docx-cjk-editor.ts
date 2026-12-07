import { SuperDoc as CjkEditor } from 'superdoc-legacy';
import { createSuperDocUI, type SelectionCapture as CjkSelection } from 'superdoc-legacy/ui';
import cjkStyles from 'superdoc-legacy/style.layered.css?inline';
import type { SuperDoc } from 'superdoc';
import type { DocumentVersion, SelectionTarget } from 'superdoc/ui';
import { activeCjkStory, cjkParagraphAdapter, cjkParagraphProperties } from './docx-cjk-paragraph';
import { docxParagraphAdapters } from './docx-paragraph';

type EditorOptions = ConstructorParameters<typeof SuperDoc>[0];
type CjkOptions = ConstructorParameters<typeof CjkEditor>[0];
type EditorUpdate = Parameters<NonNullable<CjkOptions['onEditorUpdate']>>[0];
type EditorDocument = NonNullable<CjkEditor['activeEditor']>['state']['doc'];

let stylesheet: HTMLStyleElement | undefined;

/** V1 and V2 have different native styles. Keep the alternate renderer's
 * rules inside its mount when both renderers are open on the same canvas. */
function attachStyles(element: HTMLElement) {
  element.classList.add('docx-cjk-editor');
  if (stylesheet?.isConnected) return;
  stylesheet = element.ownerDocument.createElement('style');
  stylesheet.textContent = `@scope (.docx-cjk-editor) { ${cjkStyles.replaceAll(':root', ':scope')} }`;
  element.ownerDocument.head.append(stylesheet);
}

function sameDocument(a: EditorDocument, b: EditorDocument): boolean {
  if (a === b) return true;
  // The native layout cache advances this revision even when Undo restores
  // the entire block. Keep tracking changes to every authored attribute.
  const attrs = a.attrs.sdBlockRev === b.attrs.sdBlockRev ? b.attrs : { ...b.attrs, sdBlockRev: a.attrs.sdBlockRev };
  if (!a.hasMarkup(b.type, attrs, b.marks) || a.text !== b.text || a.childCount !== b.childCount) return false;
  for (let index = 0; index < a.childCount; index++) {
    if (!sameDocument(a.child(index), b.child(index))) return false;
  }
  return true;
}

function docxDocumentState(host: CjkEditor, documentUI: ReturnType<typeof createSuperDocUI>['document']) {
  const current = new Map<string, EditorDocument>();
  const saved = new Map<string, EditorDocument>();
  const changes = new Set<() => void>();
  let version = 0;
  let dirty = false;
  let snapshot: ReturnType<typeof documentUI.getSnapshot> & { dirty: boolean } = { ...documentUI.getSnapshot(), dirty };
  const observeChanges = (listener: () => void) => {
    changes.add(listener);
    return () => { changes.delete(listener); };
  };
  const publish = () => {
    snapshot = { ...documentUI.getSnapshot(), dirty };
    changes.forEach(listener => listener());
  };
  const stopMode = documentUI.observe(publish);
  const getVersion = () => `${host.superdocId}:${version}` as DocumentVersion;
  const markClean = (expected?: DocumentVersion) => {
    if (expected && getVersion() !== expected) return { ok: false as const };
    for (const [story, doc] of current) saved.set(story, doc);
    if (dirty) {
      dirty = false;
      publish();
    }
    return { ok: true as const };
  };
  if (host.activeEditor) current.set('body', host.activeEditor.state.doc);
  markClean();
  const updated = ({ editor, sourceEditor, surface, headerId }: EditorUpdate) => {
    const source = sourceEditor ?? editor;
    if (!source) return;
    const doc = source.state.doc;
    const story = surface === 'body' ? surface : `${surface}:${headerId ?? ''}`;
    const previous = current.get(story);
    if (previous && sameDocument(previous, doc)) return;
    current.set(story, doc);
    version++;
    dirty = [...current].some(([view, document]) => {
      const baseline = saved.get(view);
      return !baseline || !sameDocument(baseline, document);
    });
    publish();
  };
  return {
    updated,
    dispose: stopMode,
    handle: {
      ...documentUI,
      getSnapshot: () => snapshot,
      getVersion,
      markClean,
      onChange: observeChanges,
      observe(listener: (value: typeof snapshot) => void) {
        listener(snapshot);
        return observeChanges(() => listener(snapshot));
      },
    },
  };
}

function selectionSegments(target: SelectionTarget): CjkSelection['target'] {
  const { start, end, story } = target;
  if (start.kind !== 'text' || end.kind !== 'text') return null;
  const first = { blockId: start.blockId, range: { start: start.offset, end: start.offset } };
  const last = { blockId: end.blockId, range: { start: end.offset, end: end.offset } };
  const segments = start.blockId === end.blockId
    ? [{ ...first, range: { start: Math.min(start.offset, end.offset), end: Math.max(start.offset, end.offset) } }]
    : [first, last];
  // Body is the default story for the V1 selection controller.
  return { segments, ...(story?.storyType !== 'body' ? { story } : {}) } as CjkSelection['target'];
}

function stableSnapshot<T, S>(handle: { getSnapshot(): T; observe(listener: (value: T) => void): () => void }, project: (value: T) => S) {
  let snapshot = project(handle.getSnapshot());
  return {
    ...handle,
    getSnapshot: () => snapshot,
    observe(listener: (value: S) => void) {
      return handle.observe(value => {
        snapshot = project(value);
        listener(snapshot);
      });
    },
  };
}

async function hasLocalFont(family: string) {
  try {
    await new FontFace('docx-local-font', `local(${JSON.stringify(family)})`).load();
    return true;
  } catch {
    return false;
  }
}

function connectCjkEditor(host: CjkEditor) {
  const nativeUI = createSuperDocUI({ superdoc: host });
  const documentState = docxDocumentState(host, nativeUI.document);
  host.on('editor-update', documentState.updated);
  const instance = host as unknown as SuperDoc;
  const paragraphAdapter = cjkParagraphAdapter(host);
  docxParagraphAdapters.set(instance, paragraphAdapter);

  const apply = (target: SelectionTarget) => {
    const segments = selectionSegments(target);
    const result = nativeUI.selection.restore({ ...nativeUI.selection.getSnapshot(), quotedText: '', target: segments });
    return { ok: result.success };
  };
  const readStyle = () => {
    const state = activeCjkStory(host)?.state;
    const catalog = paragraphAdapter.styleCatalog();
    const fallback = catalog.defaults.paragraphStyleId ?? undefined;
    const paragraphStyle = (node: EditorDocument) => cjkParagraphProperties(node)?.styleId ?? fallback;
    const ids = new Set<string | undefined>();
    if (state?.selection.empty) ids.add(paragraphStyle(state.selection.$from.parent));
    else if (state) {
      state.doc.nodesBetween(state.selection.from, state.selection.to, node => {
        if (node.type.name !== 'paragraph') return;
        ids.add(paragraphStyle(node));
        return false;
      });
    }
    const mixed = ids.size > 1;
    const id = mixed ? null : ids.values().next().value ?? fallback ?? null;
    return {
      activeParagraphStyleId: id,
      activeParagraphStyleName: catalog.styles.find(style => style.id === id)?.name ?? null,
      mixedSelection: mixed,
    };
  };
  let styles = readStyle();
  const styleListeners = new Set<(value: typeof styles) => void>();
  const stopStyle = nativeUI.toolbar.observe(() => {
    const next = readStyle();
    if (next.activeParagraphStyleId === styles.activeParagraphStyleId && next.mixedSelection === styles.mixedSelection) return;
    styles = next;
    styleListeners.forEach(listener => listener(styles));
  });
  const toolbar = stableSnapshot(nativeUI.toolbar, snapshot => ({
    context: host.config.documentMode,
    copyFormatActive: snapshot.commands['copy-format']?.active ?? false,
    commands: Object.fromEntries(Object.entries(snapshot.commands).map(([id, state]) =>
      [id, state && { ...state, enabled: !state.disabled }])),
  }));
  const ui = {
    ...nativeUI,
    toolbar,
    fonts: stableSnapshot(nativeUI.fonts, value => value),
    document: documentState.handle,
    formatPainter: { cancel: () => host.activeEditor?.commands.cancelCopyFormat() },
    selection: { ...nativeUI.selection, apply, applyAndWait: async (target: SelectionTarget) => apply(target) },
    viewport: {
      ...nativeUI.viewport,
      getRect(input: Parameters<typeof nativeUI.viewport.getRect>[0]) {
        const hit = nativeUI.viewport.getRect(input);
        return hit.success ? { ...hit, found: true } : { ...hit, found: false };
      },
      async positionAt(input: Parameters<typeof nativeUI.viewport.positionAt>[0] & { signal?: AbortSignal }) {
        const hit = input.signal?.aborted ? null : nativeUI.viewport.positionAt(input);
        return hit ? { ...hit, status: 'resolved' as const } : { status: 'not-found' as const };
      },
    },
    commands: {
      ...nativeUI.commands,
      async executeAsync(id: string, payload?: unknown) {
        return await nativeUI.commands.get(id)?.execute(payload) ?? false;
      },
    },
    styles: {
      getSnapshot: () => styles,
      observe(listener: (value: typeof styles) => void) {
        listener(styles);
        styleListeners.add(listener);
        return () => { styleListeners.delete(listener); };
      },
    },
  };

  // Keep the legacy bindings on this private instance. The rest of the app
  // uses the shared native DOCX session contract for either renderer.
  const destroy = host.destroy.bind(host);
  host.destroy = () => {
    host.off('editor-update', documentState.updated);
    docxParagraphAdapters.delete(instance);
    documentState.dispose();
    stopStyle();
    nativeUI.destroy();
    destroy();
  };
  Object.defineProperty(host, 'ui', { value: ui });
  return instance;
}

export function openDocxCjkEditor(element: HTMLElement, options: EditorOptions) {
  attachStyles(element);
  const { onReady, onContentError, onException, onViewportChange, onZoomChange, onFontsChanged } = options;
  const localFonts = new Map<string, Promise<boolean>>();
  let latestFontReport = 0;
  const native = new CjkEditor({
    selector: element,
    document: options.document as File,
    contained: true,
    useLayoutEngine: true,
    documentMode: options.documentMode,
    viewOptions: { layout: 'print' },
    zoom: { mode: 'manual', initial: options.zoom?.initial },
    modules: { comments: false },
    telemetry: { enabled: false },
    onFontsChanged: async payload => {
      if (!onFontsChanged) return;
      const report = ++latestFontReport;
      const missingFonts = await Promise.all(payload.missingFonts.map(async family => {
        // V1 can list a local system family as missing when no bundled face
        // was loaded. Check the requested family without changing layout.
        const faces = payload.resolutions.filter(item => item.logicalFamily === family && item.missing);
        if (!faces.length || faces.some(item => item.reason !== 'as_requested' || item.loadStatus !== 'fallback_used')) return family;
        const found = localFonts.get(family) ?? hasLocalFont(family);
        localFonts.set(family, found);
        return await found ? undefined : family;
      }));
      if (report === latestFontReport) onFontsChanged({ ...payload, missingFonts: missingFonts.filter(family => family !== undefined) });
    },
    onViewportChange: onViewportChange as CjkOptions['onViewportChange'],
    onZoomChange: onZoomChange as CjkOptions['onZoomChange'],
    onContentError: onContentError as CjkOptions['onContentError'],
    onException: onException as CjkOptions['onException'],
    onReady: ({ superdoc }) => onReady?.({ superdoc: connectCjkEditor(superdoc) } as Parameters<NonNullable<EditorOptions['onReady']>>[0]),
  });
  return native as unknown as SuperDoc;
}
