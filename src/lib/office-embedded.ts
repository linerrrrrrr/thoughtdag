import { decodeBytes, encodeBytes } from './attachment-vault';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';
import { uiScale } from './ui-scale';
import { sameTopicSnapshot } from './topic-snapshot';
import {
  nativeOfficeConversion, OfficeDocumentError, officeSessionStatus, storeOfficeDraft, topicEngineOrigin,
  type NativeOfficeEditor, type OfficeEditorSelection, type OfficeEvent, type OfficeRemoteSession, type OfficeSessionAccess,
} from './office-document-client';

type Events = Record<string, (event: OfficeEvent) => void>;
type Exported = { bytes: Uint8Array<ArrayBuffer>; media?: Record<string, string> };
const failure = (code: string) => new OfficeDocumentError(502, code);

// Moving focus out of the editor would drop its insertion point. Only the
// active local frame can cancel the current drag, over its existing port.
const topicPorts = new WeakMap<Element, MessagePort>();
const readerWidthPorts = new WeakMap<Element, MessagePort>();

/** A width probe cannot change the selection, take focus or save the file. */
export function measureOfficeReaderWidth(root: HTMLElement): Promise<number | undefined> | undefined {
  const frame = root.querySelector('iframe');
  const port = frame && readerWidthPorts.get(frame);
  if (!port) return;
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    const finish = (width?: number) => {
      clearTimeout(timer);
      port1.close();
      resolve(width);
    };
    const timer = setTimeout(finish, 250);
    port1.onmessage = ({ data }) => finish(Number.isFinite(data) && data > 0 ? data : undefined);
    port.postMessage({ type: 'readerWidth', reply: port2 }, [port2]);
  });
}

export function focusTopicEditor(frame?: HTMLIFrameElement | null) {
  if (!frame) return;
  if (document.activeElement !== frame) frame.focus({ preventScroll: true });
  topicPorts.get(frame)?.postMessage({ type: 'topicFocus' });
}

export function leaveTopicView(stage: HTMLElement | null) {
  const frame = stage?.querySelector('iframe');
  const port = frame && topicPorts.get(frame);
  if (!port || !stage?.hasAttribute('data-topic-view')) return false;
  port.postMessage({ type: 'topicInline' });
  return true;
}

export function captureEditorResizeEscape(cancel: () => void) {
  const port = document.activeElement && topicPorts.get(document.activeElement);
  if (!port) return;
  const id = crypto.randomUUID();
  const receive = ({ data }: MessageEvent) => {
    if (data?.type === 'cancelResize' && data.id === id) cancel();
  };
  port.addEventListener('message', receive);
  port.postMessage({ type: 'resize', id });
  return () => {
    port.removeEventListener('message', receive);
    port.postMessage({ type: 'resize', id: null });
  };
}

// All subpaths run clockwise. Their overlap remains interactive when a
// dropdown crosses the edge of the document or extends under another menu.
function topicClipRect(x: number, y: number, width: number, height: number, radius = 0) {
  const r = Math.min(radius, width / 2, height / 2);
  const right = x + width, bottom = y + height;
  return `M${x + r} ${y}H${right - r}Q${right} ${y} ${right} ${y + r}`
    + `V${bottom - r}Q${right} ${bottom} ${right - r} ${bottom}`
    + `H${x + r}Q${x} ${bottom} ${x} ${bottom - r}V${y + r}Q${x} ${y} ${x + r} ${y}Z`;
}

/** View needs room for the native rulers, panels and status bar. Leave
 * canvas controls and the current inspector outside its drawing surface. */
function topicDocumentView(canvas: HTMLElement, workspace: HTMLElement, stage: DOMRect, dock: DOMRect, ui: number) {
  const pane = canvas.getBoundingClientRect();
  const rect = (selector: string) => workspace.querySelector(selector)?.getBoundingClientRect();
  const palette = rect('[data-content-palette]');
  const panel = rect('[data-selection-properties]');
  const mini = rect('.react-flow__minimap');
  const gap = 16 * ui;
  const top = Math.max(pane.top, rect('[data-canvas-header]')?.bottom ?? 0) + gap;
  const left = Math.max(pane.left, palette && palette.height > palette.width ? palette.right : 0) + gap;
  // Its screen position may still refer to the previous column layout.
  const right = pane.right - gap - (panel?.width ? panel.width + gap : 0);
  let bottom = pane.bottom - gap;
  for (const item of [mini, palette]) {
    if (item && item.left < right && item.right > left && item.top - top > 200) bottom = Math.min(bottom, item.top - gap);
  }
  if (right - left < 300 || bottom - top < 136) {
    const tabs = 44 * ui, height = Math.max(1, Math.round((dock.height - tabs) / 2));
    return { x: dock.left - stage.left, y: dock.top + tabs - stage.top, width: dock.width, height, inset: height / ui };
  }
  return { x: left - stage.left, y: top - stage.top, width: right - left, height: bottom - top, inset: 0 };
}

type FrameOptions = { title: string; lang: string; mode: 'edit' | 'view'; fileType: string; media?: Record<string, string>; topicBody?: boolean };
type FrameHost = HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };
const darkAppearance = () => document.documentElement.dataset.theme === 'dark';

// Start the SDK separately from the file conversion. An unused frame has
// no session, capability, file, selection or history. It is consumed once.
function newFrame(origin: string, options: FrameOptions, bytes?: Uint8Array<ArrayBuffer>) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || origin === location.origin) throw failure('invalid-editor-origin');
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  frame.referrerPolicy = 'no-referrer';
  frame.title = options.title;
  frame.src = origin + '/office.html';
  const { port1, port2 } = new MessageChannel();
  const slot = { frame, origin, options, port1, fail: () => frame.remove() };
  frame.onload = () => {
    frame.onload = () => slot.fail();
    // Use the reserved frame's language. Importing the UI language store
    // here would require a browser even when reading a saved office preview.
    const messages = options.lang.startsWith('zh') ? zh : en;
    const groups = options.topicBody ? Object.fromEntries((
      ['font', 'paragraph', 'styles', 'edit', 'math', 'media', 'text', 'pages', 'draw', 'paper',
        'arrange', 'background', 'view', 'theme', 'display'] as const
    ).map(key => [key, messages[`map.tools.${key}`]])) : undefined;
    frame.contentWindow?.postMessage({ type: 'open', ...options, dark: darkAppearance(), groups, buffer: bytes?.buffer }, origin,
      bytes ? [bytes.buffer, port2] : [port2]);
  };
  return slot;
}

let spare: ReturnType<typeof newFrame> | undefined;
let discovering: Promise<void> | undefined;
let expiry: ReturnType<typeof setTimeout>;
function dropSpare() {
  clearTimeout(expiry);
  spare?.port1.close();
  spare?.frame.remove();
  spare = undefined;
}

function reserveTopicFrame(origin: string, lang: string) {
  if (typeof (document.body as FrameHost).moveBefore !== 'function') return;
  if (spare?.origin === origin && spare.options.lang === lang && spare.frame.isConnected) return;
  dropSpare();
  const slot = newFrame(origin, { title: 'topic.docx', lang, fileType: 'docx', mode: 'edit', topicBody: true, media: {} });
  spare = slot;
  slot.fail = () => { if (spare === slot) dropSpare(); };
  slot.frame.inert = true;
  slot.frame.style.cssText = 'position:fixed;left:0;top:0;width:860px;height:580px;visibility:hidden;pointer-events:none';
  document.body.append(slot.frame);
  expiry = setTimeout(dropSpare, 30000);
}

export function warmTopicEditor(lang: string) {
  if (spare?.options.lang === lang || discovering || !document.body || document.hidden ||
      typeof (document.body as FrameHost).moveBefore !== 'function') return;
  const before = spare;
  discovering = topicEngineOrigin().then(origin => {
    if (origin && before === spare) reserveTopicFrame(origin, lang);
  }).catch(() => {}).finally(() => { discovering = undefined; });
}

// The third-party SDK never runs in the application origin and never receives
// a session capability, filesystem path or a URL for fetching the document.
function createFrame(origin: string, mount: HTMLElement, bytes: Uint8Array<ArrayBuffer>, options: FrameOptions, events: Events) {
  const prepared = options.topicBody && spare?.origin === origin && spare.options.lang === options.lang
    && spare.frame.isConnected ? spare : undefined;
  if (prepared) { clearTimeout(expiry); spare = undefined; }
  const slot = prepared ?? newFrame(origin, options, bytes);
  const { frame, port1 } = slot;
  const topic = options.topicBody ? mount.closest<HTMLElement>('[data-mindmap-topic]') : null;
  const page = topic && mount.closest<HTMLElement>('.topic-editor-page');
  const scroll = page?.querySelector<HTMLElement>('.topic-scroll');
  const host = mount.parentElement!;
  const canvas = topic?.closest<HTMLElement>('.react-flow');
  const viewport = topic?.closest('.react-flow__viewport');
  const workspace = canvas?.closest<HTMLElement>('[data-canvas-workspace]');
  const stage = workspace?.querySelector<HTMLElement>(':scope > [data-topic-office-stage]');
  const clipHost = stage ?? host;
  let area: HTMLElement | null = null;
  let menus: number[][] = [];
  let viewing = false;
  let lastGeometry = '';
  let lastClip = '';
  // The native frame spans the document and its ribbon. Only these areas
  // and open native menus may paint or intercept clicks on the graph.
  const sync = () => {
    if (!topic || !page || !canvas || !topic.offsetWidth || page.hidden) return;
    const rect = topic.getBoundingClientRect();
    const sheet = page.getBoundingClientRect();
    const style = getComputedStyle(topic);
    const zoom = Math.round(10000 * rect.width / (parseFloat(style.width) || topic.offsetWidth)) / 10000;
    if (!zoom) return;
    const dark = darkAppearance();
    const bounds = stage?.getBoundingClientRect();
    const dock = area?.getBoundingClientRect();
    const ui = bounds ? uiScale() : 1;
    const ribbon = bounds ? (dock?.width ?? 0) / ui :
      Math.min(640, Math.max(576, Math.round(rect.width)), Math.max(300, canvas.clientWidth - 32));
    // Grow the backing store in steps for large topics. The visible clip,
    // line width, scroll range and hit targets still follow every pixel.
    const minWidth = bounds ? 860 : Math.min(860, canvas.clientWidth);
    const width = minWidth + Math.max(0, Math.ceil((rect.width + 56 - minWidth) / 128)) * 128;
    const ribbonHeight = bounds ? (dock?.height ?? 0) / ui : 112;
    const top = bounds ? sheet.top - bounds.top : Math.round(sheet.top - rect.top) + ribbonHeight + 10;
    const offset = scroll?.clientHeight ? scroll.scrollTop : 0;
    const height = 580 + Math.max(0, Math.ceil(((bounds ? 0 : top) + sheet.height + 160 - 580) / 128)) * 128;
    const paperLeft = bounds ? rect.left + (rect.width - width) / 2 - bounds.left : 0;
    const dockLeft = dock && bounds ? dock.left - bounds.left : (width - ribbon) / 2;
    const dockTop = dock && bounds ? dock.top - bounds.top : 0;
    const edge = Math.max(3, Math.min(7, 3 * zoom));
    const radius = parseFloat(style.getPropertyValue('--radius-panel')) || 12;
    const controls = area && getComputedStyle(area).fontSize;
    const palette = Object.fromEntries(['card', 'line', 'ink', 'ink-muted', 'wash', 'accent']
      .map(key => [key, style.getPropertyValue('--color-' + key).trim()]));
    const pane = canvas.getBoundingClientRect();
    const x0 = bounds ? Math.max(pane.left, rect.left + edge) - bounds.left : (width - rect.width) / 2 + edge;
    const x1 = bounds ? Math.min(pane.right, rect.right - edge - (scroll?.offsetWidth ?? 0)) - bounds.left : width - x0;
    const y0 = bounds ? Math.max(pane.top - bounds.top, top + 2) : top + 2;
    const y1 = bounds ? Math.min(pane.bottom, sheet.bottom) - bounds.top : top + sheet.height;
    // Cut the local quick-insert menu out of the paper. Reverse only the
    // intersection, so the rest of the graph remains click-through.
    const documentView = viewing && dock && workspace && bounds ? topicDocumentView(canvas, workspace, bounds, dock, ui) : undefined;
    const quick = !documentView && bounds && page.querySelector('[data-topic-insert-menu]')?.getBoundingClientRect();
    let cutout = '';
    if (quick) {
      const left = Math.max(x0, quick.left - bounds.left), right = Math.min(x1, quick.right - bounds.left);
      const top = Math.max(y0, quick.top - bounds.top), bottom = Math.min(y1, quick.bottom - bounds.top);
      if (right > left && bottom > top) cutout = `M${left} ${top}V${bottom}H${right}V${top}Z`;
    }
    const paths = (ribbon && ribbonHeight ? topicClipRect(dockLeft, dockTop, ribbon * ui, ribbonHeight * ui, bounds ? 0 : radius) : '')
      + (documentView ? topicClipRect(documentView.x, documentView.y, documentView.width, documentView.height, radius)
        : x1 > x0 && y1 > y0 ? topicClipRect(x0, y0, x1 - x0, y1 - y0) : '')
      + cutout + menus.map(([x, y, w, h]) => topicClipRect(x, y, w, h, 5)).join('');
    const editor = page.parentElement!;
    if (lastClip !== paths) {
      clipHost.style.clipPath = paths ? `path("${paths}")` : 'inset(100%)';
      lastClip = paths;
    }
    // Keep native controls at interface scale and let the document engine
    // zoom its own text. The stored page size is independent of the camera.
    const screen = { type: 'topicViewport', documentView, top, offset: Math.round(offset * zoom), frameWidth: width, pageWidth: topic.offsetWidth,
      zoom, ribbon, dark, paper: style.backgroundColor, height, palette, controls, radius, ribbonHeight, ui, dockLeft, dockTop, paperLeft };
    const geometry = JSON.stringify(screen);
    if (geometry === lastGeometry) return;
    lastGeometry = geometry;
    editor.style.setProperty('--topic-ui', String(1 / zoom));
    editor.style.setProperty('--topic-scroll', offset + 'px');
    if (!bounds) {
      const doneTop = (rect.top - editor.getBoundingClientRect().top - ribbonHeight - 6) / zoom;
      editor.style.setProperty('--topic-done-top', doneTop + 'px');
      editor.style.setProperty('--topic-done-right', (ribbon / 2 - 10) / zoom + 'px');
      host.style.top = -top / zoom + 'px';
      host.style.width = width + 'px';
      host.style.height = height + 'px';
    }
    port1.postMessage(screen);
  };
  const measure = topic && new ResizeObserver(sync);
  const watchDock = () => {
    const next = workspace?.querySelector<HTMLElement>('[data-topic-command-area]') ?? null;
    if (next !== area) {
      if (area) measure?.unobserve(area);
      area = next;
      if (area) measure?.observe(area);
    }
    sync();
  };
  const columns = workspace && new MutationObserver(watchDock);
  const camera = viewport && new MutationObserver(sync);
  // A topic sends the theme with its measured palette. Standalone documents
  // also follow the app when the browser forces a different media preference.
  const theme = new MutationObserver(topic ? sync : () => {
    port1.postMessage({ type: 'theme', dark: darkAppearance() });
  });
  let pending: { id: string; resolve: (result: Exported) => void; reject: (err: Error) => void } | undefined;
  let selection: { id: string; resolve: (result: OfficeEditorSelection) => void; reject: (err: Error) => void } | undefined;
  let selectionTimer: ReturnType<typeof setTimeout>;
  let timer: ReturnType<typeof setTimeout>;
  let destroyed = false;
  const fail = (code: string) => {
    clearTimeout(timer);
    const err = failure(code);
    clearTimeout(selectionTimer);
    selection?.reject(err);
    selection = undefined;
    pending?.reject(err);
    pending = undefined;
    events.onError?.({ data: err });
  };
  port1.onmessage = ({ data }) => {
    if (!data || destroyed) return;
    switch (data.type) {
      case 'ready':
        if (data.resizeEscape) topicPorts.set(frame, port1);
        if (data.readerWidth) readerWidthPorts.set(frame, port1);
        events.onDocumentReady?.({});
        break;
      case 'changed': events.onDocumentStateChange?.({ data: true }); break;
      case 'readingSelection':
        if (!topic && typeof data.text === 'string' && data.text.length <= 65536 &&
          Number.isSafeInteger(data.ms) && data.ms >= 0 && data.ms <= 30000) {
          events.onReadingSelection?.({ data: { text: data.text, ms: data.ms } });
        }
        break;
      case 'readingCancelled':
      case 'readingFinished':
        if (!topic) events.onReadingEnd?.({ data: data.type === 'readingCancelled' });
        break;
      case 'topicCaret':
        if (Number.isFinite(data.top) && Number.isFinite(data.left)) events.onTopicCaret?.({ data: { top: data.top, left: data.left } });
        break;
      case 'topicHeight': events.onTopicHeight?.({ data: data.height }); break;
      case 'topicWheel': events.onTopicWheel?.({ data: data.delta }); break;
      case 'topicView':
        if (topic && stage && typeof data.active === 'boolean') {
          viewing = data.active;
          stage.toggleAttribute('data-topic-view', viewing);
          sync();
        }
        break;
      case 'topicMenus':
        if (topic && Array.isArray(data.rects)) {
          menus = data.rects.slice(0, 24).filter((rect: unknown) =>
            Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite) && rect[2] > 0 && rect[3] > 0);
          page?.toggleAttribute('data-office-menu', menus.length > 0);
          stage?.toggleAttribute('data-office-menu', menus.length > 0);
          sync();
        }
        break;
      case 'topicPointer': events.onTopicPointer?.({}); break;
      case 'topicInserted': events.onTopicInserted?.({}); break;
      case 'topicCancel': events.onTopicCancel?.({}); break;
      case 'topicActionFailed': events.onTopicActionFailed?.({}); break;
      case 'save': events.onRequestSave?.({}); break;
      case 'close': events.onRequestClose?.({}); break;
      case 'busy':
        if (!pending || pending.id !== data.id) return;
        clearTimeout(timer);
        pending.reject(failure('editor-busy'));
        pending = undefined;
        break;
      case 'error': fail('embedded-engine-failure'); break;
      case 'selection':
        if (!selection || selection.id !== data.id) return;
        clearTimeout(selectionTimer);
        if (typeof data.value?.text === 'string') selection.resolve(data.value);
        else selection.reject(failure('selection-changed'));
        selection = undefined;
        break;
      case 'result':
        if (!pending || pending.id !== data.id) return;
        if (!(data.buffer instanceof ArrayBuffer) || !data.buffer.byteLength
          || data.buffer.byteLength > 64 * 1024 * 1024) return fail('invalid-engine-output');
        clearTimeout(timer);
        pending.resolve({ bytes: new Uint8Array(data.buffer), media: data.media });
        pending = undefined;
    }
  };
  slot.fail = () => fail('embedded-navigation');
  if (prepared) {
    (clipHost as FrameHost).moveBefore!(frame, stage ? null : mount);
    // Keep the mount as the session token when projecting to a separate stage.
    if (!stage) mount.remove();
    frame.inert = false;
    frame.removeAttribute('style');
    port1.postMessage({ type: 'topicSource', buffer: bytes.buffer, media: options.media }, [bytes.buffer]);
  } else if (stage) stage.append(frame);
  else mount.replaceWith(frame);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (topic) {
    frame.focus({ preventScroll: true });
    measure?.observe(topic);
    if (page) measure?.observe(page);
    scroll?.addEventListener('scroll', sync);
    if (canvas) measure?.observe(canvas);
    if (viewport) camera?.observe(viewport, { attributeFilter: ['style'] });
    const node = topic.closest('.react-flow__node');
    if (stage && workspace) {
      if (node) camera?.observe(node, { attributeFilter: ['style'] });
      columns?.observe(workspace, { childList: true });
      if (page) columns?.observe(page, { childList: true });
      measure?.observe(stage);
      watchDock();
    }
    theme.observe(topic, { attributes: true, attributeFilter: ['data-topic-filled', 'style'] });
    sync();
  }
  return {
    topicAction(action: string, image?: string) {
      if (destroyed || !options.topicBody) return;
      if (document.activeElement !== frame) frame.focus({ preventScroll: true });
      port1.postMessage({ type: 'topicAction', action, image });
    },
    selection(before?: OfficeEditorSelection, text?: string, target?: Pick<OfficeEditorSelection, 'page' | 'sheet' | 'range'>, paragraph?: number) {
      return new Promise<OfficeEditorSelection>((resolve, reject) => {
        if (selection || destroyed) return reject(failure('editor-unavailable'));
        const id = crypto.randomUUID();
        selection = { id, resolve, reject };
        selectionTimer = setTimeout(() => {
          selection = undefined;
          reject(failure('selection-timeout'));
        }, 8_000);
        port1.postMessage({ type: paragraph !== undefined ? 'paragraph' : target ? 'navigate' : before ? 'replace' : 'selection',
          id, before, text, target, paragraph });
      });
    },
    export(format: string, purpose: 'reading' | 'commit' = 'commit') {
      return new Promise<Exported>((resolve, reject) => {
        if (pending || destroyed) return reject(failure('editor-unavailable'));
        const id = crypto.randomUUID();
        pending = { id, resolve, reject };
        timer = setTimeout(() => fail('embedded-export-timeout'), 45_000);
        port1.postMessage({ type: 'export', format, purpose, id });
      });
    },
    destroyEditor() {
      destroyed = true;
      measure?.disconnect();
      scroll?.removeEventListener('scroll', sync);
      camera?.disconnect();
      columns?.disconnect();
      if (stage) {
        stage.style.removeProperty('clip-path');
        stage.removeAttribute('data-office-menu');
        stage.removeAttribute('data-topic-view');
      }
      theme.disconnect();
      topicPorts.delete(frame);
      readerWidthPorts.delete(frame);
      clearTimeout(timer);
      clearTimeout(selectionTimer);
      selection?.reject(failure('editor-closed'));
      selection = undefined;
      pending?.reject(failure('editor-closed'));
      pending = undefined;
      port1.close();
      frame.remove();
    },
  };
}

async function hashBytes(bytes: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function createEmbeddedEditor(mount: HTMLElement, remote: OfficeRemoteSession, events: Events, topicBody = false): Promise<NativeOfficeEditor> {
  let revision = remote.draftRevision;
  if (topicBody) reserveTopicFrame(remote.embeddedOrigin!, remote.config.editorConfig.lang ?? 'en');
  const native = await nativeOfficeConversion(remote, { action: 'open', revision });
  const bytes = decodeBytes(native.content);
  if (!mount.isConnected) throw failure('editor-closed');
  const config = remote.config;
  let epoch = 0, written = 0;
  let uncertain: { hash: string; epoch: number } | undefined;
  let queue = Promise.resolve(revision);
  let revoked = false;
  type Projection = Exported & { docx: string; pdf: Uint8Array<ArrayBuffer> };
  let projection: { epoch: number; controller: AbortController; promise: Promise<Projection | undefined> } | undefined;
  function invalidate() {
    projection?.controller.abort();
    projection = undefined;
  }
  const frame = createFrame(remote.embeddedOrigin!, mount, bytes, {
    mode: config.editorConfig.mode, lang: config.editorConfig.lang ?? 'en', title: config.document.title,
    fileType: config.document.fileType, media: native.media, topicBody,
  }, {
    ...events,
    onDocumentStateChange(event) { epoch++; invalidate(); events.onDocumentStateChange(event); },
  });
  // Only the short synchronous engine snapshot blocks a competing export.
  // Conversion runs separately and can never write a revision by itself.
  let capturing: Promise<Exported> | undefined;
  const prepare = async (target: number, signal: AbortSignal) => {
    if (!topicBody || revoked || target === written || capturing) return;
    const result = await (capturing = frame.export('docx', 'reading')).finally(() => { capturing = undefined; });
    if (revoked || target !== epoch || result.bytes.length > 4 * 1024 * 1024
      || Object.values(result.media ?? {}).reduce((n, value) => n + value.length, 0) > 8 * 1024 * 1024) return;
    const binary = encodeBytes(result.bytes);
    const output = await nativeOfficeConversion(remote, { action: 'export', revision,
      binary, media: result.media, topicPreview: true }, signal);
    if (revoked || target !== epoch || !output.preview) return;
    return { ...result, docx: output.content, pdf: decodeBytes(output.preview) };
  };
  const exportDocument = async (purpose: 'reading' | 'commit' = 'commit') => {
    if (capturing) await capturing.catch(() => {});
    const result = await frame.export(config.document.fileType, purpose);
    if (revoked) throw failure('editor-closed');
    const candidate = projection;
    if (candidate?.epoch === epoch && purpose === 'commit') {
      const cached = await candidate.promise;
      // Even edits that didn't emit a modification event must invalidate
      // the projection. Compare the actual final bytes and embedded media.
      if (cached && candidate.epoch === epoch && sameTopicSnapshot(cached.bytes, result.bytes) &&
        Object.keys(cached.media ?? {}).length === Object.keys(result.media ?? {}).length &&
        Object.entries(result.media ?? {}).every(([key, value]) => cached.media?.[key] === value)) {
        return decodeBytes(cached.docx);
      }
    }
    const converted = await nativeOfficeConversion(remote, {
      action: 'export', revision, binary: encodeBytes(result.bytes), media: result.media,
    });
    return decodeBytes(converted.content);
  };
  // An aborted response can leave an already durable revision on disk.
  // Advance our write precondition only for bytes we actually produced.
  const reconcile = async () => {
    if (!uncertain) return;
    const status = await officeSessionStatus(remote);
    if (status.draftRevision === uncertain.hash) {
      revision = uncertain.hash;
      written = uncertain.epoch;
    }
    uncertain = undefined;
  };
  return {
    ...(topicBody && { topicAction: frame.topicAction,
      prepareTopicSave() {
        if (!projection) {
          const controller = new AbortController();
          projection = { epoch, controller, promise: prepare(epoch, controller.signal).catch(() => undefined) };
        }
        return projection.promise;
      },
    }),
    async navigate(target: Pick<OfficeEditorSelection, 'page' | 'sheet' | 'range'>) {
      await frame.selection(undefined, undefined, target);
    },
    getSelection: () => frame.selection(),
    ...(config.editorConfig.mode === 'edit' && {
      ...(config.document.fileType === 'docx' && !topicBody && {
        async replaceParagraph(paragraph: number, before: string, after: string) {
          if (revoked) throw failure('editor-closed');
          await frame.selection({ text: before }, after, undefined, paragraph);
        },
      }),
      async replaceSelection(before: OfficeEditorSelection, text: string) {
        if (revoked || !before?.anchor) throw failure('selection-changed');
        await frame.selection(before, text);
      },
    }),
    destroyEditor() { revoked = true; invalidate(); frame.destroyEditor(); },
    denyEditingRights() { revoked = true; invalidate(); frame.destroyEditor(); },
    requestClose() { events.onRequestClose({}); },
    exportLocalCopy() {
      const copy = async () => {
        if (revoked || config.editorConfig.mode !== 'edit') throw failure('editor-closed');
        return encodeBytes(await exportDocument());
      };
      return queue = queue.then(copy, copy);
    },
    flushDraft(purpose) {
      const flush = async () => {
        if (revoked || config.editorConfig.mode !== 'edit') throw failure('editor-closed');
        await reconcile();
        if (written === epoch) return revision;
        const target = epoch;
        const document = await exportDocument(purpose);
        const hash = await hashBytes(document);
        if (revoked) throw failure('editor-closed');
        uncertain = { hash, epoch: target };
        try {
          const stored = await storeOfficeDraft(remote, encodeBytes(document), revision);
          if (stored !== hash) throw failure('invalid-draft-revision');
          revision = stored;
          uncertain = undefined;
        } catch (error) {
          await reconcile();
          if (written !== target) throw error;
        }
        written = target;
        return revision;
      };
      return queue = queue.then(flush, flush);
    },
  };
}

// The local converter is serial. Drop stale queued page requests before
// sending them so a large canvas cannot fill the conversion queue with previews.
let previousPreview = Promise.resolve();
export function embeddedOfficePreview(access: OfficeSessionAccess, revision: string, signal: AbortSignal) {
  const task = previousPreview.then(async () => {
    signal.throwIfAborted();
    const output = await nativeOfficeConversion(access, { action: 'pdf', revision }, signal);
    return decodeBytes(output.content);
  });
  previousPreview = task.then(() => {}, () => {});
  return task;
}
