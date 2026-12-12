import { decodeBytes, encodeBytes } from './attachment-vault';
import {
  nativeOfficeConversion, officeDocumentSnapshot, OfficeDocumentError, officeSessionStatus, storeOfficeDraft,
  type NativeOfficeEditor, type OfficeEditorSelection, type OfficeEvent, type OfficeRemoteSession, type OfficeSessionAccess,
} from './office-document-client';

type Events = Record<string, (event: OfficeEvent) => void>;
type Exported = { bytes: Uint8Array<ArrayBuffer>; media?: Record<string, string> };
const failure = (code: string) => new OfficeDocumentError(502, code);

// The third-party SDK never runs in the application origin and never receives
// a session capability, filesystem path or a URL for fetching the document.
function createFrame(origin: string, mount: HTMLElement | null, bytes: Uint8Array<ArrayBuffer>,
  options: { title: string; lang: string; mode: 'edit' | 'view'; fileType?: string; media?: Record<string, string> }, events: Events) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || origin === location.origin) throw failure('invalid-editor-origin');
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  frame.referrerPolicy = 'no-referrer';
  frame.title = options.title;
  frame.src = origin + '/office.html';
  const { port1, port2 } = new MessageChannel();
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
      case 'ready': events.onDocumentReady?.({}); break;
      case 'changed': events.onDocumentStateChange?.({ data: true }); break;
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
  frame.onload = () => {
    frame.onload = () => fail('embedded-navigation');
    frame.contentWindow?.postMessage({ type: 'open', ...options, buffer: bytes.buffer }, origin, [bytes.buffer, port2]);
  };
  if (mount) mount.replaceWith(frame);
  else {
    frame.style.cssText = 'position:fixed;left:-2000px;top:0;width:1024px;height:800px;visibility:hidden;pointer-events:none';
    frame.inert = true;
    document.body.append(frame);
  }
  return {
    selection(before?: OfficeEditorSelection, text?: string, target?: Pick<OfficeEditorSelection, 'page' | 'sheet' | 'range'>) {
      return new Promise<OfficeEditorSelection>((resolve, reject) => {
        if (selection || destroyed) return reject(failure('editor-unavailable'));
        const id = crypto.randomUUID();
        selection = { id, resolve, reject };
        selectionTimer = setTimeout(() => {
          selection = undefined;
          reject(failure('selection-timeout'));
        }, 8_000);
        port1.postMessage({ type: target ? 'navigate' : before ? 'replace' : 'selection', id, before, text, target });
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

async function readRevision(access: OfficeSessionAccess, revision: string, signal?: AbortSignal) {
  const snapshot = await officeDocumentSnapshot(access, false, revision, 'reading', signal);
  const bytes = decodeBytes(snapshot.content);
  if (await hashBytes(bytes) !== revision) throw failure('invalid-source-revision');
  return bytes;
}

export async function createEmbeddedEditor(mount: HTMLElement, remote: OfficeRemoteSession, events: Events): Promise<NativeOfficeEditor> {
  let revision = remote.draftRevision;
  const native = remote.native ? await nativeOfficeConversion(remote, { action: 'open', revision }) : undefined;
  const bytes = native ? decodeBytes(native.content) : await readRevision(remote, revision);
  if (!mount.isConnected) throw failure('editor-closed');
  const config = remote.config;
  let epoch = 0, written = 0;
  let uncertain: { hash: string; epoch: number } | undefined;
  let queue = Promise.resolve(revision);
  let revoked = false;
  const frame = createFrame(remote.embeddedOrigin!, mount, bytes, {
    mode: config.editorConfig.mode, lang: config.editorConfig.lang ?? 'en', title: config.document.title,
    fileType: config.document.fileType, media: native?.media,
  }, {
    ...events,
    onDocumentStateChange(event) { epoch++; events.onDocumentStateChange(event); },
  });
  const exportDocument = async (purpose: 'reading' | 'commit' = 'commit') => {
    const result = await frame.export(config.document.fileType, purpose);
    if (!remote.native) return result.bytes;
    if (revoked) throw failure('editor-closed');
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
    ...(remote.native && {
      async navigate(target: Pick<OfficeEditorSelection, 'page' | 'sheet' | 'range'>) {
        await frame.selection(undefined, undefined, target);
      },
      getSelection: () => frame.selection(),
      ...(config.editorConfig.mode === 'edit' && {
        async replaceSelection(before: OfficeEditorSelection, text: string) {
          if (revoked || !before?.anchor) throw failure('selection-changed');
          await frame.selection(before, text);
        },
      }),
    }),
    destroyEditor() { revoked = true; frame.destroyEditor(); },
    denyEditingRights() { revoked = true; frame.destroyEditor(); },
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

// A second, short-lived, read-only frame renders the requested immutable
// revision. Never render a live editing buffer under a previous revision key.
let previousPreview: Promise<void> = Promise.resolve();
export function embeddedOfficePreview(access: OfficeSessionAccess, revision: string, signal: AbortSignal) {
  if (access.native) {
    return nativeOfficeConversion(access, { action: 'pdf', revision }, signal).then(output => decodeBytes(output.content));
  }
  const task = previousPreview.then(async () => {
    signal.throwIfAborted();
    const bytes = await readRevision(access, revision, signal);
    signal.throwIfAborted();
    let frame: ReturnType<typeof createFrame> | undefined;
    let timeout: ReturnType<typeof setTimeout>;
    let abort: () => void;
    return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      timeout = setTimeout(() => reject(failure('embedded-preview-timeout')), 90_000);
      frame = createFrame(access.embeddedOrigin!, null, bytes, { mode: 'view', title: 'preview.docx', lang: 'en' }, {
        onDocumentReady: () => { void frame!.export('pdf').then(result => resolve(result.bytes), reject); },
        onError: event => reject(event.data),
      });
    }).finally(() => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      frame?.destroyEditor();
    });
  });
  previousPreview = task.then(() => {}, () => {});
  return task;
}
