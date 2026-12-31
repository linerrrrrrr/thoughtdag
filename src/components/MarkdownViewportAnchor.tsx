import { Component, type RefObject } from 'react';
import { captureMarkdown, restoreMarkdown, rememberMarkdownLine, rememberedMarkdownLine, type MarkdownBookmark, type ReadingPoint } from '../lib/markdown-viewport';
import { mapTextOffset, readingScrollport } from '../lib/viewport-anchor';

interface Props {
  root: RefObject<HTMLElement | null>;
  reading: string;
  editor: string;
  source: string;
  editing: boolean;
  /** An idle composer can reappear after a failed or stopped run without an edit request. */
  focusOnEdit?: boolean;
  streaming?: boolean;
  memoryKey?: string;
  covered?: boolean;
  point?: RefObject<ReadingPoint | undefined>;
}

/** React's pre-mutation lifecycle still sees the old DOM, including a draft
 * dismissed from outside this component, before the scroll owner is replaced. */
export default class MarkdownViewportAnchor extends Component<Props> {
  private entry?: MarkdownBookmark;
  private beforeReset?: MarkdownBookmark;
  private pointer?: ReadingPoint;
  private stop?: () => void;
  private listeners?: AbortController;
  private resize?: ResizeObserver;
  private aligned?: { view: HTMLElement; top: number };
  private mounted = false;

  componentDidMount() {
    this.mounted = true;
    // The parent's ref attaches later in the same commit.
    queueMicrotask(() => {
      if (!this.mounted || this.listeners) return;
      const root = this.props.root.current;
      const owner = root?.closest('[data-conversation-split-question], [data-conversation-split-answer], .focus-panel-conversation--unsplit') ?? root;
      if (!owner) return;
      this.listeners = new AbortController();
      const options = { capture: true, passive: true, signal: this.listeners.signal };
      owner.addEventListener('scrollend', this.rememberReading, options);
      owner.addEventListener('dblclick', this.rememberPointer, options);
      for (const type of ['wheel', 'pointerdown', 'keydown', 'beforeinput']) owner.addEventListener(type, this.onInteraction, options);
      this.restoreMemory();
    });
  }

  private rememberPointer = (event: Event) => {
    if (event instanceof MouseEvent && event.target instanceof Node && !this.props.editing && this.surface(this.props)?.contains(event.target)) {
      this.pointer = { x: event.clientX, y: event.clientY };
    }
  };
  private onInteraction = () => { this.pointer = undefined; this.beforeReset = undefined; this.stopResizing(); };
  private stopResizing = () => {
    this.resize?.disconnect();
    this.resize = undefined;
    this.aligned = undefined;
  };

  // Only a surface that has actually been scrolled tracks subsequent reflow.
  private rememberReading = (event: Event) => {
    if (this.props.covered || this.props.streaming || this.stop || !(event.target instanceof HTMLElement)) return;
    const surface = this.surface(this.props);
    if (!surface || !event.target.contains(surface)) return;
    const view = readingScrollport(surface);
    if (event.target !== view) return;
    // Resize correction also emits scrollend. Re-capturing at the rounded
    // offset would replace the reader's line and accumulate drift on resize.
    const aligned = this.aligned;
    this.aligned = undefined;
    if (aligned?.view === view && aligned.top === view.scrollTop) return;
    if (view.hasAttribute('data-continuous-reading')) {
      // The question and answer share this scrollport. Retire the other
      // turn's anchor even when its text has scrolled completely out of view.
      // At the very top keep the inset instead of aligning a line by ratio.
      this.stopResizing();
      if (view.scrollTop <= 0) return;
    }
    const { source, memoryKey } = this.props;
    const bookmark = captureMarkdown(surface, source);
    if (!bookmark) return;
    if (memoryKey) rememberMarkdownLine(memoryKey, bookmark);
    this.watchReading(surface, view, source, bookmark);
  };

  private watchReading(surface: HTMLElement, view: HTMLElement, source: string, bookmark: MarkdownBookmark) {
    this.stopResizing();
    this.resize = new ResizeObserver(() => {
      if (!this.props.covered && !this.props.streaming && this.props.source === source && surface.isConnected && !surface.closest('[data-reading-zoom-pending]')) {
        const before = view.scrollTop;
        if (restoreMarkdown(surface, source, bookmark, false) && view.scrollTop !== before) {
          this.aligned = { view, top: view.scrollTop };
        }
      }
    });
    this.resize.observe(view);
    if (view !== surface) this.resize.observe(surface);
  }

  private restoreMemory() {
    const { memoryKey, covered, source } = this.props;
    const saved = memoryKey && !covered && !this.props.streaming && rememberedMarkdownLine(memoryKey, source);
    if (saved) this.restore(saved, false);
  }

  private surface(props: Props) {
    return props.root.current?.querySelector<HTMLElement>(props.editing ? props.editor : props.reading);
  }

  getSnapshotBeforeUpdate(prev: Props) {
    if (prev.streaming && !this.props.streaming && !this.props.editing) {
      // The final work summary and diagram can change content above the
      // reader. Capture before React replaces the live answer's DOM.
      const surface = this.surface(prev);
      return surface ? captureMarkdown(surface, prev.source) ?? null : null;
    }
    if (!prev.covered && this.props.covered && prev.memoryKey) {
      const surface = this.surface(prev);
      const reading = surface && captureMarkdown(surface, prev.source);
      if (reading) rememberMarkdownLine(prev.memoryKey, reading);
    }
    if (prev.editing === this.props.editing) {
      // Clearing a session draft can restore the saved value one commit before
      // the editor closes. Capture the still-visible draft before that reset.
      if (prev.editing && prev.source !== this.props.source) {
        const input = this.surface(prev);
        this.beforeReset = input instanceof HTMLTextAreaElement && input.value !== this.props.source
          ? (prev.source && captureMarkdown(input, prev.source, undefined, this.entry?.y)) || this.entry : undefined;
      }
      return null;
    }
    const surface = this.surface(prev);
    const point = this.props.point;
    const hit = point?.current ?? this.pointer;
    this.pointer = undefined;
    if (point) point.current = undefined;
    if (!surface) return null;
    if (!prev.editing) {
      this.entry = captureMarkdown(surface, prev.source, hit);
      return this.entry ?? null;
    }
    if (this.beforeReset) {
      const reading = this.beforeReset;
      this.beforeReset = undefined;
      return reading;
    }
    const port = readingScrollport(surface);
    if (this.entry && prev.source !== this.props.source &&
      (!prev.source || port.scrollHeight <= port.clientHeight + 1)) return this.entry;
    return captureMarkdown(surface, prev.source, undefined, this.entry?.y) ?? this.entry ?? null;
  }

  componentDidUpdate(prev: Props, _state: unknown, bookmark: MarkdownBookmark | null) {
    if (!prev.streaming && this.props.streaming) {
      this.stop?.();
      this.stopResizing();
      return;
    }
    if (prev.streaming && !this.props.streaming) {
      this.stopResizing();
      if (bookmark) this.restore(bookmark, false);
      return;
    }
    if (prev.covered && !this.props.covered) { queueMicrotask(() => { if (this.mounted) this.restoreMemory(); }); }
    if (prev.editing === this.props.editing) return;
    this.stopResizing();
    this.restore(bookmark, this.props.editing && this.props.focusOnEdit !== false);
  }

  private restore(bookmark: MarkdownBookmark | null, focus: boolean) {
    this.stop?.();
    const surface = this.surface(this.props);
    if (!surface) return;
    if (focus) surface.focus({ preventScroll: true });
    const apply = (select: boolean) => !!bookmark && restoreMarkdown(surface, this.props.source, bookmark, select);
    if (!apply(focus) && !this.props.editing && this.entry) {
      bookmark = this.entry;
      apply(false);
    }
    if (!this.props.editing) this.entry = undefined;
    if (!bookmark) return;
    const { memoryKey, source } = this.props;
    if (memoryKey && !this.props.covered) {
      const offset = mapTextOffset(bookmark.target.source, source, bookmark.target.offset);
      if (offset !== undefined) rememberMarkdownLine(memoryKey, { ...bookmark, target: { source, offset } });
    }
    // The split's ResizeObserver may change its allocation in the next paint.
    // A new gesture owns the viewport immediately, including keyboard scrolling.
    const events = new AbortController();
    let frame = requestAnimationFrame(() => {
      apply(false);
      frame = requestAnimationFrame(() => {
        const aligned = apply(false);
        stop();
        if (aligned && bookmark && !this.props.editing && !this.props.covered) {
          this.watchReading(surface, readingScrollport(surface), this.props.source, bookmark);
        }
      });
    });
    const stop = () => { cancelAnimationFrame(frame); events.abort(); this.stop = undefined; };
    this.stop = stop;
    // A focused action must stay visible. Returning focus to the scrollport
    // itself after editing still needs the pending line restoration.
    if (!this.props.editing) readingScrollport(surface).addEventListener('focusin', event => {
      if (event.target !== event.currentTarget) stop();
    }, { signal: events.signal });
    for (const event of ['wheel', 'pointerdown', 'keydown', 'beforeinput', 'compositionstart']) {
      document.addEventListener(event, stop, { capture: true, passive: true, signal: events.signal });
    }
  }

  componentWillUnmount() {
    const { memoryKey, covered, source } = this.props;
    const surface = memoryKey && !covered && this.surface(this.props);
    const bookmark = surface && surface.isConnected && captureMarkdown(surface, source);
    if (memoryKey && bookmark) rememberMarkdownLine(memoryKey, bookmark);
    this.mounted = false;
    this.stop?.();
    this.stopResizing();
    this.listeners?.abort();
    this.listeners = undefined;
  }
  render() { return null; }
}
