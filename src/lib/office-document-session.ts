import type { Attachment } from '../types';
import { useI18n, t } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { decodeBytes, loadDocumentContent } from './attachment-vault';
import { browserNamespace } from './managed-document-file';
import { diskStorageNamespace } from './disk-storage';
import { attachmentOfficeFormat, officeMime } from './office-formats';
import { SlidePosition } from './office-slides';
import { DocumentSourceError } from './document-errors';
import { officeRevisionPatch } from './node-file-edits';
import { isViewerMode } from './viewer';
import { toast } from './ui-store';
import { blockWindowUnload } from './window-exit';
import { browserZoom } from './ui-scale';
import { createOfficeHighlightIndex } from './office-document-highlights';
import { materialSource, publishTextReads, readEditedText, sourceBeforeSave, type DraftReads } from './reading/edited-text';
import { createEmbeddedEditor } from './office-embedded';
import { cardDraft, cardFileName, finishCard, publishCard, resolveCard, type CardKey } from './side-cards/drafts';
import {
  acknowledgeOfficeDocument, closeOfficeDocument, loadOfficeApi, officeDocumentSnapshot as requestSnapshot, officeSessionStatus, openOfficeDocument, reopenOfficeDocument,
  OfficeDocumentError, type NativeOfficeEditor, type OfficeDocumentSnapshot, type OfficeEvent, type OfficeRecoverySession, type OfficeRemoteSession,
} from './office-document-client';

export interface OfficeDocumentSession {
  key: string;
  card?: CardKey;
  /** One pre-edit snapshot per card, discarded on manual input, save or release. */
  cardUndo?: Pick<CardSnapshot, 'content' | 'page' | 'generation' | 'epoch'>;
  projectId: string;
  nodeId: string;
  attachment: Attachment;
  readOnly: boolean;
  root: HTMLDivElement;
  readonly placement: 'host' | 'overlay';
  hosts: Set<HTMLElement>;
  owner: HTMLElement | null;
  remote?: OfficeRemoteSession;
  recovery?: OfficeRecoverySession;
  retainedDrafts: { access: OfficeRecoverySession; revision: string; name: string }[];
  instance?: NativeOfficeEditor;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error?: unknown;
  dirty: boolean;
  pendingInput: boolean;
  saving: boolean;
  reopening?: boolean;
  closing?: boolean;
  returnToEditor?: boolean;
  conflict: boolean;
  recoveredDraft: boolean;
  epoch: number;
  generation: number;
  starting?: Promise<void>;
  stopPlacement?: () => void;
  releaseTimer?: ReturnType<typeof setTimeout>;
  readyTimer?: ReturnType<typeof setTimeout>;
  ackRevision?: string;
  ackBaseRevision?: string;
  ackEpoch?: number;
  ackLatestRevision?: string;
  statusTimer?: ReturnType<typeof setTimeout>;
  nativeSaveFailed?: string;
  saveFailed?: boolean;
  revoked?: boolean;
  sourceCheck?: Promise<void>;
  sourceCandidate?: Attachment;
  sourceCheckVersion?: number;
  /** Last assembled revision for reading; it never replaces the canonical attachment. */
  readingSnapshot?: OfficeDocumentSnapshot;
  /** Shared by the node and reader without editing the workbook or its saved view. */
  readingSheet?: { id?: string; title: string };
  slides?: SlidePosition;
  readingError?: unknown;
  readingEpoch?: number;
  readingTask?: Promise<OfficeDocumentSnapshot | undefined>;
  readingTimer?: ReturnType<typeof setTimeout>;
  draftReads?: DraftReads;
  highlightIndex?: ReturnType<typeof createOfficeHighlightIndex>;
}

const sessions = new Map<string, OfficeDocumentSession>();
const listeners = new Set<() => void>();
let version = 0;
export const subscribeOfficeDocuments = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const officeDocumentSnapshot = () => version;
function emit() { version++; listeners.forEach(listener => listener()); }

export function selectOfficeSheet(session: OfficeDocumentSession, sheet: NonNullable<OfficeDocumentSession['readingSheet']>) {
  if (session.readingSheet?.title === sheet.title && (!sheet.id || session.readingSheet.id === sheet.id)) return;
  session.readingSheet = sheet;
  emit();
}

const sessionKey = (projectId: string, attachment: Attachment, readOnly: boolean) =>
  JSON.stringify([projectId, attachment.officeFileId ?? attachment.id, readOnly ? 'view' : 'edit']);
const sourceMime = (attachment: Attachment) => {
  const format = attachmentOfficeFormat(attachment);
  if (!format) throw new DocumentSourceError('document.editChanged');
  return officeMime(format);
};

const sourceDigests = new WeakMap<Attachment, string>();
const digestReads = new WeakMap<Attachment, Promise<string>>();
function sourceDigest(attachment: Attachment): Promise<string> {
  const known = sourceDigests.get(attachment);
  if (known) return Promise.resolve(known);
  const pending = digestReads.get(attachment);
  if (pending) return pending;
  const read = loadDocumentContent(attachment).then(async content => {
    if (!content) throw new Error('Document bytes are unavailable');
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', decodeBytes(content))))
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
    sourceDigests.set(attachment, digest);
    return digest;
  }).finally(() => { digestReads.delete(attachment); });
  digestReads.set(attachment, read);
  return read;
}

function sameSource(a: Attachment, b: Attachment) {
  if (a.editedDocxRevision === b.editedDocxRevision && a.editedDocxContent === b.editedDocxContent
    && a.content === b.content && a.contentInVault === b.contentInVault && a.contentVaultId === b.contentVaultId) return true;
  const digest = sourceDigests.get(a);
  return !!digest && digest === sourceDigests.get(b);
}

function currentAttachment(session: OfficeDocumentSession) {
  const projects = useProjects.getState();
  if (projects.switching || (projects.activeId ?? 'default') !== session.projectId) return;
  if (session.card) return resolveCard(useStore.getState().nodes, session.card);
  return useStore.getState().nodes.find(node => node.id === session.nodeId)?.data.attachments?.find(att => att.id === session.attachment.id);
}

export function getOfficeSession(projectId: string, nodeId: string, attachment: Attachment, readOnly = false, sideCard = false) {
  const key = sessionKey(projectId, attachment, readOnly);
  const existing = sessions.get(key);
  if (existing) return existing;
  const root = document.createElement('div');
  root.className = 'office-native-frame nodrag nopan nowheel';
  root.dataset.officeFrame = attachment.id;
  root.dataset.typeSurface = 'native-document';
  root.hidden = true;
  const placement = typeof (document.body as AtomicOfficeHost).moveBefore === 'function' ? 'host' : 'overlay';
  root.dataset.officePlacement = placement;
  // Body is permanent parking, outside React's managed children. Once an
  // editor exists, only state-preserving moves may transfer it to a host.
  document.body.append(root);
  const session: OfficeDocumentSession = {
    key, projectId, nodeId, attachment, readOnly, root, placement, hosts: new Set(), owner: null,
    ...(sideCard && { card: { projectId, nodeId, id: attachment.id } }),
    slides: attachmentOfficeFormat(attachment) === 'pptx' ? new SlidePosition() : undefined,
    status: 'idle', dirty: false, pendingInput: false, saving: false, conflict: false,
    recoveredDraft: false, retainedDrafts: [], epoch: 0, generation: 0,
  };
  sessions.set(key, session);
  return session;
}

function destroyNative(session: OfficeDocumentSession) {
  session.generation++;
  session.cardUndo = undefined;
  clearTimeout(session.readingTimer);
  session.readingTimer = undefined;
  session.readingTask = undefined;
  session.readingEpoch = undefined;
  session.readingSnapshot = undefined;
  session.draftReads = undefined;
  session.readingError = undefined;
  session.highlightIndex?.dispose();
  session.highlightIndex = undefined;
  clearTimeout(session.readyTimer);
  session.readyTimer = undefined;
  clearTimeout(session.statusTimer);
  session.statusTimer = undefined;
  session.instance?.destroyEditor();
  session.instance = undefined;
  session.root.replaceChildren();
  session.root.hidden = true;
  session.status = 'idle';
  session.starting = undefined;
  session.remote = undefined;
}

function scheduleRelease(session: OfficeDocumentSession) {
  clearTimeout(session.releaseTimer);
  if (session.owner || session.dirty || session.pendingInput || session.saving || session.ackRevision
    || (!session.readOnly && session.status !== 'idle')) return;
  session.releaseTimer = setTimeout(() => {
    if (session.owner || session.dirty || session.pendingInput || session.saving || session.ackRevision
      || (!session.readOnly && session.status !== 'idle')) return;
    destroyNative(session);
    session.stopPlacement?.();
    if (!session.hosts.size) { session.root.remove(); sessions.delete(session.key); }
    emit();
  }, 60_000);
}

type AtomicOfficeHost = HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };

/** Never remove/append a live iframe: that would discard its browsing context. */
function moveOfficeFrame(session: OfficeDocumentSession, destination: HTMLElement) {
  if (session.root.parentElement === destination) return;
  const move = (destination as AtomicOfficeHost).moveBefore;
  if (!move || !session.root.isConnected || !destination.isConnected
    || session.root.getRootNode() !== destination.getRootNode()) {
    throw new Error('Office frames require connected hosts in the same document');
  }
  move.call(destination, session.root, null);
}

function parkOfficeFrame(session: OfficeDocumentSession) {
  session.root.hidden = true;
  if (session.placement === 'host') moveOfficeFrame(session, document.body);
}

/** The host supplies camera, clipping and stacking in the same rendered frame. */
function placeHostedOfficeFrame(session: OfficeDocumentSession, host: HTMLElement) {
  const size = (width: number, height: number) => {
    session.root.style.width = `${width}px`;
    session.root.style.height = `${height}px`;
  };
  const visibility = () => {
    session.root.hidden = session.owner !== host || !host.isConnected || session.status === 'idle' || session.status === 'error';
    // Loading needs a nonzero viewport. Ready documents inherit hidden/visible
    // from their ancestors instead of overriding a hidden canvas node.
    session.root.style.visibility = session.status === 'ready' ? '' : 'hidden';
  };
  const resize = new ResizeObserver(entries => {
    if (session.owner !== host) return;
    const { width, height } = entries[0].contentRect;
    size(width, height);
  });
  resize.observe(host);
  size(host.clientWidth, host.clientHeight);
  visibility();
  const unsubscribe = subscribeOfficeDocuments(visibility);
  return () => { resize.disconnect(); unsubscribe(); };
}

/** Compatibility for engines without state-preserving DOM moves. */
function placeOverlayOfficeFrame(session: OfficeDocumentSession, host: HTMLElement) {
  let frame = 0;
  let pendingFrames = 0;
  const ancestors: HTMLElement[] = [];
  for (let element: HTMLElement | null = host; element; element = element.parentElement) ancestors.push(element);
  const place = () => {
    if (session.owner !== host || !host.isConnected || host.closest('[inert]') || session.status === 'idle' || session.status === 'error') {
      session.root.hidden = true;
      return;
    }
    const box = host.getBoundingClientRect();
    const width = host.clientWidth, height = host.clientHeight;
    let left = Math.max(0, box.left), top = Math.max(0, box.top);
    let right = Math.min(window.innerWidth, box.right), bottom = Math.min(window.innerHeight, box.bottom);
    let pageRadius = '';
    for (const ancestor of ancestors) {
      const style = getComputedStyle(ancestor);
      if (style.display === 'none' || style.visibility === 'hidden') { right = left; break; }
      // A body overlay bypasses the page's rounded clip. It shares the
      // page's local units before scaling, even when partly offscreen.
      if (ancestor.hasAttribute('data-page-surface')) pageRadius = style.borderRadius;
      const clipX = /(auto|scroll|hidden|clip)/.test(style.overflowX);
      const clipY = /(auto|scroll|hidden|clip)/.test(style.overflowY);
      if (!clipX && !clipY) continue;
      const clip = ancestor.getBoundingClientRect();
      if (clipX) { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
      if (clipY) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
    }
    if (right <= left || bottom <= top || width <= 0 || height <= 0) { session.root.hidden = true; return; }
    const scaleX = box.width / width, scaleY = box.height / height;
    const appZoom = browserZoom.getState();
    const reader = host.closest('[data-material-reader]');
    const readerZ = reader ? Number.parseInt(getComputedStyle(reader).zIndex, 10) : 0;
    Object.assign(session.root.style, {
      // The root cancels interface density but retains web app zoom for the
      // editor's DPR. Screen rectangles already include that zoom; remove it
      // from placement exactly once. Native desktop page zoom needs no extra
      // compensation here because browserZoom remains 1 in the desktop shell.
      left: `${box.left / appZoom}px`, top: `${box.top / appZoom}px`,
      width: `${width}px`, height: `${height}px`,
      borderRadius: pageRadius,
      transform: `scale(${scaleX / appZoom}, ${scaleY / appZoom})`,
      clipPath: `inset(${Math.max(0, (top - box.top) / scaleY)}px ${Math.max(0, (box.right - right) / scaleX)}px ${Math.max(0, (box.bottom - bottom) / scaleY)}px ${Math.max(0, (left - box.left) / scaleX)}px)`,
      zIndex: `${Number.isFinite(readerZ) && readerZ > 0 ? readerZ + 1 : 4}`,
    });
    session.root.style.visibility = session.status === 'ready' ? 'visible' : 'hidden';
    session.root.hidden = false;
  };
  const sample = () => { place(); frame = --pendingFrames > 0 ? requestAnimationFrame(sample) : 0; };
  const schedule = () => { pendingFrames = 4; if (!frame) frame = requestAnimationFrame(sample); };
  const resize = new ResizeObserver(schedule);
  const changes = new MutationObserver(schedule);
  for (const ancestor of ancestors) {
    resize.observe(ancestor);
    changes.observe(ancestor, { attributes: true, attributeFilter: ['style', 'class', 'hidden', 'inert'] });
  }
  window.addEventListener('resize', schedule);
  document.addEventListener('scroll', schedule, true);
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  const unsubscribe = subscribeOfficeDocuments(schedule);
  place();
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect(); changes.disconnect(); unsubscribe();
    window.removeEventListener('resize', schedule);
    document.removeEventListener('scroll', schedule, true);
    window.visualViewport?.removeEventListener('resize', schedule);
    window.visualViewport?.removeEventListener('scroll', schedule);
  };
}

export function claimOfficeHost(session: OfficeDocumentSession, host: HTMLElement) {
  if (!session.hosts.has(host) || !host.isConnected) return;
  clearTimeout(session.releaseTimer);
  if (session.owner === host) return;
  if (session.placement === 'host') {
    const slot = host.querySelector<HTMLElement>(':scope > [data-office-slot]');
    if (!slot) return;
    moveOfficeFrame(session, slot);
  }
  session.stopPlacement?.();
  session.returnToEditor = true;
  session.owner = host;
  session.stopPlacement = session.placement === 'host'
    ? placeHostedOfficeFrame(session, host) : placeOverlayOfficeFrame(session, host);
  emit();
}

export function attachOfficeHost(session: OfficeDocumentSession, host: HTMLElement, activate: boolean) {
  session.hosts.add(host);
  clearTimeout(session.releaseTimer);
  if (activate || (!session.owner && session.returnToEditor)) claimOfficeHost(session, host);
  return () => {
    session.hosts.delete(host);
    if (session.owner === host) {
      // Hand off directly when possible, preserving focus as well as the
      // browsing context. A previous owner's cleanup cannot park a new owner.
      const next = [...session.hosts].find(element => element.isConnected);
      if (next && session.returnToEditor) claimOfficeHost(session, next);
      if (session.owner === host) {
        session.stopPlacement?.();
        session.stopPlacement = undefined;
        // Layout cleanup runs before React removes this host. Parking keeps
        // the iframe connected when no other view can take ownership yet.
        parkOfficeFrame(session);
        session.owner = null;
      }
    }
    scheduleRelease(session);
    emit();
  };
}

export function hideOfficeSession(session: OfficeDocumentSession, owner?: HTMLElement | null) {
  if (owner && session.owner !== owner) return;
  session.returnToEditor = false;
  session.stopPlacement?.();
  session.stopPlacement = undefined;
  parkOfficeFrame(session);
  session.owner = null;
  scheduleRelease(session);
  emit();
}

export function officeDocumentBoundaryRef(container: { readonly current: HTMLElement | null }): { readonly current: HTMLElement | null } {
  return { get current() {
    const parent = container.current;
    return [...sessions.values()].find(session => !!parent && !!session.owner && parent.contains(session.owner) && !session.root.hidden)?.root ?? null;
  } };
}

export function updateOfficeAttachment(session: OfficeDocumentSession, attachment: Attachment) {
  if (session.attachment === attachment) return;
  // Another node can host this same file. Only the bound node owns its
  // revision publication and identity, even while another host has focus.
  if (session.attachment.id !== attachment.id && currentAttachment(session)) return;
  if (!sameSource(session.attachment, attachment)) {
    if (session.sourceCandidate === attachment) return;
    const source = session.attachment;
    const generation = session.generation;
    const checkVersion = (session.sourceCheckVersion ?? 0) + 1;
    session.sourceCheckVersion = checkVersion;
    session.sourceCandidate = attachment;
    // Persisting a newly imported file replaces inline bytes with an immutable
    // vault reference. Verify the actual package before treating that storage
    // move as a new document; different bytes still conflict with a live draft.
    const check = Promise.all([sourceDigest(source), sourceDigest(attachment)]).then(([before, after]) => {
      if (session.generation !== generation || session.sourceCheckVersion !== checkVersion) return;
      const current = currentAttachment(session);
      if (current && !sameSource(current, attachment)) return;
      if (current) sourceDigests.set(current, after);
      if (before === after) {
        session.attachment = current ?? attachment;
        session.highlightIndex?.setAttachment(session.attachment);
        if (session.remote && !session.recovery) session.conflict = false;
      } else if (session.dirty || session.pendingInput || session.saving || session.ackRevision) {
        session.conflict = true;
      } else {
        const open = !!session.owner;
        destroyNative(session);
        session.attachment = current ?? attachment;
        if (open) void startOfficeSession(session);
      }
    }).catch(error => {
      if (session.generation !== generation || session.sourceCheckVersion !== checkVersion) return;
      session.error = error;
      session.conflict = true;
    }).finally(() => {
      if (session.sourceCheck === check) { session.sourceCheck = undefined; session.sourceCandidate = undefined; emit(); }
    });
    session.sourceCheck = check;
    emit();
    return;
  }
  const checking = !!session.sourceCheck;
  session.sourceCheckVersion = (session.sourceCheckVersion ?? 0) + 1;
  session.sourceCheck = undefined;
  session.sourceCandidate = undefined;
  const digest = sourceDigests.get(session.attachment);
  if (digest) sourceDigests.set(attachment, digest);
  session.attachment = attachment;
  session.highlightIndex?.setAttachment(attachment);
  const resolvedConflict = session.conflict && !!session.remote && !session.recovery;
  if (resolvedConflict) session.conflict = false;
  if (checking || resolvedConflict) emit();
}

function scheduleOfficeReading(session: OfficeDocumentSession) {
  // Bound the unsaved interval even when the user never pauses typing.
  if (session.remote?.embeddedOrigin && session.readingTimer) return;
  clearTimeout(session.readingTimer);
  session.readingTimer = undefined;
  if (session.readOnly || session.revoked || session.closing || session.pendingInput || session.saving || session.conflict || !session.dirty
    || session.status !== 'ready' || session.readingEpoch === session.epoch || session.readingTask) return;
  if (session.readingError !== undefined) { session.readingError = undefined; emit(); }
  // Assemble once after a burst of sent edits. Typing itself and the status
  // poll never convert the document, and hiding a host does not commit it.
  session.readingTimer = setTimeout(() => {
    session.readingTimer = undefined;
    void refreshOfficeDocumentSnapshot(session).catch(() => {
      // The next status poll can retry; a failed projection cannot discard
      // the native draft or turn it into a successful canonical save.
    });
  }, 1200);
}

// An embedded export first becomes a durable draft. Only a subsequent
// explicit request for this exact revision can acquire acknowledgement rights.
async function captureDocument(session: OfficeDocumentSession, remote: OfficeRemoteSession, purpose: 'reading' | 'commit' = 'commit') {
  if (!remote.embeddedOrigin) return requestSnapshot(remote, true, undefined, purpose);
  const instance = session.instance;
  if (session.remote !== remote || !instance?.flushDraft) throw new OfficeDocumentError(409, 'editor-unavailable');
  const revision = await instance.flushDraft(purpose);
  if (session.remote !== remote || instance !== session.instance) throw new OfficeDocumentError(409, 'session-replaced');
  return requestSnapshot(remote, false, revision, purpose);
}

/** Obtain the exact service revision used by both the reading projection and
 * the ruler. Force-save here only assembles a durable service draft; no
 * attachment write or acknowledgement is allowed in this path. */
export function refreshOfficeDocumentSnapshot(session: OfficeDocumentSession, savedRevision?: string): Promise<OfficeDocumentSnapshot | undefined> {
  if (session.readingTask) return session.readingTask;
  const remote = session.remote;
  if (!remote || session.status !== 'ready' || session.conflict || session.saving) return Promise.resolve(undefined);
  if (!savedRevision && session.readingSnapshot && session.readingEpoch === session.epoch
    && session.readingSnapshot.baseRevision === remote.baseRevision) return Promise.resolve(session.readingSnapshot);
  if (session.readingError !== undefined) { session.readingError = undefined; emit(); }
  const generation = session.generation;
  const source = session.attachment;
  let epoch = session.epoch;
  const current = () => {
    const attachment = currentAttachment(session);
    return generation === session.generation && session.remote === remote && !session.revoked && !session.conflict && !session.saving
      && !!attachment && (session.readOnly || !attachment.documentFrozen) && sameSource(source, attachment)
      && session.epoch === epoch && !session.pendingInput;
  };
  const task = (async () => {
    await waitForSentInput(session);
    while (session.sourceCheck) await session.sourceCheck;
    epoch = session.epoch;
    if (!current()) {
      // A project switch can unmount the host before the timer fires.
      // Checkpoint its own draft without touching the new project's state.
      if (remote.embeddedOrigin && generation === session.generation && session.remote === remote
        && !session.readOnly && !session.revoked && !session.saving && session.dirty && !currentAttachment(session)) {
        await session.instance?.flushDraft?.('reading');
      }
      return;
    }
    const snapshot = !savedRevision && !session.readOnly && session.dirty
      ? await captureDocument(session, remote, 'reading') : await requestSnapshot(remote, false, savedRevision, 'reading');
    if (!current()) return;
    if (!session.readOnly && attachmentOfficeFormat(source) === 'docx') {
      const index = session.highlightIndex ??= createOfficeHighlightIndex(session.attachment);
      if (!(await index.read(snapshot, () => current() && session.highlightIndex === index))) return;
    }
    if (!current()) return;
    session.readingSnapshot = snapshot;
    session.readingError = undefined;
    remote.draftRevision = snapshot.draftRevision;
    // A previously assembled revision cannot prove that newer browser edits
    // were included. A force-save or a recovered session can settle the epoch.
    if (!savedRevision || !session.dirty || epoch === 0) session.readingEpoch = epoch;
    emit();
    return snapshot;
  })().catch(error => {
    if (generation === session.generation && session.remote === remote) {
      session.readingError = error;
      emit();
    }
    throw error;
  }).finally(() => {
    if (session.readingTask === task) {
      session.readingTask = undefined;
      // Edits arriving during extraction need a new snapshot, not publication
      // of the earlier paragraph coordinates under the latest document.
      if (session.epoch !== epoch) scheduleOfficeReading(session);
    }
  });
  session.readingTask = task;
  return task;
}

export function startOfficeSession(session: OfficeDocumentSession, suppliedRemote?: OfficeRemoteSession, targetPage?: number): Promise<void> {
  if (session.closing) return Promise.resolve();
  if (session.starting) return session.starting;
  if (session.instance && session.status === 'ready' && !session.revoked) return Promise.resolve();
  // An error must not destroy pending browser input. The native editor keeps
  // its own recovery UI; a retry may only recreate a clean, failed startup.
  if (session.instance && session.pendingInput) {
    session.error = new OfficeDocumentError(409, 'unsent-input');
    if (session.revoked) session.status = 'error';
    emit();
    return Promise.resolve();
  }
  if (session.instance) { session.instance.destroyEditor(); session.instance = undefined; }
  session.revoked = false;
  const generation = ++session.generation;
  const attachment = session.attachment;
  session.status = 'loading';
  session.saveFailed = false;
  session.error = undefined;
  clearTimeout(session.readyTimer);
  emit();
  const task = (async () => {
    const content = suppliedRemote ? '' : await loadDocumentContent(attachment);
    if (!suppliedRemote && !content) throw new Error('Document bytes are unavailable');
    const remote = suppliedRemote ?? await openOfficeDocument({
      scope: { projectId: session.projectId, nodeId: attachment.officeNodeId ?? session.nodeId, attachmentId: attachment.officeFileId ?? attachment.id, fileId: attachment.officeFileId ?? attachment.id,
        namespace: diskStorageNamespace() === 'browser' ? browserNamespace() : diskStorageNamespace() },
      name: attachment.name, content, mode: session.readOnly ? 'view' : 'edit',
      lang: useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en',
    });
    if (generation !== session.generation) return;
    session.remote = remote;
    const api = remote.embeddedOrigin ? undefined : await loadOfficeApi(remote.apiUrl);
    if (generation !== session.generation) return;
    sourceDigests.set(attachment, remote.baseRevision);
    session.recoveredDraft = remote.recoveredDraft;
    session.dirty ||= !session.readOnly && remote.recoveredDraft;
    const mount = document.createElement('div');
    mount.id = `office-document-${crypto.randomUUID()}`;
    session.root.replaceChildren(mount);
    const current = () => generation === session.generation;
    const ready = () => {
      if (!current()) return;
      clearTimeout(session.readyTimer);
      session.readyTimer = undefined;
      session.status = 'ready';
      if (session.slides && targetPage) {
        session.slides.select(targetPage);
        // Embedded editors accept navigation only after their document-ready event.
        if (targetPage > 1) requestAnimationFrame(() => {
          if (current() && session.status === 'ready') void session.instance?.navigate?.({ page: targetPage }).catch(() => {});
        });
      }
      session.root.querySelectorAll('iframe').forEach(iframe => { iframe.title = attachment.name; iframe.tabIndex = 0; });
      if (!session.readOnly) pollOfficeStatus(session, generation);
      if (remote.recoveredDraft) void refreshOfficeDocumentSnapshot(session, remote.draftRevision).catch(() => {});
      emit();
      // An explicit open may wait for a slow service. Return focus only while
      // the person is still waiting in that host, never after another action.
      if (session.owner && document.activeElement === session.owner) requestAnimationFrame(() => {
        if (current() && session.owner && document.activeElement === session.owner && !session.root.hidden) {
          session.root.querySelector('iframe')?.focus({ preventScroll: true });
        }
      });
    };
    let initialized = false;
    const events: Record<string, (event: OfficeEvent) => void> = {
      onDocumentReady: async () => {
        if (!current() || initialized) return;
        initialized = true;
        if (api && !session.readOnly && remote.config.document.fileType === 'docx') {
          // The native bridge initializes its own frame. Never reset the
          // user's View choices on a second ready event or a host transfer.
          await window.desktop?.initializeDocxView?.(mount.id, new URL(remote.apiUrl).origin).catch(() => {});
        }
        ready();
      },
      onDocumentStateChange: event => {
        if (!current() || session.readOnly || typeof event.data !== 'boolean') return;
        session.pendingInput = !remote.embeddedOrigin && event.data;
        if (event.data) { session.dirty = true; session.epoch++; session.cardUndo = undefined; }
        // false means sent to the document service, not committed to the canvas.
        scheduleOfficeReading(session);
        emit();
      },
      onError: event => {
        if (!current()) return;
        session.error = event.data;
        if (session.status === 'loading') session.status = 'error';
        clearTimeout(session.readyTimer);
        emit();
      },
      onRequestClose: () => { if (current()) void requestOfficeClose(session); },
      onRequestRefreshFile: () => {
        if (!current()) return;
        session.error = new OfficeDocumentError(409, 'expired-document-key');
        session.status = 'error';
        emit();
      },
    };
    if (api) session.instance = new api.DocEditor(mount.id, { ...remote.config, events });
    else {
      let undoSelection: (() => void) | undefined;
      const editor = await createEmbeddedEditor(mount, remote, {
        ...events,
        onReadingSelection: ({ data }) => {
          if (!current() || !session.owner?.isConnected || session.root.hidden || session.status !== 'ready' ||
            session.conflict || session.revoked || session.closing || !currentAttachment(session)) return;
          const source = materialSource(session.nodeId, session.attachment.id);
          if (!source) return;
          const surface = session.owner.closest('.react-flow__node') ? 'node' : 'detail';
          const { text, ms } = data as { text: string; ms: number };
          undoSelection = readEditedText(source, { text, ms, surface }, session.draftReads ??= new Set());
        },
        onReadingEnd: ({ data }) => {
          if (current() && data === true) undoSelection?.();
          undoSelection = undefined;
        },
        onRequestSave: () => {
          if (!current() || session.readOnly || !session.owner || session.closing) return;
          void saveOfficeSession(session).catch(error => {
            if (current()) { session.saveFailed = true; session.error = error; emit(); }
          });
        },
      });
      if (!current()) { editor.destroyEditor(); return; }
      session.instance = editor;
    }
    if (session.status !== 'ready') session.readyTimer = setTimeout(() => {
      if (!current() || session.status !== 'loading') return;
      session.status = 'error';
      session.error = new OfficeDocumentError(504, 'editor-timeout');
      emit();
    }, 60_000);
    emit();
  })().catch(error => {
    if (generation === session.generation) {
      session.error = error;
      session.status = 'error';
      if (error instanceof OfficeDocumentError && error.recovery) {
        session.recovery = error.recovery;
        session.conflict = true;
        session.dirty = error.recovery.draftRevision !== error.recovery.baseRevision;
      }
      emit();
    }
  }).finally(() => {
    if (session.starting !== task) return;
    session.starting = undefined;
    // A synchronous ready or recovery event can precede completion of startup.
    if (session.status !== 'loading') emit();
  });
  session.starting = task;
  return task;
}

async function waitForSentInput(session: OfficeDocumentSession) {
  if (!session.pendingInput) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { stop(); reject(new OfficeDocumentError(408, 'unsent-input')); }, 15_000);
    const stop = subscribeOfficeDocuments(() => {
      if (session.pendingInput) return;
      clearTimeout(timer); stop(); resolve();
    });
  });
}

function pollOfficeStatus(session: OfficeDocumentSession, generation: number) {
  clearTimeout(session.statusTimer);
  const poll = async () => {
    const remote = session.remote;
    if (!remote || generation !== session.generation || session.readOnly) return;
    try {
      if (session.saving || session.closing) return;
      const baseRevision = remote.baseRevision;
      const status = await officeSessionStatus(remote);
      if (generation !== session.generation || session.saving || session.closing || session.remote !== remote || remote.baseRevision !== baseRevision) return;
      if (status.hasDraft) session.dirty = true;
      const attachment = currentAttachment(session);
      if (status.explicitSaveRevision && status.explicitSaveRevision !== session.nativeSaveFailed
        && attachment && !attachment.documentFrozen && !session.conflict) {
        try { await saveOfficeSession(session, true, status.explicitSaveRevision); }
        catch (error) {
          session.nativeSaveFailed = status.explicitSaveRevision;
          session.saveFailed = true;
          session.error = error;
        }
      } else if (status.hasDraft && !session.pendingInput && !session.conflict) {
        if (session.epoch > 0 && session.readingEpoch !== session.epoch) scheduleOfficeReading(session);
        else if (status.draftRevision !== session.readingSnapshot?.draftRevision) {
          await refreshOfficeDocumentSnapshot(session, status.draftRevision);
        }
      }
      if (session.dirty && !session.pendingInput) scheduleOfficeReading(session);
      emit();
    } catch { /* A transient poll failure cannot discard the native editing session. */ }
    finally {
      if (generation === session.generation) session.statusTimer = setTimeout(() => void poll(), session.owner ? 1500 : 5000);
    }
  };
  session.statusTimer = setTimeout(() => void poll(), 1500);
}

/** A generated file already exists even when the service could not open it.
 * Only the original unopened bytes can be kept without an editor snapshot. */
export function canKeepNewCard(session: OfficeDocumentSession) {
  return !!session.card && session.status === 'error' && !session.readOnly && !isViewerMode
    && !session.remote && !session.recovery && !session.instance && !session.conflict
    && !session.dirty && !session.pendingInput && !session.ackRevision
    && !!cardDraft(session.card)?.file?.content;
}

async function keepNewCard(session: OfficeDocumentSession, card: CardKey) {
  const draft = cardDraft(card);
  const file = draft?.file;
  const generation = session.generation;
  if (!file || currentAttachment(session) !== file || !canKeepNewCard(session)) throw new DocumentSourceError('document.editChanged');
  session.saving = true;
  emit();
  try {
    const patch = await officeRevisionPatch(file, new Blob([decodeBytes(file.content)], { type: sourceMime(file) }));
    if (currentAttachment(session) !== file || generation !== session.generation || !canKeepNewCard(session)
      || cardDraft(card) !== draft) throw new DocumentSourceError('document.editChanged');
    const state = useStore.getState();
    const nodes = publishCard(state.nodes, card, { ...file, ...patch }, draft);
    state.pushHistory();
    useStore.setState({ nodes });
    session.attachment = currentAttachment(session)!;
    finishCard(card, draft);
    state.pushHistory();
  } finally {
    session.saving = false;
    emit();
  }
}

export async function saveOfficeSession(session: OfficeDocumentSession, allowDetached = false, explicitRevision?: string) {
  const card = session.card;
  const draft = card && cardDraft(card);
  if (session.saving || (!session.dirty && !session.ackRevision && !draft)) return;
  if (draft?.title !== undefined && !cardFileName(draft.title, 'pptx')) throw new DocumentSourceError('document.editChanged');
  if (card && !explicitRevision && (session.owner || allowDetached) && canKeepNewCard(session)) return keepNewCard(session, card);
  while (session.sourceCheck) await session.sourceCheck;
  // The server coalesces simultaneous force-saves. Finish an earlier reading
  // snapshot before an explicit save requests its own up-to-date snapshot.
  await session.readingTask?.catch(() => {});
  if (session.saving) return;
  if (!session.remote || session.status !== 'ready' || session.readOnly || isViewerMode
    || (!session.owner && !allowDetached) || session.conflict) throw new DocumentSourceError('document.editChanged');
  const generation = session.generation;
  const remote = session.remote;
  const source = session.attachment;
  const assertCurrent = () => {
    const current = currentAttachment(session);
    if (!current || current.documentFrozen || session.generation !== generation || session.remote !== remote || session.readOnly
      || session.conflict || !sameSource(source, current)) throw new DocumentSourceError('document.editChanged');
  };
  assertCurrent();
  clearTimeout(session.readingTimer);
  session.readingTimer = undefined;
  session.saving = true;
  session.saveFailed = false;
  emit();
  try {
    if (session.ackRevision && session.ackBaseRevision) {
      await acknowledgeOfficeDocument(remote, session.ackRevision, session.ackBaseRevision);
      remote.baseRevision = session.ackRevision;
      remote.draftRevision = session.ackLatestRevision ?? session.ackRevision;
      session.dirty = session.epoch !== session.ackEpoch || session.pendingInput
        || remote.draftRevision !== remote.baseRevision;
      session.ackRevision = undefined;
      session.ackBaseRevision = undefined;
      if (!session.dirty) { session.recoveredDraft = false; session.error = undefined; return; }
    }
    await waitForSentInput(session);
    while (session.sourceCheck) await session.sourceCheck;
    assertCurrent();
    const epoch = session.epoch;
    // A native Save callback identifies an immutable snapshot. A subsequent
    // draft assembly tells us whether the user has already continued typing;
    // those later changes remain drafts and never enter this explicit save.
    const snapshot = explicitRevision ? await requestSnapshot(remote, false, explicitRevision) : await captureDocument(session, remote);
    const latest = explicitRevision ? await captureDocument(session, remote) : snapshot;
    while (session.sourceCheck) await session.sourceCheck;
    assertCurrent();
    const blob = new Blob([decodeBytes(snapshot.content)], { type: sourceMime(source) });
    const indexedSource = session.highlightIndex ? { ...source, documentHighlights: session.highlightIndex.marks() } : source;
    const [patch, { saveNodeFile }] = await Promise.all([officeRevisionPatch(indexedSource, blob), import('./node-files')]);
    while (session.sourceCheck) await session.sourceCheck;
    assertCurrent();
    const publish = (diskRevision?: string) => {
      if (!card) patch.nodeFileRevision = diskRevision;
      session.attachment = { ...currentAttachment(session)!, ...patch };
      sourceDigests.set(session.attachment, snapshot.draftRevision);
      session.ackRevision = snapshot.draftRevision;
      session.ackBaseRevision = snapshot.baseRevision;
      session.ackEpoch = epoch;
      session.ackLatestRevision = latest.draftRevision;
      const state = useStore.getState();
      state.pushHistory();
      const before = sourceBeforeSave(session.nodeId, source.id, session.draftReads);
      if (card) {
        useStore.setState({ nodes: publishCard(state.nodes, card, session.attachment, draft) });
        session.cardUndo = undefined;
        finishCard(card, draft);
      } else state.setAttachmentData(session.nodeId, source.id, patch);
      const published = currentAttachment(session);
      if (published) {
        sourceDigests.set(published, snapshot.draftRevision);
        session.attachment = published;
        session.highlightIndex?.saved(published, snapshot.draftRevision);
        publishTextReads(before, session.draftReads ?? new Set());
      }
      session.readingSnapshot = { ...snapshot, baseRevision: snapshot.draftRevision };
      session.readingError = undefined;
      session.readingEpoch = epoch;
      state.pushHistory();
    };
    if (card) publish();
    else await saveNodeFile(session.projectId, session.nodeId, source, snapshot.content, assertCurrent, publish);
    await acknowledgeOfficeDocument(remote, snapshot.draftRevision, snapshot.baseRevision);
    session.ackRevision = undefined;
    session.ackBaseRevision = undefined;
    remote.baseRevision = snapshot.draftRevision;
    remote.draftRevision = latest.draftRevision;
    session.dirty = session.epoch !== epoch || session.pendingInput || latest.draftRevision !== snapshot.draftRevision;
    if (session.dirty) session.readingEpoch = undefined;
    session.recoveredDraft = false;
    session.error = undefined;
    session.nativeSaveFailed = undefined;
  } catch (error) {
    session.saveFailed = true;
    session.error = error;
    throw error;
  } finally {
    session.saving = false;
    scheduleOfficeReading(session);
    scheduleRelease(session);
    emit();
  }
}

export async function exportOfficeSession(session: OfficeDocumentSession) {
  if (session.saving) return;
  const source = session.attachment;
  let content: string;
  // A download needs the bytes only. It must not issue a revision for acknowledgement.
  if (session.recovery && !session.remote) content = (await requestSnapshot(session.recovery, false, undefined, 'reading')).content;
  else if (session.dirty) {
    if (!session.remote || session.status !== 'ready') throw new OfficeDocumentError(409, 'editor-unavailable');
    await waitForSentInput(session);
    content = session.instance?.exportLocalCopy
      ? await session.instance.exportLocalCopy()
      : (await captureDocument(session, session.remote, 'reading')).content;
  } else content = await loadDocumentContent(source);
  if (!content) throw new Error('Document bytes are unavailable');
  const url = URL.createObjectURL(new Blob([decodeBytes(content)], { type: sourceMime(source) }));
  const link = document.createElement('a');
  link.href = url;
  link.download = source.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export interface CardSnapshot extends OfficeDocumentSnapshot {
  epoch: number;
  generation: number;
  page: number;
  selection?: string;
}

export function cardIsCurrent(session: OfficeDocumentSession, basis: Pick<CardSnapshot, 'epoch' | 'generation'>) {
  const file = currentAttachment(session);
  return !!(session.card && file && sameSource(session.attachment, file) && session.owner && session.remote
    && !session.readOnly && !file.documentFrozen && !session.conflict && !session.revoked && !session.closing
    && !session.saving && !session.pendingInput && !session.ackRevision && !session.sourceCheck
    && session.status === 'ready' && session.epoch === basis.epoch && session.generation === basis.generation);
}

/** Read the live document at send time without publishing a file or authorizing a save. */
export async function readOfficeCard(session: OfficeDocumentSession): Promise<CardSnapshot> {
  const { epoch, generation } = session;
  const check = () => {
    if (!cardIsCurrent(session, { epoch, generation })) throw new DocumentSourceError('document.editChanged');
  };
  await waitForSentInput(session);
  await session.readingTask;
  check();
  const selected = await session.instance?.getSelection?.().catch(() => undefined);
  check();
  const remote = session.remote!;
  const snapshot = remote.embeddedOrigin || session.dirty ? await captureDocument(session, remote, 'reading')
    : await requestSnapshot(remote, false, undefined, 'reading');
  check();
  session.readingSnapshot = snapshot;
  session.readingEpoch = epoch;
  remote.draftRevision = snapshot.draftRevision;
  return { ...snapshot, epoch, generation, page: selected?.page ?? session.slides?.current ?? 1, selection: selected?.text };
}

interface CardReplacement {
  basis: CardSnapshot;
  content: string;
  page: number;
  current: () => boolean;
  undo?: boolean;
}

export async function reopenOfficeSession(session: OfficeDocumentSession, edit?: CardReplacement) {
  const access = session.remote ?? session.recovery;
  const source = currentAttachment(session);
  if (!access || !source || session.readOnly || source.documentFrozen || session.saving || isViewerMode) {
    throw new DocumentSourceError('document.editChanged');
  }
  const previousStatus = session.status;
  const generation = session.generation;
  if (edit && (!edit.current() || !cardIsCurrent(session, edit.basis))) throw new DocumentSourceError('document.editChanged');
  const assertCurrent = () => {
    const current = currentAttachment(session);
    if (!current || !sameSource(source, current) || current.documentFrozen || session.generation !== generation
      || (edit && (!edit.current() || session.epoch !== edit.basis.epoch || session.pendingInput))) {
      throw new DocumentSourceError('document.editChanged');
    }
  };
  session.saving = true;
  session.reopening = true;
  // This is explicit navigation to a different saved document revision. Keep
  // the old frame alive, but stop presenting it while its input is retained.
  session.status = 'loading';
  session.root.style.visibility = 'hidden';
  emit();
  try {
    await waitForSentInput(session);
    assertCurrent();
    const prior = edit?.basis ?? (session.remote && previousStatus === 'ready'
      ? await captureDocument(session, session.remote) : await requestSnapshot(access, false));
    const content = edit?.content ?? await loadDocumentContent(source);
    assertCurrent();
    if (!content) throw new Error('Document bytes are unavailable');
    if (!edit && !session.retainedDrafts.some(draft => draft.access.id === access.id && draft.revision === prior.draftRevision)) {
      session.retainedDrafts.push({ access: { id: access.id, clientToken: access.clientToken,
        baseRevision: prior.baseRevision, draftRevision: prior.draftRevision }, revision: prior.draftRevision, name: session.attachment.name });
    }
    const remote = await reopenOfficeDocument(access, { name: source.name, content,
      lang: useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en', expectedBaseRevision: prior.baseRevision,
      expectedDraftRevision: prior.draftRevision, ...(edit && { asDraft: true }) });
    // The server has already switched its slot. Keep that new capability even
    // if the canvas changed meanwhile; its stale source stays a conflict and
    // can be reopened again. No saved canvas bytes are written by this action.
    const current = currentAttachment(session);
    const sourceChanged = !current || !sameSource(source, current) || !!current.documentFrozen;
    destroyNative(session);
    session.attachment = source;
    session.remote = remote;
    session.recovery = undefined;
    session.dirty = false;
    session.pendingInput = false;
    session.conflict = sourceChanged;
    session.recoveredDraft = false;
    session.epoch = 0;
    session.ackRevision = undefined;
    session.ackBaseRevision = undefined;
    session.nativeSaveFailed = undefined;
    session.error = undefined;
    await startOfficeSession(session, remote, edit?.page);
    if (edit && session.remote === remote) {
      session.recoveredDraft = false;
      if (!edit.undo && !session.epoch) {
        session.cardUndo = { content: edit.basis.content, page: edit.basis.page, generation: session.generation, epoch: session.epoch };
      }
    }
  } catch (error) {
    if (session.generation === generation) session.status = previousStatus;
    session.error = error;
    throw error;
  } finally {
    session.saving = false;
    session.reopening = false;
    emit();
  }
}

export async function exportRetainedOfficeDraft(session: OfficeDocumentSession, index: number) {
  const retained = session.retainedDrafts[index];
  if (!retained) return;
  const snapshot = await requestSnapshot(retained.access, false, retained.revision, 'reading');
  const url = URL.createObjectURL(new Blob([decodeBytes(snapshot.content)], { type: sourceMime(session.attachment) }));
  const link = document.createElement('a');
  link.href = url;
  link.download = retained.name.replace(/\.(docx|xlsx|pptx)$/i, `-draft-${index + 1}.$1`);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The old host retired its view capabilities during the mode change. Keep
 * the file cards and let any visible read-only frame bind to the new host. */
export function resetOfficeViews() {
  for (const session of sessions.values()) {
    if (!session.readOnly || session.status === 'idle') continue;
    destroyNative(session);
    session.error = undefined;
    if (session.owner) void startOfficeSession(session);
  }
  emit();
}

export function officeStatusLabel(session: OfficeDocumentSession, reading = false) {
  if (session.closing) return 'officeDocument.closing';
  if (session.saving) return 'officeDocument.saving';
  if (session.conflict) return 'officeDocument.changed';
  if (session.reopening || session.status === 'loading') return 'officeDocument.loading';
  if (session.status === 'error') return session.dirty ? 'officeDocument.disconnected' : 'officeDocument.failedStart';
  if (session.pendingInput) return 'officeDocument.sending';
  if (session.saveFailed) return 'officeDocument.unsaved';
  if (session.dirty || session.ackRevision) return reading ? 'officeDocument.readingDraft' : 'officeDocument.draft';
  return session.status === 'ready' ? 'officeDocument.saved' : 'officeDocument.reading';
}

function pendingCard(session: OfficeDocumentSession) {
  const draft = session.card && cardDraft(session.card);
  return !!draft && (draft.title !== undefined || !!draft.generated);
}

export const pendingOfficeSessions = () => [...sessions.values()].filter(session => !session.readOnly
  && (session.dirty || session.pendingInput || session.saving || session.ackRevision || session.closing || pendingCard(session)));

export const activeOfficeSessions = () => [...sessions.values()].filter(session => !session.readOnly
  && (session.status !== 'idle' || session.closing || session.saving || session.dirty || session.ackRevision));

export function findOfficeSession(projectId: string, attachment: Attachment) {
  return sessions.get(sessionKey(projectId, attachment, false));
}

type CloseDecision = 'save' | 'discard' | 'cancel';
let review: { session: OfficeDocumentSession; decide: (choice: CloseDecision) => void } | undefined;
export const officeCloseReview = () => review;

// Only one file can occupy the confirmation layer. Its reservation starts
// before the remote status check, before the confirmation is visible.
export function canRequestOfficeClose(session: OfficeDocumentSession): boolean {
  if (review || session.saving || session.starting || session.status === 'loading') return false;
  for (const current of sessions.values()) if (current.closing) return false;
  return true;
}

/** Keep the frame and its undo stack alive until the host has retired the
 * exact reviewed revisions. A stale callback must never revive a discard. */
export async function requestOfficeClose(session: OfficeDocumentSession, confirmCardRemoval?: () => Promise<boolean>): Promise<boolean> {
  if (!canRequestOfficeClose(session)) return false;
  if (confirmCardRemoval && !session.card) return false;
  if (session.readOnly) {
    hideOfficeSession(session);
    destroyNative(session);
    emit();
    return true;
  }
  session.closing = true;
  session.root.inert = true;
  clearTimeout(session.readingTimer);
  session.readingTimer = undefined;
  emit();
  const generation = session.generation;
  try {
    await session.readingTask?.catch(() => {});
    const remote = session.remote ?? session.recovery;
    const status = remote && await officeSessionStatus(remote);
    if (generation !== session.generation || session.saving || review) return false;
    if (status?.hasDraft) session.dirty = true;
    const epoch = session.epoch;
    let choice: CloseDecision | undefined;
    const draft = session.card && cardDraft(session.card);
    if (confirmCardRemoval) {
      if (!await confirmCardRemoval()) return false;
      choice = 'discard';
    } else if (session.dirty || session.pendingInput || session.ackRevision || pendingCard(session)) {
      choice = await new Promise<CloseDecision>(resolve => {
        review = { session, decide: value => { review = undefined; resolve(value); emit(); } };
        emit();
      });
      if (choice === 'cancel') return false;
    }
    const requireCurrent = () => {
      if (generation !== session.generation || session.epoch !== epoch || session.saving
        || (session.card && choice === 'discard' && draft !== cardDraft(session.card))
        || remote !== (session.remote ?? session.recovery)) throw new DocumentSourceError('document.editChanged');
    };
    requireCurrent();
    if (choice === 'save') {
      await saveOfficeSession(session, true);
      requireCurrent();
      if (session.dirty || session.pendingInput || session.ackRevision) throw new DocumentSourceError('document.editChanged');
    }
    if (remote && status) {
      const revisions = choice === 'save' ? await officeSessionStatus(remote) : status;
      requireCurrent();
      await closeOfficeDocument(remote, revisions, choice === 'discard');
    }
    if (session.card && choice === 'discard' && draft === cardDraft(session.card)) finishCard(session.card, draft);
    hideOfficeSession(session);
    destroyNative(session);
    Object.assign(session, {
      recovery: undefined, dirty: false, pendingInput: false, conflict: false, recoveredDraft: false,
      epoch: 0, ackRevision: undefined, ackBaseRevision: undefined, nativeSaveFailed: undefined, saveFailed: false, error: undefined,
    });
    const current = currentAttachment(session);
    if (current) session.attachment = current;
    return true;
  } catch {
    toast('error', t('officeDocument.closeFailed'));
    return false;
  } finally {
    session.closing = false;
    session.root.inert = false;
    scheduleOfficeReading(session);
    scheduleRelease(session);
    emit();
  }
}

export async function prepareOfficeFreeze(projectId: string, nodeId: string, attachmentId: string,
  saveDraft: boolean, commit: () => void): Promise<'frozen' | 'needs-save'> {
  const attachment = useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments?.find(item => item.id === attachmentId);
  const session = attachment && findOfficeSession(projectId, attachment);
  if (session?.saving || session?.closing || session?.starting || session?.status === 'loading') {
    throw new DocumentSourceError('document.freezeWhileSaving');
  }
  if (session && (session.conflict || session.recovery)) throw new DocumentSourceError('document.editChanged');
  if (session && (session.dirty || session.pendingInput || session.ackRevision)) {
    if (!saveDraft) return 'needs-save';
    await saveOfficeSession(session, true);
  }
  // Freeze may close only a clean capability. A newly arrived change must
  // not be discarded on the strength of the earlier save confirmation.
  const verify = () => {
    const projects = useProjects.getState();
    const current = useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments?.find(item => item.id === attachmentId);
    if (!current || projects.switching || (projects.activeId ?? 'default') !== projectId
      || session !== findOfficeSession(projectId, current)
      || (session && (session.dirty || session.saving || session.pendingInput || session.ackRevision || session.conflict))) {
      throw new DocumentSourceError('document.editChanged');
    }
  };
  verify();
  if (session) {
    session.closing = true;
    session.root.inert = true;
    emit();
    try {
      await session.readingTask?.catch(() => {});
      const remote = session.remote;
      if (remote) {
        const status = await officeSessionStatus(remote);
        verify();
        if (status.hasDraft || session.remote !== remote) throw new DocumentSourceError('document.editChanged');
        await closeOfficeDocument(remote, status, false);
      }
      verify();
      hideOfficeSession(session);
      destroyNative(session);
    } finally {
      session.closing = false;
      session.root.inert = false;
      scheduleRelease(session);
      scheduleOfficeReading(session);
      emit();
    }
  }
  commit();
  return 'frozen';
}

const beforeUnload = (event: BeforeUnloadEvent) => {
  if (pendingOfficeSessions().length) blockWindowUnload(event);
};
window.addEventListener('beforeunload', beforeUnload);
if (import.meta.hot) import.meta.hot.dispose(() => {
  window.removeEventListener('beforeunload', beforeUnload);
  sessions.forEach(session => {
    clearTimeout(session.releaseTimer);
    clearTimeout(session.readyTimer);
    clearTimeout(session.statusTimer);
    clearTimeout(session.readingTimer);
    session.highlightIndex?.dispose();
    session.stopPlacement?.();
    session.instance?.destroyEditor();
    session.root.remove();
  });
  sessions.clear();
});
