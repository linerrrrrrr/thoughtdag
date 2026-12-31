import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEventHandler, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { useStore } from '../store';
import { fmt, useT } from '../i18n';
import { DEFAULT_QUESTION_HEIGHT_RATIO, MIN_QUESTION_HEIGHT_RATIO, MAX_QUESTION_HEIGHT_RATIO, questionHeightRatio } from '../lib/conversation-split';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import './ConversationSplit.css';

interface Props {
  nodeId: string;
  surface: 'node' | 'panel';
  enabled: boolean;
  question: ReactNode;
  questionEditing?: boolean;
  readingMode?: 'split' | 'adaptive' | 'continuous';
  hasBranches?: boolean;
  answer: ReactNode;
  liveTimeline?: HTMLDivElement | null;
  answerEditor?: {
    readingHeight?: number;
    ref: RefObject<HTMLDivElement | null>;
    onBlur: FocusEventHandler<HTMLDivElement>;
  };
}

// Keep enough room for the question, divider and one line of answer.
const minimumSplitHeight = 112;

interface Drag {
  nodeId: string;
  pointerId: number;
  startY: number;
  startRatio: number;
  ratio: number;
  height: number;
  changed: boolean;
}

/** Both reading surfaces use the same ratio; a drag persists only on release. */
export default function ConversationSplit({ enabled, ...props }: Props) {
  if (enabled) return <ResizableConversation key={props.nodeId} {...props} />;
  // The panel already scrolls an unanswered turn. On the canvas give the
  // entire question the same scroll target used by split reading and ruler jumps.
  const standalone = props.surface === 'node' && !props.questionEditing;
  return <>{standalone
    ? <div className="conversation-standalone-question nowheel" data-conversation-split-question>{props.question}</div>
    : props.question}{props.answer}</>;
}

function ResizableConversation({ nodeId, surface, question, questionEditing, readingMode, hasBranches, answer, answerEditor, liveTimeline }: Omit<Props, 'enabled'>) {
  const t = useT();
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const questionRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [contentHeight, setContentHeight] = useState({ question: 0, answer: 0, divider: 0, total: 0, branches: 0, branchEditing: false, editorMinimum: 0, actionHeight: 0 });
  // Splitting a few remaining pixels creates two unreadable slivers. Keep
  // the same panes mounted and let their parent scroll them as one document.
  const [preview, setPreview] = useState<{ nodeId: string; ratio: number; height: number } | null>(null);
  const continuous = !preview && (readingMode === 'continuous' || (readingMode === 'adaptive' && contentHeight.total < minimumSplitHeight));
  const savedRatio = useStore(s => s.nodes.find(n => n.id === nodeId)?.data.questionHeightRatio);
  const setRatio = useStore(s => s.setQuestionHeightRatio);
  const questionLimit = contentHeight.question + 1;
  const fullHeight = questionLimit + contentHeight.answer + contentHeight.divider;
  // CSS caps the split at the space below the prelude. Static exports have no observer.
  const panelHeight = surface === 'panel' ? preview?.height ?? (contentHeight.total ? fullHeight : '100%') : undefined;
  // Keep the reading allocation available for writing, including when the draft is cleared.
  // An editor already fills its pane, so adding rounding slack here would grow it on every resize observation.
  const readingHeight = answerEditor?.readingHeight;
  const paneHeight = contentHeight.total - contentHeight.divider;
  // On a fixed card the save/cancel row can be shorter than the reading
  // footer. Give spare space to the textarea once the whole question fits.
  const answerLimit = readingHeight === undefined ? contentHeight.answer + 1
    : Math.max(contentHeight.answer, readingHeight, paneHeight - questionLimit);
  const available = Math.max(0, Math.min(paneHeight, questionLimit + answerLimit));
  // While editing a branch, fit the editor and question up to the natural
  // content height. Reading shares the space below the branches. Manual splits win.
  let initialRatio = DEFAULT_QUESTION_HEIGHT_RATIO;
  if (available && contentHeight.branches && !questionEditing) {
    initialRatio = contentHeight.branchEditing ? MAX_QUESTION_HEIGHT_RATIO : Math.min(1 - DEFAULT_QUESTION_HEIGHT_RATIO,
      DEFAULT_QUESTION_HEIGHT_RATIO + (1 - DEFAULT_QUESTION_HEIGHT_RATIO) * contentHeight.branches / available);
  }
  // At the smallest split, a whole button must still fit when scrolled into
  // view. Keep the saved preference for when the pane grows again.
  const actionMinimum = available ? Math.min(.5, contentHeight.actionHeight / available) : 0;
  const preferred = preview?.nodeId === nodeId ? preview.ratio : questionHeightRatio(savedRatio ?? initialRatio);
  const ratio = Math.max(actionMinimum, preferred);
  const minimum = available ? Math.max(actionMinimum, 1 - answerLimit / available) : 0;
  const maximum = available ? Math.min(1, questionLimit / available) : 1;
  const effectiveRatio = Math.min(maximum, Math.max(minimum, ratio));
  const lowerRatio = Math.max(MIN_QUESTION_HEIGHT_RATIO, minimum);
  const upperRatio = Math.min(MAX_QUESTION_HEIGHT_RATIO, maximum);
  // The content limits include one pixel of rounding slack. A ratio round-trip
  // can turn that pixel into 1.00000000000001 even when both panes already fit.
  const adjustable = !continuous && available > 0 && (upperRatio - lowerRatio) * available > 1 + Number.EPSILON * available;
  const boundedRatio = (value: number) => Math.min(upperRatio, Math.max(lowerRatio, value));
  // Keep each flex weight above one: after the shorter pane hits its content
  // ceiling, the remaining pane must consume all remaining space, not a fraction.
  const questionGrow = ratio * 100;
  const answerGrow = (1 - ratio) * 100;
  const awaitingNodeSize = surface === 'node' && !contentHeight.total;

  // Canvas cards keep stable outer geometry. Panel reading space also stops
  // at the full-content height instead of filling the window with empty space.
  useLayoutEffect(() => {
    if (!questionRef.current || !answerRef.current) return;
    const viewport = questionEditing ? questionRef.current.querySelector<HTMLElement>('.question-composer-viewport') : null;
    const source = viewport?.querySelector<HTMLElement>('.question-composer-content');
    const composer = surface === 'node' ? viewport?.parentElement : null;
    const action = questionRef.current.querySelector<HTMLElement>('.conversation-question-actions > button, .focus-question-section > [data-edit-question]');
    const activity = liveTimeline?.querySelector<HTMLElement>('.activity-scroll');
    const activityPane = liveTimeline?.closest<HTMLElement>('[data-conversation-split-answer]');
    const measure = (changes?: ResizeObserverEntry[]) => {
      // While editing, include the clipped text in the natural size
      // so shrinking the question pane never locks its divider in place.
      const textHeightAdjustment = source && viewport ? source.offsetHeight - viewport.clientHeight : 0;
      const question = (questionRef.current?.offsetHeight ?? 0) + textHeightAdjustment;
      const actionHeight = action?.offsetHeight ?? 0;
      // Reserve one line and all actions. The outer scroller takes over only
      // when the editor and the response footer cannot both fit.
      const editorMinimum = composer && viewport ? composer.clientHeight - viewport.clientHeight
        + parseFloat(getComputedStyle(viewport).minHeight) - parseFloat(getComputedStyle(composer).paddingBottom) : 0;
      const divider = dividerRef.current?.offsetHeight ?? 0;
      const total = rootRef.current?.offsetHeight ?? 0;
      // Include the rows clipped inside the live list, even on the first
      // frame when the whole answer still has the height of the waiting label.
      let answer = answerRef.current?.offsetHeight ?? 0;
      if (activity && answerRef.current) {
        const natural = answerRef.current.scrollHeight + activity.scrollHeight - activity.clientHeight;
        // Further rows cannot change the split once the answer fills it.
        answer = Math.min(natural, Math.max(total, answer));
        // A very short pane can only show the tail if its heading scrolls
        // away. Do this on a pane resize, never on each incoming event.
        if (activityPane && changes?.some(change => change.target === activityPane)
          && activityPane.scrollHeight > activityPane.clientHeight && !liveTimeline?.querySelector('.activity-follow')) {
          activityPane.scrollTop = activityPane.scrollHeight;
        }
      }
      const group = hasBranches || surface === 'panel' ? questionRef.current?.querySelector<HTMLElement>('.branch-messages') : null;
      const branches = group?.offsetHeight ?? 0;
      const branchEditing = !!group?.querySelector('[data-branch-prompt-editor]');
      setContentHeight(current => current.question === question && current.answer === answer && current.divider === divider
        && current.total === total && current.branches === branches && current.branchEditing === branchEditing
        && current.editorMinimum === editorMinimum && current.actionHeight === actionHeight
        ? current : { question, answer, divider, total, branches, branchEditing, editorMinimum, actionHeight });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(questionRef.current);
    observer.observe(answerRef.current);
    if (activityPane) observer.observe(activityPane);
    if (activity?.firstElementChild) observer.observe(activity.firstElementChild);
    if (source) observer.observe(source);
    if (viewport) observer.observe(viewport);
    if (dividerRef.current) observer.observe(dividerRef.current);
    if (rootRef.current) observer.observe(rootRef.current);
    // A remounted canvas card receives its first size before paint. Use its
    // intrinsic content for that layout instead of forcing layout per card.
    if (surface === 'panel') measure();
    return () => observer.disconnect();
  }, [surface, questionEditing, hasBranches, liveTimeline]);

  const cancelDrag = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setPreview(null);
    if (drag && dividerRef.current?.hasPointerCapture(drag.pointerId)) dividerRef.current.releasePointerCapture(drag.pointerId);
  };
  useDismissableLayer({ open: preview !== null, refs: [dividerRef], priority: 10,
    dismissOnOutside: false, restoreFocus: false, onDismiss: cancelDrag });

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || dragRef.current || !adjustable) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const height = rootRef.current?.offsetHeight ?? 0;
    const questionPane = questionRef.current?.parentElement;
    const answerPane = answerRef.current?.parentElement;
    const paneHeight = (questionPane?.clientHeight ?? 0) + (answerPane?.clientHeight ?? 0);
    const startRatio = paneHeight ? (questionPane?.clientHeight ?? 0) / paneHeight : effectiveRatio;
    dragRef.current = { nodeId, pointerId: event.pointerId, startY: event.clientY, startRatio, ratio: startRatio, height, changed: false };
    setPreview({ nodeId, ratio: startRatio, height });
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.nodeId !== nodeId || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    // Both rectangles are screen-space, so the delta stays correct at any canvas zoom.
    const height = (rootRef.current?.getBoundingClientRect().height ?? 0) - event.currentTarget.getBoundingClientRect().height;
    if (height <= 0) return;
    const next = boundedRatio(drag.startRatio + (event.clientY - drag.startY) / height);
    if (!drag.changed && Math.abs((next - drag.startRatio) * height) < 1) return;
    drag.changed = true;
    drag.ratio = next;
    setPreview({ nodeId, ratio: drag.ratio, height: drag.height });
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    dragRef.current = null;
    setPreview(null);
    if (commit && drag.changed && drag.nodeId === nodeId) setRatio(nodeId, drag.ratio);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape' && dragRef.current) {
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
      return;
    }
    const step = event.shiftKey ? 0.1 : 0.02;
    const next = event.key === 'ArrowUp' ? effectiveRatio - step
      : event.key === 'ArrowDown' ? effectiveRatio + step
      : event.key === 'Home' ? lowerRatio
      : event.key === 'End' ? upperRatio : undefined;
    if (next === undefined || dragRef.current || !adjustable) return;
    event.preventDefault();
    event.stopPropagation();
    const bounded = boundedRatio(next);
    if (Math.abs((bounded - effectiveRatio) * available) >= 1) setRatio(nodeId, bounded);
  };

  // In a short card the two panes can overflow their shared viewport. Keep
  // the response actions outside that scroll, alongside the reading layout.
  const scrollEditor = surface === 'node' && questionEditing;
  return (
    <div ref={rootRef} data-continuous-reading={continuous || undefined}
      className={`conversation-split${preview?.nodeId === nodeId ? ' conversation-split--dragging' : ''}${scrollEditor || continuous ? ' overflow-y-auto! overscroll-contain nowheel' : ''}`}
      style={{ '--conversation-natural-height': awaitingNodeSize ? 'auto' : `${fullHeight}px`, height: panelHeight,
        minHeight: scrollEditor ? contentHeight.editorMinimum : readingMode === 'continuous' ? minimumSplitHeight : undefined } as CSSProperties}
      data-conversation-split={surface} data-conversation-node-id={nodeId}>
      <div id={`${id}-question`} className="conversation-split-question nodrag nopan nowheel"
        data-conversation-split-question data-question-editing={questionEditing || undefined}
        style={{ flexGrow: questionGrow, maxHeight: contentHeight.total ? questionLimit : undefined }}>
        <div ref={questionRef} className="conversation-split-content">{question}</div>
      </div>
      <div ref={dividerRef} role="separator" tabIndex={adjustable ? 0 : -1} aria-orientation="horizontal" aria-label={t('conversation.resize')}
        aria-controls={`${id}-question ${id}-answer`} aria-valuemin={Math.round(minimum * 100)} aria-valuemax={Math.round(maximum * 100)}
        aria-disabled={!adjustable || undefined} data-adjustable={adjustable || undefined}
        aria-valuenow={Math.round(effectiveRatio * 100)}
        aria-valuetext={fmt(t('conversation.resizeValue'), { question: Math.round(effectiveRatio * 100), answer: Math.round((1 - effectiveRatio) * 100) })}
        data-conversation-divider data-conversation-split-handle
        className="conversation-divider nodrag nopan nowheel"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={event => { onPointerMove(event); finishDrag(event, true); }} onPointerCancel={event => finishDrag(event, false)}
        onLostPointerCapture={event => finishDrag(event, false)} onKeyDown={onKeyDown}
        onClick={event => event.stopPropagation()}
        onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); if (adjustable) setRatio(nodeId, DEFAULT_QUESTION_HEIGHT_RATIO); }} />
      <div id={`${id}-answer`} className="conversation-split-answer nodrag nopan nowheel"
        ref={answerEditor?.ref} onBlur={answerEditor?.onBlur} tabIndex={answerEditor ? -1 : undefined}
        data-conversation-split-answer data-fill-answer={readingHeight !== undefined || undefined}
        style={{ flexGrow: answerGrow, maxHeight: contentHeight.total ? answerLimit : undefined }}>
        <div ref={answerRef} className="conversation-split-content" data-live-timeline={!!liveTimeline || undefined}>{answer}</div>
      </div>
    </div>
  );
}
