import type { Attachment } from '../types';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { decodeBytes, loadDocumentContent } from './attachment-vault';
import { browserNamespace } from './managed-document-file';
import { diskStorageNamespace } from './disk-storage';
import { DOCX_MIME_TYPE } from './document-copy';
import { DocumentSourceError } from './document-errors';
import { docxRevisionPatch } from './node-file-edits';
import { isViewerMode } from './viewer';
import { blockWindowUnload } from './window-exit';
import { createOfficeHighlightIndex } from './office-document-highlights';
import {
  acknowledgeOfficeDocument, loadOfficeApi, officeDocumentSnapshot as requestSnapshot, officeSessionStatus, openOfficeDocument, reopenOfficeDocument,
  OfficeDocumentError, type NativeOfficeEditor, type OfficeDocumentSnapshot, type OfficeRecoverySession, type OfficeRemoteSession,
} from './office-document-client';

export interface OfficeDocumentSession {
  key: string;
  projectId: string;
  nodeId: string;
  attachment: Attachment;
  readOnly: boolean;
  root: HTMLDivElement;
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
  revoked?: boolean;
  sourceCheck?: Promise<void>;
  sourceCandidate?: Attachment;
  sourceCheckVersion?: number;
  /** Last assembled revision for reading; it never replaces the canonical attachment. */
  readingSnapshot?: OfficeDocumentSnapshot;
  readingError?: unknown;
  readingEpoch?: number;
  readingTask?: Promise<OfficeDocumentSnapshot | undefined>;
  readingTimer?: ReturnType<typeof setTimeout>;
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
const sessionKey = (projectId: string, nodeId: string, attachmentId: string, readOnly: boolean) =>
  JSON.stringify([projectId, nodeId, attachmentId, readOnly ? 'view' : 'edit']);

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
  return useStore.getState().nodes.find(node => node.id === session.nodeId)?.data.attachments?.find(att => att.id === session.attachment.id);
}

export function getOfficeSession(projectId: string, nodeId: string, attachment: Attachment, readOnly = false) {
  const key = sessionKey(projectId, nodeId, attachment.id, readOnly);
  const existing = sessions.get(key);
  if (existing) return existing;
  const root = document.createElement('div');
  root.className = 'office-native-frame nodrag nopan nowheel';
  root.dataset.officeFrame = attachment.id;
  root.dataset.typeSurface = 'native-document';
  root.hidden = true;
  // The iframe is appended here once. Reparenting an iframe recreates its
  // browsing context, so reader/canvas switches only change its placement.
  document.body.append(root);
  const session: OfficeDocumentSession = {
    key, projectId, nodeId, attachment, readOnly, root, hosts: new Set(), owner: null,
    status: 'idle', dirty: false, pendingInput: false, saving: false, conflict: false,
    recoveredDraft: false, retainedDrafts: [], epoch: 0, generation: 0,
  };
  sessions.set(key, session);
  return session;
}

function destroyNative(session: OfficeDocumentSession) {
  session.generation++;
  clearTimeout(session.readingTimer);
  session.readingTimer = undefined;
  session.readingTask = undefined;
  session.readingEpoch = undefined;
  session.readingSnapshot = undefined;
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
  if (session.owner || session.dirty || session.pendingInput || session.saving || session.ackRevision) return;
  session.releaseTimer = setTimeout(() => {
    if (session.owner || session.dirty || session.pendingInput || session.saving || session.ackRevision) return;
    destroyNative(session);
    session.stopPlacement?.();
    if (!session.hosts.size) { session.root.remove(); sessions.delete(session.key); }
    emit();
  }, 60_000);
}

/** Keep the native viewport at the document host, including nested clipping. */
function placeOfficeFrame(session: OfficeDocumentSession, host: HTMLElement) {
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
    for (const ancestor of ancestors) {
      const style = getComputedStyle(ancestor);
      if (style.display === 'none' || style.visibility === 'hidden') { right = left; break; }
      const clipX = /(auto|scroll|hidden|clip)/.test(style.overflowX);
      const clipY = /(auto|scroll|hidden|clip)/.test(style.overflowY);
      if (!clipX && !clipY) continue;
      const clip = ancestor.getBoundingClientRect();
      if (clipX) { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
      if (clipY) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
    }
    if (right <= left || bottom <= top || width <= 0 || height <= 0) { session.root.hidden = true; return; }
    const scaleX = box.width / width, scaleY = box.height / height;
    const reader = host.closest('[data-material-reader]');
    const readerZ = reader ? Number.parseInt(getComputedStyle(reader).zIndex, 10) : 0;
    Object.assign(session.root.style, {
      // CSS zoom on this fixed root cancels the application's body density.
      // Its coordinates are screen pixels; transform carries only the host's
      // canvas scale, so the iframe keeps the browser's device pixel ratio.
      left: `${box.left}px`, top: `${box.top}px`,
      width: `${width}px`, height: `${height}px`,
      transform: `scale(${scaleX}, ${scaleY})`,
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
  if (!session.hosts.has(host)) return;
  clearTimeout(session.releaseTimer);
  if (session.owner === host) return;
  session.stopPlacement?.();
  session.owner = host;
  session.stopPlacement = placeOfficeFrame(session, host);
  emit();
}

export function attachOfficeHost(session: OfficeDocumentSession, host: HTMLElement, activate: boolean) {
  session.hosts.add(host);
  clearTimeout(session.releaseTimer);
  if (activate) claimOfficeHost(session, host);
  return () => {
    session.hosts.delete(host);
    if (session.owner === host) {
      session.stopPlacement?.();
      session.stopPlacement = undefined;
      session.owner = null;
      session.root.hidden = true;
      // A remaining mounted host can reclaim the same native frame without
      // recreating it. Do not activate an unopened canvas preview implicitly.
    }
    scheduleRelease(session);
    emit();
  };
}

export function hideOfficeSession(session: OfficeDocumentSession, owner?: HTMLElement | null) {
  if (owner && session.owner !== owner) return;
  session.stopPlacement?.();
  session.stopPlacement = undefined;
  session.owner = null;
  session.root.hidden = true;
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
  clearTimeout(session.readingTimer);
  session.readingTimer = undefined;
  if (session.readOnly || session.revoked || session.pendingInput || session.saving || session.conflict || !session.dirty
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
    if (!current()) return;
    const snapshot = await requestSnapshot(remote, !savedRevision && !session.readOnly && session.dirty, savedRevision, 'reading');
    if (!current()) return;
    if (!session.readOnly) {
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

export function startOfficeSession(session: OfficeDocumentSession, suppliedRemote?: OfficeRemoteSession): Promise<void> {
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
  session.error = undefined;
  clearTimeout(session.readyTimer);
  emit();
  const task = (async () => {
    const content = suppliedRemote ? '' : await loadDocumentContent(attachment);
    if (!suppliedRemote && !content) throw new Error('Document bytes are unavailable');
    const remote = suppliedRemote ?? await openOfficeDocument({
      scope: { projectId: session.projectId, nodeId: session.nodeId, attachmentId: attachment.id,
        namespace: diskStorageNamespace() === 'browser' ? browserNamespace() : diskStorageNamespace() },
      name: attachment.name, content, mode: session.readOnly ? 'view' : 'edit',
      lang: useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en',
    });
    const api = await loadOfficeApi(remote.apiUrl);
    if (generation !== session.generation) return;
    sourceDigests.set(attachment, remote.baseRevision);
    session.remote = remote;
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
    session.instance = new api.DocEditor(mount.id, {
      ...remote.config,
      events: {
        onDocumentReady: ready,
        onDocumentStateChange: event => {
          if (!current() || session.readOnly || typeof event.data !== 'boolean') return;
          session.pendingInput = event.data;
          if (event.data) { session.dirty = true; session.epoch++; }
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
        onRequestClose: () => { if (current()) hideOfficeSession(session); },
        onRequestRefreshFile: () => {
          if (!current()) return;
          session.error = new OfficeDocumentError(409, 'expired-document-key');
          session.status = 'error';
          emit();
        },
      },
    });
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
  }).finally(() => { if (session.starting === task) session.starting = undefined; });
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
      if (session.saving) return;
      const baseRevision = remote.baseRevision;
      const status = await officeSessionStatus(remote);
      if (generation !== session.generation || session.saving || session.remote !== remote || remote.baseRevision !== baseRevision) return;
      if (status.hasDraft) session.dirty = true;
      const attachment = currentAttachment(session);
      if (status.explicitSaveRevision && status.explicitSaveRevision !== session.nativeSaveFailed
        && attachment && !attachment.documentFrozen && !session.conflict) {
        try { await saveOfficeSession(session, true, status.explicitSaveRevision); }
        catch (error) {
          session.nativeSaveFailed = status.explicitSaveRevision;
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

export async function saveOfficeSession(session: OfficeDocumentSession, allowDetached = false, explicitRevision?: string) {
  if (session.saving || (!session.dirty && !session.ackRevision)) return;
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
    const snapshot = explicitRevision ? await requestSnapshot(remote, false, explicitRevision) : await requestSnapshot(remote, true);
    const latest = explicitRevision ? await requestSnapshot(remote, true) : snapshot;
    while (session.sourceCheck) await session.sourceCheck;
    assertCurrent();
    const blob = new Blob([decodeBytes(snapshot.content)], { type: DOCX_MIME_TYPE });
    const indexedSource = session.highlightIndex ? { ...source, documentHighlights: session.highlightIndex.marks() } : source;
    const [patch, { saveNodeFile }] = await Promise.all([docxRevisionPatch(indexedSource, blob), import('./node-files')]);
    while (session.sourceCheck) await session.sourceCheck;
    assertCurrent();
    await saveNodeFile(session.projectId, session.nodeId, source, snapshot.content, assertCurrent, diskRevision => {
      patch.nodeFileRevision = diskRevision;
      session.attachment = { ...currentAttachment(session)!, ...patch };
      sourceDigests.set(session.attachment, snapshot.draftRevision);
      session.ackRevision = snapshot.draftRevision;
      session.ackBaseRevision = snapshot.baseRevision;
      session.ackEpoch = epoch;
      session.ackLatestRevision = latest.draftRevision;
      const state = useStore.getState();
      state.pushHistory();
      state.setAttachmentData(session.nodeId, source.id, patch);
      const published = currentAttachment(session);
      if (published) {
        sourceDigests.set(published, snapshot.draftRevision);
        session.attachment = published;
        session.highlightIndex?.saved(published, snapshot.draftRevision);
      }
      session.readingSnapshot = { ...snapshot, baseRevision: snapshot.draftRevision };
      session.readingError = undefined;
      session.readingEpoch = epoch;
      state.pushHistory();
    });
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
  if (session.recovery && !session.remote) content = (await requestSnapshot(session.recovery, false)).content;
  else if (session.dirty) {
    if (!session.remote || session.status !== 'ready') throw new OfficeDocumentError(409, 'editor-unavailable');
    await waitForSentInput(session);
    content = (await requestSnapshot(session.remote, true)).content;
  } else content = await loadDocumentContent(source);
  if (!content) throw new Error('Document bytes are unavailable');
  const url = URL.createObjectURL(new Blob([decodeBytes(content)], { type: DOCX_MIME_TYPE }));
  const link = document.createElement('a');
  link.href = url;
  link.download = source.name.replace(/\.docx$/i, '') + '.docx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function reopenOfficeSession(session: OfficeDocumentSession) {
  const access = session.remote ?? session.recovery;
  const source = currentAttachment(session);
  if (!access || !source || session.readOnly || source.documentFrozen || session.saving || isViewerMode) {
    throw new DocumentSourceError('document.editChanged');
  }
  const previousStatus = session.status;
  const generation = session.generation;
  const assertCurrent = () => {
    const current = currentAttachment(session);
    if (!current || !sameSource(source, current) || current.documentFrozen || session.generation !== generation) {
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
    const prior = await requestSnapshot(access, !!session.remote && previousStatus === 'ready');
    const content = await loadDocumentContent(source);
    assertCurrent();
    if (!content) throw new Error('Document bytes are unavailable');
    if (!session.retainedDrafts.some(draft => draft.access.id === access.id && draft.revision === prior.draftRevision)) {
      session.retainedDrafts.push({ access: { id: access.id, clientToken: access.clientToken,
        baseRevision: prior.baseRevision, draftRevision: prior.draftRevision }, revision: prior.draftRevision, name: session.attachment.name });
    }
    const remote = await reopenOfficeDocument(access, { name: source.name, content,
      lang: useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en', expectedBaseRevision: prior.baseRevision });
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
    await startOfficeSession(session, remote);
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
  const snapshot = await requestSnapshot(retained.access, false, retained.revision);
  const url = URL.createObjectURL(new Blob([decodeBytes(snapshot.content)], { type: DOCX_MIME_TYPE }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${retained.name.replace(/\.docx$/i, '')}-draft-${index + 1}.docx`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const pendingOfficeSessions = () => [...sessions.values()].filter(session => !session.readOnly
  && (session.dirty || session.pendingInput || session.saving || session.ackRevision));

export async function prepareOfficeFreeze(projectId: string, nodeId: string, attachmentId: string,
  saveDraft: boolean, commit: () => void): Promise<'frozen' | 'needs-save'> {
  const session = sessions.get(sessionKey(projectId, nodeId, attachmentId, false));
  if (session?.saving) throw new DocumentSourceError('document.freezeWhileSaving');
  if (session && (session.dirty || session.pendingInput || session.ackRevision)) {
    if (!saveDraft) return 'needs-save';
    await saveOfficeSession(session, true);
    if (session.dirty || session.pendingInput || session.ackRevision) throw new DocumentSourceError('document.editChanged');
  }
  const projects = useProjects.getState();
  if (projects.switching || (projects.activeId ?? 'default') !== projectId
    || !useStore.getState().nodes.find(node => node.id === nodeId)?.data.attachments?.some(attachment => attachment.id === attachmentId)) {
    throw new DocumentSourceError('document.editChanged');
  }
  commit();
  if (session) {
    // Freezing has already required every local draft to be committed. End
    // this edit capability now; a later thaw creates a fresh native frame.
    // Delayed callbacks remain isolated server drafts, never frozen-file writes.
    if (session.dirty || session.pendingInput || session.saving || session.ackRevision) {
      session.instance?.denyEditingRights();
      session.revoked = true;
      clearTimeout(session.statusTimer);
      session.statusTimer = undefined;
      hideOfficeSession(session);
    } else {
      hideOfficeSession(session);
      destroyNative(session);
      emit();
    }
  }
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
