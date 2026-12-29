import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { warmTopicEditor } from '../lib/office-embedded';
import { prepareTopicFlow } from '../lib/mind-map-reflow';
import { markdownLabel } from '../lib/ruler-chapters';
import { observeTopicTitle, topicAppearance } from '../lib/mind-map-geometry';
import { researchLabel } from '../lib/research/label';
import type { NodeProps } from '@xyflow/react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { ThoughtNode } from '../types';
import { useStore } from '../store';
import { useI18n, useT } from '../i18n';
import { isImeComposing } from '../utils';
import { isViewerMode } from '../lib/viewer';
import { useCanvasEditing } from '../lib/canvas-editing';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { CanvasConnectionLayout } from '../lib/edge-routing-context';
import { addTopic, detachTopic, fitTopicWidth, foldTopic, foldTopicBody, renameTopic, tintTopic, useTopicEdit } from '../lib/mind-map';
import { useTopicBodyEdit } from '../lib/mind-map-editing';
import { useCanvasGeometry } from '../lib/canvas-geometry-session';
import { pasteTopicBody, startTopicBody } from '../lib/mind-map-body';
import { mindMapIndex } from '../lib/mind-map-layout';
import NodeConnectionHandles from './NodeConnectionHandles';
import MindMapToolbar from './MindMapToolbar';
import NodeResizeControls from './NodeResizeControls';
import { TopicBody, TopicBodyEditor } from './TopicBody';
import './MindMapTopic.css';

export default function MindMapTopic({ id, data, width, selected, dragging, draggable }: NodeProps<ThoughtNode>) {
  const zh = useI18n(s => s.lang === 'zh');
  const topic = data.mindMap!;
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const resizeControls = useRef<HTMLDivElement>(null);
  const editable = !isViewerMode && draggable !== false;
  const active = useStore(s => s.selectedNodeId === id && s.selectedNodeIds.length === 1);
  const editing = useTopicEdit(s => s.id === id) && editable;
  const session = useTopicBodyEdit(s => s.session?.id === id ? s.session : null);
  const reading = useTopicBodyEdit(s => s.session?.id !== id || s.publishing || s.status === 'unavailable');
  useEffect(() => {
    if (!editable || !active || session || editing || dragging) return;
    const warm = () => {
      if (useCanvasGeometry.getState().session) {
        timer = setTimeout(warm, 180);
        return;
      }
      warmTopicEditor(zh ? 'zh-CN' : 'en');
      if (topic.bodyDocument && !topic.bodyFolded && topic.bodyDocument.docx.length <= 4 * 1024 * 1024) {
        void prepareTopicFlow(topic.bodyDocument).catch(() => {});
      }
    };
    let timer = setTimeout(warm, 140);
    return () => clearTimeout(timer);
  }, [editable, active, session, editing, dragging, zh, topic.bodyDocument, topic.bodyFolded]);
  useLayoutEffect(() => {
    if (session && !active) void session.finish();
  }, [session, active]);
  const startBody = () => startTopicBody(id, topic);
  const bodyLabel = t(topic.body || topic.bodyDocument ? 'map.editBody' : 'map.addBody');
  const excerpt = useMemo(() => {
    if (!topic.bodyFolded || !topic.body) return;
    const preview = markdownLabel(topic.body.slice(0, 220));
    return preview.length > 100 ? preview.slice(0, 100) + '…' : preview;
  }, [topic.bodyFolded, topic.body]);
  const parent = useStore(s => mindMapIndex(s.edges).parent.get(id));
  const hasChildren = useStore(s => active && mindMapIndex(s.edges).children.has(id));
  const preview = useCanvasEditing(s => !!s.layoutPreview);
  const cancel = () => {
    if (useTopicEdit.getState().id === id) useTopicEdit.setState({ id: null, placed: undefined });
  };
  const save = () => {
    if (input.current) renameTopic(id, input.current.value);
    cancel();
  };
  const edit = useInlineEditDismiss({ active: editing, ref: input, onOutside: save, onCancel: cancel, restoreFocus: false });
  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    }
  }, [editing]);
  const start = () => { if (editable) useTopicEdit.setState({ id }); };
  const showTools = editable && !editing && !session && selected && active && !dragging && !preview;
  return <>
  <div ref={observeTopicTitle} data-cursor={editable ? 'draggable' : 'neutral'} data-mindmap-topic data-node-id={id} data-type-surface="canvas-geometry"
    data-root-topic={!parent || undefined} data-topic-selected={selected || undefined}
    data-body-open={!reading || !!topic.body && (!topic.bodyFolded || isViewerMode) || undefined}
    className="mind-map-topic drag-handle" {...topicAppearance(topic)}
    onDrop={event => {
      if (!editable || editing || session || !event.dataTransfer.files.length) return;
      if (pasteTopicBody(id, topic, event.dataTransfer)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}
    onDoubleClick={event => {
      if (!session && !(event.target as Element).closest('button, input, .react-flow__handle, [data-topic-body]')) start();
    }}>
    <CanvasConnectionLayout.Provider value={undefined}><NodeConnectionHandles id={id} centered receiveOnly /></CanvasConnectionLayout.Provider>
    {editable && active && selected && !editing && <NodeResizeControls id={id} selected={selected} editorBoundary={session ? resizeControls : undefined}
      onFitWidth={() => fitTopicWidth([id])} />}
    <div className="mind-map-topic-label" data-type-surface="topic-title">
      {editing && <input data-editor="prose" data-editor-border="none" ref={input} className="nodrag nopan" data-topic-input data-export-omit="edit" defaultValue={data.question}
        aria-label={zh ? '主题文字' : 'Topic text'} onBlur={edit.onBlur} onKeyDown={e => {
          if (isImeComposing(e)) return;
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            e.stopPropagation();
            save();
            if (e.key === 'Tab') addTopic(id, e.shiftKey && !!parent);
          }
        }} />}
      <span>{data.question}{(topic.research || topic.researchMark) && <span data-research-topic={topic.research?.verdict}
        data-topic-priority={topic.researchMark}
        className={`block text-meta font-normal ${topic.researchMark ? 'text-accent' : 'text-ink-muted'}`}>
        {researchLabel(topic.research, topic.researchMark)}
      </span>}</span>
      {topic.body && editable && !editing && reading && <button type="button" className="topic-toggle-body nodrag nopan"
        data-topic-toggle-body data-export-omit="edit" aria-expanded={!topic.bodyFolded}
        aria-label={t(topic.bodyFolded ? 'map.expandBody' : 'map.collapseBody')}
        data-tooltip={excerpt ? t('map.expandBody') + '\n' + excerpt : t(topic.bodyFolded ? 'map.expandBody' : 'map.collapseBody')}
        onClick={() => foldTopicBody(id, !topic.bodyFolded)}>
        {topic.bodyFolded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
      </button>}
    </div>
    {session && <TopicBodyEditor session={session} resizeControls={resizeControls} />}
    {reading && topic.body && (!topic.bodyFolded || isViewerMode || session) && <TopicBody body={topic.body}
      width={width} canvasHeight={topic.canvasHeight} figures={topic.figures} bodyDocument={topic.bodyDocument}
      onEdit={editable ? startBody : undefined} />}
  </div>
    {showTools && <MindMapToolbar id={id} parent={parent}
        onBody={startBody} bodyLabel={bodyLabel}
        onToggleFold={hasChildren ? () => foldTopic(id) : undefined}
        folded={!!topic.folded} onColor={color => tintTopic(id, color)} color={topic.color}
        onDetach={parent ? () => detachTopic(id) : undefined} />
    }
  </>;
}
