import type { MindMapTopicData } from '../types';
import { useProjects } from '../store/projects';
import { useStore } from '../store';
import { t, useI18n } from '../i18n';
import { useCanvasEditing } from './canvas-editing';
import { isViewerMode } from './viewer';
import { clipboardTextToMarkdown } from './content';
import { diskStorageNamespace } from './disk-storage';
import { browserNamespace } from './managed-document-file';
import { flushPendingWrites } from './persistence';
import { saveTopicBody, topicLayoutAutomatic } from './mind-map';
import { exportTopicDocument, readTopicDocument, topicImage, topicWorkingCopy, warmTopicPdf, type TopicPaper, type TopicInsert } from './mind-map-document';
import { useTopicBodyEdit } from './mind-map-editing';
import { useCanvasGeometry } from './canvas-geometry-session';
import { loadOfficePreview, releaseOfficePreview } from './office-document-preview';
import { createEmbeddedEditor } from './office-embedded';
import {
  acknowledgeOfficeDocument, closeOfficeDocument, loadOfficeApi, officeDocumentSnapshot, officeSessionStatus,
  openOfficeDocument, OfficeDocumentError, type NativeOfficeEditor, type OfficeRemoteSession, type OfficeEvent,
} from './office-document-client';
import { toast } from './ui-store';
import { blockWindowUnload, dismissExitReview } from './window-exit';

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A single live editor. Its lifetime ends only after the canvas owns both
 * files and the document host has retired its temporary workspace. */
export class TopicEditingSession {
  readonly projectId = useProjects.getState().activeId ?? 'default';
  readonly id: string;
  readonly auto: boolean;
  readonly original: MindMapTopicData;
  readonly initialHeight?: number;
  readonly insert?: TopicInsert;
  private remote?: OfficeRemoteSession;
  private source?: string;
  private paper!: TopicPaper;
  private height = 0;
  private opening?: Promise<void>;
  private closing?: Promise<boolean>;
  private ready = false;
  private pending = false;
  private insertion?: { done: (ok: boolean) => void; promise: Promise<boolean> };
  private epoch = 0;
  private published?: { base: string; revision: string };
  private retiring?: { status: Awaited<ReturnType<typeof officeSessionStatus>>; discard: boolean };
  private mount?: HTMLDivElement;
  private timer?: ReturnType<typeof setTimeout>;
  private idle?: ReturnType<typeof setTimeout>;
  private preparing = false;
  private prepared?: { docx: string; width: number; height: number; pair: ReturnType<typeof readTopicDocument> };
  editor?: NativeOfficeEditor;
  private controls?: {
    cancel: () => void;
    dismissMenu: () => void;
    caret: (y: number, x: number) => void;
    pan: (x: number, y: number) => void;
  };

  bindControls(controls: NonNullable<TopicEditingSession['controls']>) {
    this.controls = controls;
    return () => { this.controls = undefined; };
  }

  constructor(id: string, topic: MindMapTopicData, insert?: TopicInsert) {
    this.id = id;
    this.original = topic;
    const surface = document.querySelector<HTMLElement>(`[data-mindmap-topic][data-node-id="${CSS.escape(id)}"] > [data-topic-body]`);
    if (surface) this.initialHeight = surface.clientHeight - parseFloat(getComputedStyle(surface).paddingTop);
    else if (topic.bodyDocument?.width) this.initialHeight = topic.bodyDocument.width * topic.bodyDocument.aspect;
    this.auto = topicLayoutAutomatic(id);
    this.insert = insert;
  }

  private current() {
    return useTopicBodyEdit.getState().session === this && this.projectId === useProjects.getState().activeId;
  }

  private onUnload = (event: BeforeUnloadEvent) => {
    if (blockWindowUnload(event)) void this.finish().then(ok => { if (!ok) dismissExitReview(); });
  };

  open(host: HTMLDivElement) {
    if (this.opening || this.closing || this.ready || !this.current()) return;
    this.mount = host;
    window.addEventListener('beforeunload', this.onUnload);
    useTopicBodyEdit.setState({ status: 'loading' });
    this.opening = this.start(host).catch(() => {
      if (this.current()) useTopicBodyEdit.setState({ status: 'unavailable' });
    }).finally(() => { this.opening = undefined; });
  }

  private async start(host: HTMLDivElement) {
    const shell = host.closest<HTMLElement>('[data-mindmap-topic]')!;
    const style = getComputedStyle(shell);
    this.paper = { width: shell.offsetWidth, inset: parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth) };
    this.source ??= await topicWorkingCopy(this.original, this.paper, this.insert);
    if (this.closing || !this.current()) return;
    const namespace = diskStorageNamespace();
    this.remote ??= await openOfficeDocument({
      scope: { projectId: this.projectId, nodeId: this.id, attachmentId: 'topic-body',
        namespace: namespace === 'browser' ? browserNamespace() : namespace },
      name: 'topic.docx', content: this.source, mode: 'edit', topicBody: true,
      lang: useI18n.getState().lang === 'zh' ? 'zh-CN' : 'en',
    });
    const remote = this.remote;
    const api = remote.embeddedOrigin ? undefined : await loadOfficeApi(remote.apiUrl);
    if (this.closing || !this.current()) return;
    const mount = document.createElement('div');
    mount.id = 'topic-document-' + crypto.randomUUID();
    this.editor?.destroyEditor();
    host.replaceChildren(mount);
    const active = () => this.current() && host.firstElementChild === target;
    let target: Element | null = mount;
    const failed = () => {
      if (!active()) return;
      clearTimeout(this.timer);
      useTopicBodyEdit.setState({ status: this.ready ? 'failed' : 'unavailable' });
    };
    const events: Record<string, (event: OfficeEvent) => void> = {
      onDocumentReady: () => {
        if (!active() || this.closing) return;
        clearTimeout(this.timer);
        this.ready = true;
        useTopicBodyEdit.setState({ status: 'ready' });
        if (!remote.embeddedOrigin) host.querySelector('iframe')?.focus({ preventScroll: true });
      },
      onDocumentStateChange: ({ data }) => {
        if (!active() || typeof data !== 'boolean') return;
        this.pending = !remote.embeddedOrigin && data;
        if (data) {
          this.epoch++;
          this.prepared = undefined;
          this.scheduleProjection();
        }
      },
      onError: failed,
      onRequestRefreshFile: failed,
      onRequestClose: () => { if (active()) void this.finish(); },
      onRequestSave: () => { if (active()) void this.finish(); },
      onTopicCaret: ({ data }) => {
        if (!active() || !data || typeof data !== 'object' || !('top' in data) || !('left' in data)) return;
        if (typeof data.top === 'number' && typeof data.left === 'number') this.controls?.caret(data.top, data.left);
      },
      onTopicWheel: ({ data }) => {
        if (active() && Array.isArray(data) && data.length === 2 && data.every(Number.isFinite)) this.controls?.pan(data[0], data[1]);
      },
      onTopicHeight: ({ data }) => {
        if (!active() || typeof data !== 'number' || !Number.isFinite(data) || data <= 0) return;
        this.height = Math.max(24, Math.ceil(data));
        host.closest<HTMLElement>('.topic-editor')?.style.setProperty('--topic-height', this.height + 'px');
      },
      onTopicCancel: () => { if (active()) this.controls?.cancel(); },
      onTopicPointer: () => { if (active()) this.controls?.dismissMenu(); },
      onTopicInserted: () => { if (active()) this.insertion?.done(true); },
      onTopicActionFailed: () => {
        if (!active()) return;
        this.insertion?.done(false);
        toast('error', t('map.insertFailed'));
      },
    };
    useTopicBodyEdit.setState({ service: !!api });
    this.editor = api ? new api.DocEditor(mount.id, { ...remote.config, events })
      : await createEmbeddedEditor(mount, remote, events, true);
    target = host.firstElementChild;
    if (!this.ready) this.timer = setTimeout(failed, 60_000);
  }

  // At most one in-flight conversion per editor. Pause while typing,
  // inserting or resizing. Never persist an intermediate package.
  private scheduleProjection() {
    if (!this.editor?.prepareTopicSave || this.preparing || this.closing) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (!this.current() || this.closing || useTopicBodyEdit.getState().status !== 'ready') return;
      if (this.insertion || useCanvasGeometry.getState().session) return this.scheduleProjection();
      void this.prepareProjection(this.epoch);
    }, 260);
  }

  private async prepareProjection(epoch: number) {
    this.preparing = true;
    try {
      warmTopicPdf();
      const source = await this.editor?.prepareTopicSave?.();
      if (!source || this.epoch !== epoch || !this.current()) return;
      const width = this.mount?.closest<HTMLElement>('[data-mindmap-topic]')?.offsetWidth;
      if (!width) return;
      const height = this.height;
      const pair = readTopicDocument(source.docx, source.pdf, { ...this.paper, width }, height);
      this.prepared = { docx: source.docx, width, height, pair };
      await pair;
    } catch { /* Normal save will handle conversion errors and retry. */ }
    finally {
      this.preparing = false;
      if (this.current() && this.epoch !== epoch) this.scheduleProjection();
    }
  }

  async insertBlock(action: 'image' | 'formula' | 'table', file?: File) {
    if (!this.editor?.topicAction || this.insertion || this.closing) return;
    let done!: (ok: boolean) => void;
    const promise = new Promise<boolean>(resolve => { done = resolve; });
    this.insertion = { done, promise };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const image = file && await topicImage(file);
      timeout = setTimeout(() => { done(false); toast('error', t('map.insertFailed')); }, 10_000);
      this.editor.topicAction(action, image);
      await promise;
    } catch {
      done(false);
      toast('error', t(file ? 'map.imageError' : 'map.insertFailed'));
    } finally {
      clearTimeout(timeout);
      this.insertion = undefined;
    }
  }

  async download() {
    const node = useStore.getState().nodes.find(n => n.id === this.id);
    const content = this.source ?? this.original.bodyDocument?.docx;
    if (content && node) exportTopicDocument(content, node.data.question);
  }

  finish(cancel = false) {
    if (this.closing) return this.closing;
    if (!this.current()) return Promise.resolve(false);
    const status = useTopicBodyEdit.getState().status;
    if (status === 'loading' && this.insert && !cancel) return Promise.resolve(false);
    clearTimeout(this.idle);
    if (this.mount) this.mount.inert = true;
    useTopicBodyEdit.setState({ status: 'saving' });
    const discard = !this.published && (cancel || (!this.ready && !this.remote?.recoveredDraft));
    this.closing = this.complete(discard).then(() => {
      clearTimeout(this.timer);
      this.prepared = undefined;
      window.removeEventListener('beforeunload', this.onUnload);
      this.editor?.destroyEditor();
      if (this.remote) releaseOfficePreview(this.remote);
      useTopicBodyEdit.setState({ session: null, publishing: false, service: false });
      return true;
    }).catch(error => {
      console.error('[thoughtdag] topic save failed:', error);
      if (this.mount && !this.published && !this.retiring) this.mount.inert = false;
      if (this.current()) {
        useTopicBodyEdit.setState({ status: status === 'unavailable' ? status : 'failed' });
        useStore.getState().setSelectedNodeId(this.id);
      }
      return false;
    }).finally(() => { this.closing = undefined; });
    return this.closing;
  }

  private async complete(discard: boolean) {
    await this.opening;
    const remote = this.remote;
    if (!remote) return;
    if (!discard && !this.published && !this.retiring) {
      if (!this.ready || !this.editor) throw new Error('Missing topic editor');
      if (this.insertion && !await this.insertion.promise) throw new Error('Topic insert failed');
      if (this.epoch || this.insert) warmTopicPdf();
      // Complete the last resize before reading the native package. A pointer
      // release and an outside click can happen in the same animation frame.
      const shell = this.mount?.closest<HTMLElement>('[data-mindmap-topic]');
      if (shell && this.paper.width !== shell.offsetWidth) {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        this.paper.width = shell.offsetWidth;
      }
      // Let the frame finish dispatching the input that preceded the outside click.
      if (remote.embeddedOrigin) await this.editor.getSelection?.();
      const deadline = Date.now() + 15_000;
      while (this.pending && Date.now() < deadline) await pause(50);
      if (this.pending) throw new Error('Input still pending');
      const epoch = this.epoch;
      const revision = await this.editor.flushDraft?.('commit');
      const snapshot = await officeDocumentSnapshot(remote, !remote.embeddedOrigin, revision);
      if (snapshot.baseRevision !== remote.baseRevision || (revision && revision !== snapshot.draftRevision)) {
        throw new Error('Stale topic session');
      }
      const unchanged = !this.insert && snapshot.content === this.source && (this.original.bodyDocument?.width === this.paper.width
        || !this.original.body && !this.original.bodyDocument && !this.epoch && !remote.recoveredDraft);
      if (!unchanged) {
        const cached = this.prepared;
        const prepared = cached && cached.docx === snapshot.content && cached.width === this.paper.width && cached.height === this.height
          ? await cached.pair.catch(() => undefined) : undefined;
        const pair = prepared ?? await readTopicDocument(snapshot.content,
          await loadOfficePreview({ access: remote, revision: snapshot.draftRevision }), this.paper, this.height);
        const live = useStore.getState().nodes.find(n => n.id === this.id)?.data.mindMap;
        if (!this.current() || !live || this.epoch !== epoch || this.pending
          || live.bodyDocument !== this.original.bodyDocument || live.body !== this.original.body) {
          throw new Error('Topic source changed');
        }
        useTopicBodyEdit.setState({ publishing: true });
        if (!saveTopicBody(this.id, pair.body, pair.bodyDocument, this.auto)) {
          useTopicBodyEdit.setState({ publishing: false });
          throw new Error('Unable to write topic');
        }
      }
      this.published = { base: snapshot.baseRevision, revision: snapshot.draftRevision };
    }
    // Retrying a failed write/ack must not assemble another copy, overwrite a
    // later node, or discard the only working source before storage confirms it.
    if (this.published) await flushPendingWrites();
    // A busy host or a lost reply can interrupt cleanup after publication.
    // Re-read the acknowledged state before retrying. Never repeat conversion
    // or accept a different revision from another editor.
    for (let attempt = 0; ; attempt++) {
      try {
        await this.retire(remote, discard);
        return;
      } catch (error) {
        const transient = error instanceof OfficeDocumentError
          ? error.status >= 500 || error.code === 'office_busy'
          : error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError');
        if (!transient || attempt >= 2) throw error;
        await pause(100 * (attempt + 1));
      }
    }
  }

  private async retire(remote: OfficeRemoteSession, discard: boolean) {
    if (!this.retiring) {
      let status = await officeSessionStatus(remote);
      const saved = this.published;
      if (saved) {
        if (status.draftRevision !== saved.revision) throw new Error('Newer editor input');
        if (status.baseRevision !== saved.revision) {
          await acknowledgeOfficeDocument(remote, saved.revision, saved.base);
          status = { ...status, baseRevision: saved.revision };
        }
      }
      this.retiring = { status, discard };
    }
    try {
      await closeOfficeDocument(remote, this.retiring.status, this.retiring.discard);
    } catch (error) {
      if (!(error instanceof OfficeDocumentError) || error.code !== 'session_missing') throw error;
    }
  }
}

export function startTopicBody(id: string, topic: MindMapTopicData, insert?: TopicInsert) {
  if (isViewerMode || useProjects.getState().switching || useCanvasEditing.getState().layoutPreview) return;
  const current = useTopicBodyEdit.getState().session;
  if (current) {
    if (current.id !== id) void current.finish().then(ok => { if (ok) startTopicBody(id, topic, insert); });
    return;
  }
  useStore.getState().setSelectedNodeId(id);
  useTopicBodyEdit.setState({ session: new TopicEditingSession(id, topic, insert), status: 'loading', service: false, publishing: false });
}

export function pasteTopicBody(id: string, topic: MindMapTopicData, dt: DataTransfer) {
  if (useTopicBodyEdit.getState().session) return false;
  const images = Array.from(dt.files);
  if (images.some(file => !file.type.startsWith('image/'))) return false;
  const raw = dt.getData('text/plain');
  const markdown = clipboardTextToMarkdown(raw);
  if (raw !== markdown || (!images.length && raw.trim() && (raw.includes('\n') || raw.length > 120))) {
    startTopicBody(id, topic, { markdown, images: [] });
  } else if (images.length) startTopicBody(id, topic, { markdown: '', images });
  else return false;
  return true;
}
