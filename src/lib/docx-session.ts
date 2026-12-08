import type { SuperDoc } from 'superdoc';
import type { DocumentVersion, SelectionCapture, SelectionInfo, SelectionTarget } from 'superdoc/ui';
import { createDocxHighlightIndex } from './docx-live-highlights';
import type { Attachment } from '../types';
import { t } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { decodeBytes, encodeBytes, loadDocumentContent } from './attachment-vault';
import { DOCX_MIME_TYPE } from './document-copy';
import { DocumentSourceError } from './document-errors';
import { docxRevisionPatch } from './node-file-edits';
import { isViewerMode } from './viewer';
import { handleDismissableLayerKeyDown } from './use-dismissable-layer';
import { withDocxPassage, type DocxReadingAnchor } from './docx-reading-anchor';
import { onCanvasDocumentMotion } from './canvas-document-motion';
import { createDocxViewport } from './docx-viewport';
import { validDocxPaper } from './docx-paper';
import { blockWindowUnload } from './window-exit';
import { getDocxEngineChoice } from './docx-engine-choice';
import { cancelDocxAnnotations, flushDocxAnnotations, hasPendingDocxAnnotations } from './docx-annotation-queue';
import { isDocxInputTarget } from './docx-input-boundary';
import { flushDocxEquations, hasPendingDocxEquations } from './docx-equation-operations';
import { toast } from './ui-store';

export interface DocxSession {
  key: string;
  projectId: string;
  nodeId: string;
  attachment: Attachment;
  /** Canvas node and attachment number at the time the draft was edited. */
  draftLocation?: string;
  revision: string | undefined;
  element: HTMLDivElement;
  hosts: Set<HTMLElement>;
  hostReadOnly: Map<HTMLElement, boolean>;
  owner: HTMLElement | null;
  instance: SuperDoc | null;
  viewport: ReturnType<typeof createDocxViewport>;
  status: 'loading' | 'ready' | 'error';
  dirty: boolean;
  saving: boolean;
  conflict: boolean;
  missingFonts: string[];
  started: boolean;
  suspended?: { capture?: SelectionCapture | null; caret?: SelectionTarget | null; text?: string; anchor?: DocxReadingAnchor; editable: boolean };
  pendingCaret?: SelectionTarget | null;
  stopCanvasMotion?: () => void;
  generation: number;
  stopObserve?: () => void;
  stopInput?: () => void;
  highlights?: ReturnType<typeof createDocxHighlightIndex>;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

// Sessions own the document, selection and undo history. React hosts own only
// their placement. Moving focus or opening the reader never recreates a file.
const sessions = new Map<string, DocxSession>();
// A small location survives engine disposal without retaining DOM or bytes.
const readingAnchors = new Map<string, DocxReadingAnchor>();
export function docxReadingKey(projectId: string, nodeId: string, attachmentId: string) {
  return JSON.stringify([projectId, nodeId, attachmentId]);
}
export function rememberDocxAnchor(key: string, value?: DocxReadingAnchor) {
  readingAnchors.delete(key);
  if (value) readingAnchors.set(key, value);
  if (readingAnchors.size > 64) readingAnchors.delete(readingAnchors.keys().next().value!);
}
export function rememberedDocxAnchor(key: string) { return readingAnchors.get(key); }
const listeners = new Set<() => void>();
let serial = 0;
let active: DocxSession | null = null;
export const subscribeDocx = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const docxSnapshot = () => serial;
export const activeDocxSession = () => active;
function emit() { serial++; listeners.forEach(listener => listener()); }

function ownerIsReadOnly(session: DocxSession) {
  return session.owner ? session.hostReadOnly.get(session.owner) === true : true;
}

function applyOwnerMode(session: DocxSession) {
  // Hosts can move or unmount during startup. onReady applies the latest mode.
  const instance = session.instance;
  const mode = ownerIsReadOnly(session) ? 'viewing' : 'editing';
  if (session.status === 'ready' && instance && instance.config.documentMode !== mode) instance.setDocumentMode(mode);
}

function cancelRelease(session: DocxSession) {
  if (session.releaseTimer !== undefined) clearTimeout(session.releaseTimer);
  session.releaseTimer = undefined;
}

function hasDocxDraft(session: DocxSession) {
  if (session.instance && (hasPendingDocxAnnotations(session.instance) || hasPendingDocxEquations(session.instance))) return true;
  return session.status === 'ready' && session.instance
    ? session.instance.ui.document.getSnapshot().dirty
    : session.dirty;
}

async function flushNativeEdits(instance: SuperDoc) {
  do {
    await flushDocxAnnotations(instance);
    await flushDocxEquations(instance);
  } while (hasPendingDocxAnnotations(instance) || hasPendingDocxEquations(instance));
}

function currentAttachment(projectId: string, nodeId: string, attachmentId: string) {
  const project = useProjects.getState();
  if (project.switching || (project.activeId ?? 'default') !== projectId) return;
  return useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments?.find(att => att.id === attachmentId);
}

function releaseDetachedEngine(session: DocxSession) {
  session.generation++;
  session.stopObserve?.();
  session.stopObserve = undefined;
  session.stopInput?.();
  session.stopInput = undefined;
  session.highlights?.dispose();
  session.highlights = undefined;
  session.viewport.dispose();
  if (session.instance) cancelDocxAnnotations(session.instance);
  session.instance?.destroy();
  session.instance = null;
  if (session.suspended) session.suspended.capture = null;
  session.element.remove();
  session.element.replaceChildren();
  session.started = false;
  session.status = 'loading';
  if (session.hosts.size) session.viewport = createDocxViewport(session.element, () => session.instance);
}

function scheduleRelease(session: DocxSession) {
  cancelRelease(session);
  const inUse = () => (session.hosts.size > 0 && !session.suspended) || session.saving || hasDocxDraft(session);
  if (inUse()) return;
  // Keep an ordinary detached editor for navigation. Freezing both views
  // grants only a ready editor a short grace period for rapid toggles.
  const frozen = currentAttachment(session.projectId, session.nodeId, session.attachment.id)?.documentFrozen;
  const delay = frozen ? (session.status === 'ready' ? 350 : 0) : 60_000;
  session.releaseTimer = setTimeout(() => {
    if (inUse()) return;
    releaseDetachedEngine(session);
    if (!session.hosts.size && sessions.get(session.key) === session) sessions.delete(session.key);
    if (active === session) active = null;
    emit();
  }, delay);
}

export function activateDocx(session: DocxSession | null) {
  if (active === session) return;
  active = session;
  emit();
}

function observeDocxInput(session: DocxSession) {
  const { element } = session;
  const owner = element.ownerDocument;
  const input = (event: InputEvent) => {
    if (session.instance && isDocxInputTarget(session.instance, event.target)) cancelDocxAnnotations(session.instance);
  };
  const keydown = (event: KeyboardEvent) => {
    const instance = session.instance;
    if (!instance || !isDocxInputTarget(instance, event.target) || event.defaultPrevented
      || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      handleDismissableLayerKeyDown(event);
      return;
    }
    if ((!hasPendingDocxAnnotations(instance) && !hasPendingDocxEquations(instance))
      || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    const command = key === 'z' ? (event.shiftKey ? 'redo' : 'undo') : key === 'y' && !event.shiftKey ? 'redo' : null;
    if (!command) return;
    // Native keyboard history must observe completed strokes and equation
    // applications. Blocking also prevents a browser history beforeinput.
    event.preventDefault();
    event.stopImmediatePropagation();
    const generation = session.generation;
    void flushNativeEdits(instance).then(async () => {
      if (session.instance !== instance || session.generation !== generation || !element.isConnected
        || ownerIsReadOnly(session) || instance.config.documentMode === 'viewing') return;
      const result = await instance.ui.commands.executeAsync(command);
      if (result === false || (typeof result === 'object' && !result.success)) throw new Error('History command failed');
    }).catch(() => { toast('error', t('nativeDocument.commandFailed')); });
  };
  // Native editable views may live outside the visible root. Capture before
  // their input bridge, while leaving unrelated documents and keys untouched.
  owner.addEventListener('beforeinput', input, true);
  owner.addEventListener('keydown', keydown, true);
  return () => {
    owner.removeEventListener('beforeinput', input, true);
    owner.removeEventListener('keydown', keydown, true);
  };
}

export function getDocxSession(projectId: string, nodeId: string, attachment: Attachment): DocxSession {
  const key = docxReadingKey(projectId, nodeId, attachment.id);
  const existing = sessions.get(key);
  if (existing) return existing;
  const element = document.createElement('div');
  element.className = 'docx-engine';
  element.dataset.superdocScroll = attachment.id;
  const session: DocxSession = {
    key, projectId, nodeId, attachment, revision: attachment.editedDocxRevision,
    element, hosts: new Set(), hostReadOnly: new Map(), owner: null, instance: null,
    viewport: createDocxViewport(element, () => session.instance),
    status: 'loading', dirty: false, saving: false, conflict: false,
    missingFonts: [], started: false, generation: 0,
  };
  if (import.meta.env.DEV) Object.defineProperty(element, '__docxSession', { get: () => session });
  element.addEventListener('focusin', () => activateDocx(session));
  element.addEventListener('pointerdown', () => activateDocx(session));
  session.stopInput = observeDocxInput(session);
  sessions.set(key, session);
  return session;
}

export function claimDocxHost(session: DocxSession, host: HTMLElement, restoreSelection = true) {
  if (!session.hosts.has(host)) return;
  if (session.owner === host) return;
  cancelRelease(session);
  const instance = session.instance;
  const generation = session.generation;
  const suspended = session.suspended;
  const selection = restoreSelection && (suspended?.capture ?? (session.status === 'ready' ? instance?.ui.selection.capture() : undefined));
  if (!restoreSelection) session.pendingCaret = null;
  else if (!instance && suspended?.caret) session.pendingCaret = suspended.caret;
  session.stopCanvasMotion?.();
  session.suspended = undefined;
  session.viewport.attach(null);
  host.appendChild(session.element);
  session.owner = host;
  session.viewport.attach(host);
  applyOwnerMode(session);
  if (host.closest('.react-flow__node')) {
    session.stopCanvasMotion = onCanvasDocumentMotion(() => endCanvasDocxInteraction(session));
  }
  requestAnimationFrame(() => {
    if (!restoreSelection || session.owner !== host || session.generation !== generation || session.instance !== instance) return;
    if (selection && instance?.ui.selection.restore(selection).success) return;
    if (suspended?.caret) instance?.ui.selection.apply(suspended.caret);
  });
  emit();
}

/** Stop editing on a canvas gesture without replacing the painted document.
 * The native renderer already windows pages; keep it attached while the card
 * is visible so authored formatting and an unsaved draft remain on screen. */
export function endCanvasDocxInteraction(session: DocxSession) {
  if (!session.owner?.closest('.react-flow__node')) return;
  if (session.status !== 'ready' || !session.instance) {
    suspendCanvasDocx(session);
    return;
  }
  if (active === session) activateDocx(null);
  const focused = session.element.ownerDocument.activeElement;
  if (focused instanceof HTMLElement && session.element.contains(focused)) focused.blur();
}

function suspendCanvasDocx(session: DocxSession, detachingCanvasHost = false) {
  if (!session.owner || (!detachingCanvasHost && !session.owner.closest('.react-flow__node'))) return;
  session.stopCanvasMotion?.();
  session.stopCanvasMotion = undefined;
  const instance = session.instance;
  const ready = session.status === 'ready' && instance;
  const suspended: NonNullable<DocxSession['suspended']> = {
    editable: !ownerIsReadOnly(session),
    capture: ready ? instance.ui.selection.capture() : null,
    caret: ready ? instance.ui.selection.getSnapshot().selectionTarget : session.pendingCaret,
  };
  session.pendingCaret = null;
  session.suspended = suspended;
  const anchor = session.viewport.cachedReadingAnchor();
  if (ready && anchor) void withDocxPassage(instance, anchor).then(point => {
    if (session.suspended !== suspended) return;
    suspended.anchor = point;
    rememberDocxAnchor(session.key, point);
    emit();
  }).catch(() => {});
  if (ready && hasDocxDraft(session)) {
    // Project the in-memory draft once. Camera frames neither serialize nor save it.
    void Promise.resolve().then(() => instance.activeEditor?.doc?.getText({})).then(text => {
      if (session.suspended === suspended && hasDocxDraft(session)) { suspended.text = text; emit(); }
    }).catch(() => {});
  }
  session.viewport.attach(null);
  session.element.remove();
  session.owner = null;
  if (session.status === 'loading') {
    // A cold import may resolve after the pointer has already left the card.
    // Its original open no longer authorizes constructing a detached editor.
    releaseDetachedEngine(session);
  }
  if (active === session) active = null;
  scheduleRelease(session);
  emit();
}

export function attachDocxHost(session: DocxSession, host: HTMLElement, compact: boolean, readOnly: boolean) {
  cancelRelease(session);
  session.hosts.add(host);
  session.hostReadOnly.set(host, readOnly);
  // A cold canvas host shows its own preview. A previously opened card
  // reclaims its native view when it returns, including a detached draft.
  if (!compact || (!session.owner && (session.started || session.suspended))) {
    claimDocxHost(session, host);
    void startDocxSession(session);
  }
  return () => {
    session.hosts.delete(host);
    if (session.owner === host) {
      const remaining = [...session.hosts].at(-1);
      // Both views switch to reading together. Do not move a native editor
      // into the other view while React is detaching it in the same commit.
      if (remaining && !currentAttachment(session.projectId, session.nodeId, session.attachment.id)?.documentFrozen) claimDocxHost(session, remaining);
      else if (compact && !currentAttachment(session.projectId, session.nodeId, session.attachment.id)?.documentFrozen) {
        // Culling a whole card is different from moving a visible card. Save
        // its selection and reading position before detaching the engine.
        suspendCanvasDocx(session, true);
      } else {
        session.stopCanvasMotion?.();
        session.stopCanvasMotion = undefined;
        session.viewport.attach(null);
        session.element.remove();
        session.owner = null;
        if (active === session) active = null;
        emit();
      }
    }
    session.hostReadOnly.delete(host);
    scheduleRelease(session);
  };
}

/** The visible host owns interaction mode. A hidden read-only preview must
 * never disable an editable canvas host, or enable a read-only owner. */
export function updateDocxHostMode(session: DocxSession, host: HTMLElement, readOnly: boolean) {
  session.hostReadOnly.set(host, readOnly);
  if (session.owner === host) applyOwnerMode(session);
}

export async function startDocxSession(session: DocxSession, reload = false) {
  if (session.started && !reload) return;
  session.started = true;
  session.stopInput ??= observeDocxInput(session);
  const generation = ++session.generation;
  session.stopObserve?.();
  session.stopObserve = undefined;
  session.highlights?.dispose();
  session.highlights = undefined;
  if (session.instance) cancelDocxAnnotations(session.instance);
  session.instance?.destroy();
  session.instance = null;
  session.element.classList.remove('docx-cjk-editor');
  session.element.replaceChildren();
  session.status = 'loading';
  session.dirty = false;
  session.conflict = false;
  session.missingFonts = [];
  emit();
  try {
    const content = await loadDocumentContent(session.attachment);
    if (generation !== session.generation) return;
    if (!content) throw new Error('Document bytes are unavailable');
    const bytes = decodeBytes(content);
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('Invalid DOCX');
    const choice = await getDocxEngineChoice(bytes);
    const open = choice.engine === 'legacy' ? (await import('./docx-cjk-editor')).openDocxCjkEditor
      : await Promise.all([import('superdoc'), import('superdoc/style.layered.css')]).then(([{ SuperDoc }]) =>
        (_element: HTMLElement, options: ConstructorParameters<typeof SuperDoc>[0]) => new SuperDoc(options));
    if (generation !== session.generation) return;
    const paper = session.attachment.docxPaper;
    const initialZoom = session.viewport.initialZoom(validDocxPaper(paper) ? paper.width : undefined);
    session.instance = open(session.element, {
      selector: session.element,
      document: new File([bytes], session.attachment.name, { type: DOCX_MIME_TYPE }),
      documentMode: ownerIsReadOnly(session) ? 'viewing' : 'editing',
      contained: true,
      viewOptions: { layout: 'print' },
      // The viewport adapter separates document zoom from ancestor canvas/UI scale.
      zoom: { mode: 'manual', initial: initialZoom },
      ui: { toolbar: false, comments: false },
      telemetry: { enabled: false },
      onReady: ({ superdoc }) => {
        if (generation !== session.generation) return;
        session.instance = superdoc;
        session.status = 'ready';
        session.revision = session.attachment.editedDocxRevision;
        applyOwnerMode(session);
        session.viewport.engineReady();
        if (session.owner && session.pendingCaret) superdoc.ui.selection.apply(session.pendingCaret);
        session.pendingCaret = null;
        session.highlights = createDocxHighlightIndex(superdoc, session.attachment);
        session.stopObserve = superdoc.ui.document.observe(state => {
          if (generation !== session.generation) return;
          if (session.dirty === state.dirty) return;
          session.dirty = state.dirty;
          if (state.dirty) {
            const node = useStore.getState().nodes.find(item => item.id === session.nodeId);
            const files = node?.data.attachments ?? [];
            const index = files.findIndex(att => att.id === session.attachment.id);
            if ((useProjects.getState().activeId ?? 'default') === session.projectId && node?.data.nodeNumber && index >= 0) {
              session.draftLocation = '#' + node.data.nodeNumber + (files.length > 1 ? '/' + (index + 1) : '');
            }
          }
          if (!state.dirty) {
            if (session.suspended) session.suspended.text = undefined;
            session.highlights?.clean();
          }
          scheduleRelease(session);
          emit();
        });
        emit();
      },
      onViewportChange: () => {
        if (generation === session.generation) session.viewport.refresh();
      },
      onZoomChange: payload => {
        if (generation === session.generation && session.status === 'ready') session.viewport.engineZoomChanged(payload);
      },
      onFontsChanged: ({ missingFonts }) => {
        if (generation !== session.generation) return;
        session.missingFonts = missingFonts ?? [];
        emit();
      },
      onContentError: () => { if (generation === session.generation) { session.status = 'error'; emit(); } },
      onException: () => {
        if (generation !== session.generation) return;
        if (session.status !== 'ready') { session.status = 'error'; emit(); }
      },
    });
  } catch {
    if (generation === session.generation) { session.status = 'error'; emit(); }
  }
}

export function recordDocxHighlightStroke(instance: SuperDoc, info: SelectionInfo, recordIdentity = true, beforeVersion?: DocumentVersion | null) {
  for (const session of sessions.values()) {
    if (session.instance === instance) { session.highlights?.stroke(info, recordIdentity, beforeVersion); return; }
  }
}

export function updateDocxAttachment(session: DocxSession, attachment: Attachment) {
  session.highlights?.setAttachment(attachment);
  session.attachment = attachment;
  if (session.revision === attachment.editedDocxRevision || !session.started) {
    if (session.conflict) { session.conflict = false; emit(); }
    return;
  }
  if (hasDocxDraft(session)) {
    if (!session.conflict) { session.conflict = true; emit(); }
  } else {
    session.revision = attachment.editedDocxRevision;
    if (session.suspended) {
      cancelRelease(session);
      releaseDetachedEngine(session);
      session.suspended = { editable: session.suspended.editable, anchor: session.suspended.anchor };
      emit();
    } else void startDocxSession(session, true);
  }
}

/** Check the specific document, including a detached draft in a culled node.
 * Commit synchronously after rechecking so a newly typed edit cannot be lost. */
export async function prepareDocxFreeze(projectId: string, nodeId: string, attachmentId: string,
  saveDraft: boolean, commit: () => void): Promise<'frozen' | 'needs-save'> {
  const key = docxReadingKey(projectId, nodeId, attachmentId);
  const session = sessions.get(key);
  const assertCurrent = () => {
    if (session?.saving) throw new DocumentSourceError('document.freezeWhileSaving');
    if (!currentAttachment(projectId, nodeId, attachmentId) || sessions.get(key) !== session) {
      throw new DocumentSourceError('document.editChanged');
    }
  };
  assertCurrent();
  if (session?.instance) { await flushNativeEdits(session.instance); assertCurrent(); }
  if (session && hasDocxDraft(session)) {
    if (!saveDraft) return 'needs-save';
    await saveDocxSession(session, true);
    assertCurrent();
    if (hasDocxDraft(session)) throw new DocumentSourceError('document.editChanged');
  }
  if (session?.owner) {
    const anchor = await session.viewport.readingAnchor();
    assertCurrent();
    if (hasDocxDraft(session)) return 'needs-save';
    rememberDocxAnchor(key, anchor);
  }
  commit();
  if (session && !session.hosts.size) scheduleRelease(session);
  return 'frozen';
}

export async function saveDocxSession(session: DocxSession, allowDetached = false) {
  const instance = session.instance;
  if (!instance || session.saving || session.status !== 'ready') return;
  if (useProjects.getState().switching) throw new Error('The canvas is switching; the draft is retained.');
  const readOnly = () => session.owner ? ownerIsReadOnly(session) : !(allowDetached || session.suspended?.editable);
  if (isViewerMode || readOnly() || session.conflict) throw new Error('This document cannot be saved from the current view.');
  const generation = session.generation;
  const attachmentId = session.attachment.id;
  const baseRevision = session.revision;
  session.saving = true;
  emit();
  try {
    await flushNativeEdits(instance);
    if (session.instance !== instance || generation !== session.generation) throw new DocumentSourceError('document.editChanged');
    const version = instance.ui.document.getVersion();
    if (version === null) throw new Error('The document version is unavailable.');
    const attachment = session.attachment;
    const liveAttachment = () => currentAttachment(session.projectId, session.nodeId, attachmentId);
    const assertCurrent = () => {
      const current = liveAttachment();
      if (!current || generation !== session.generation || session.instance !== instance || readOnly()
        || instance.ui.document.getVersion() !== version || current.editedDocxRevision !== baseRevision) {
        throw new DocumentSourceError('document.editChanged');
      }
    };
    if (!hasDocxDraft(session)) return;
    assertCurrent();
    const liveMarks = await session.highlights?.flush();
    const liveIds = new Set(liveMarks?.map(mark => mark.id));
    const documentHighlights = liveMarks && [
      ...liveMarks, ...(attachment.documentHighlights ?? []).filter(mark => !liveIds.has(mark.id)),
    ];
    assertCurrent();
    const blob = await instance.export({ exportType: ['docx'], triggerDownload: false });
    const [patch, bytes, { saveNodeFile }] = await Promise.all([
      docxRevisionPatch(documentHighlights ? { ...attachment, documentHighlights } : attachment, blob), blob.arrayBuffer(), import('./node-files'),
    ]);
    assertCurrent();
    await saveNodeFile(session.projectId, session.nodeId, attachment, encodeBytes(new Uint8Array(bytes)), assertCurrent, revision => {
      patch.nodeFileRevision = revision;
      session.attachment = { ...liveAttachment()!, ...patch };
      session.revision = session.attachment.editedDocxRevision;
      useStore.getState().pushHistory();
      useStore.getState().setAttachmentData(session.nodeId, attachmentId, patch);
      useStore.getState().pushHistory();
      instance.ui.document.markClean(version);
      session.highlights?.saved(session.attachment);
      session.conflict = false;
    });
  } finally {
    session.saving = false;
    scheduleRelease(session);
    emit();
  }
}

export async function exportDocxSession(session: DocxSession) {
  const instance = session.instance;
  const generation = session.generation;
  if (instance) await flushNativeEdits(instance);
  if (session.instance !== instance || session.generation !== generation) throw new DocumentSourceError('document.editChanged');
  let blob: Blob;
  if (!hasDocxDraft(session)) {
    // The saved package already includes all authored parts. Return it
    // directly when the user has no native edits to serialize.
    const content = await loadDocumentContent(session.attachment);
    if (!content) throw new Error('Document bytes are unavailable');
    blob = new Blob([decodeBytes(content)], { type: DOCX_MIME_TYPE });
  } else {
    if (!session.instance || session.status !== 'ready') return;
    blob = await session.instance.export({ exportType: ['docx'], triggerDownload: false });
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = session.attachment.name.replace(/\.docx$/i, '') + '.docx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// Browser navigation can discard unsaved file sessions; changing canvas focus
// cannot. No save or other side effect is triggered by this guard.
export const pendingDocxSessions = () => [...sessions.values()].filter(session => session.saving || hasDocxDraft(session));
const beforeUnload = (event: BeforeUnloadEvent) => {
  if (pendingDocxSessions().length) blockWindowUnload(event);
};
window.addEventListener('beforeunload', beforeUnload);

if (import.meta.hot) import.meta.hot.dispose(() => {
  window.removeEventListener('beforeunload', beforeUnload);
  sessions.forEach(session => { cancelRelease(session); session.stopCanvasMotion?.(); session.generation++; session.stopObserve?.(); session.stopInput?.(); session.highlights?.dispose(); session.viewport.dispose();
    if (session.instance) cancelDocxAnnotations(session.instance);
    session.instance?.destroy(); });
  sessions.clear();
});
