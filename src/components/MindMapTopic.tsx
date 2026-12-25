import { useLayoutEffect, useRef } from 'react';
import { observeTopicTitle, topicAppearance } from '../lib/mind-map-geometry';
import type { NodeProps } from '@xyflow/react';
import { Minus, Plus } from 'lucide-react';
import type { ThoughtNode } from '../types';
import { useStore } from '../store';
import { useI18n } from '../i18n';
import { isImeComposing } from '../utils';
import { isViewerMode } from '../lib/viewer';
import { useCanvasEditing } from '../lib/canvas-editing';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { CanvasConnectionLayout } from '../lib/edge-routing-context';
import { addTopic, arrangeTopics, detachTopic, foldTopic, renameTopic, tintTopic, useTopicEdit } from '../lib/mind-map';
import { mindMapIndex, mindMapRootId } from '../lib/mind-map-layout';
import NodeConnectionHandles from './NodeConnectionHandles';
import MindMapToolbar from './MindMapToolbar';
import './MindMapTopic.css';

export default function MindMapTopic({ id, data, selected, dragging, draggable }: NodeProps<ThoughtNode>) {
  const zh = useI18n(s => s.lang === 'zh');
  const topic = data.mindMap!;
  const input = useRef<HTMLInputElement>(null);
  const editable = !isViewerMode && draggable !== false;
  const active = useStore(s => s.selectedNodeId === id && s.selectedNodeIds.length === 1);
  const editing = useTopicEdit(s => s.id === id) && editable;
  const parent = useStore(s => mindMapIndex(s.edges).parent.get(id));
  const count = useStore(s => mindMapIndex(s.edges).children.get(id)?.length ?? 0);
  const layout = useStore(s => {
    if (!active) return;
    const root = mindMapRootId(s.edges, id);
    return s.nodes.find(n => n.id === root)?.data.mindMap?.layout;
  });
  const preview = useCanvasEditing(s => !!s.layoutPreview);
  const cancel = () => {
    if (useTopicEdit.getState().id === id) useTopicEdit.setState({ id: null });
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
  const foldLabel = topic.folded ? (zh ? '展开分支' : 'Expand branch') : (zh ? '折叠分支' : 'Collapse branch');
  const showTools = editable && !editing && selected && active && !dragging && !preview;
  return <>
  <div ref={observeTopicTitle} data-cursor={editable ? 'draggable' : 'neutral'} data-mindmap-topic data-node-id={id} data-type-surface="canvas-geometry"
    data-root-topic={!parent || undefined} data-side={topic.side} data-topic-selected={selected || undefined}
    className="mind-map-topic drag-handle" {...topicAppearance(topic)}
    onDoubleClick={event => {
      if (!(event.target as Element).closest('button, input, .react-flow__handle')) start();
    }}>
    <CanvasConnectionLayout.Provider value={undefined}><NodeConnectionHandles id={id} centered /></CanvasConnectionLayout.Provider>
    <div className="mind-map-topic-label" data-type-surface="topic-title">
      {editing && <input ref={input} className="nodrag nopan" data-topic-input data-export-omit="edit" defaultValue={data.question}
        aria-label={zh ? '主题文字' : 'Topic text'} onBlur={edit.onBlur} onKeyDown={e => {
          if (isImeComposing(e)) return;
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            e.stopPropagation();
            save();
            if (e.key === 'Tab') addTopic(id, e.shiftKey && !!parent);
          }
        }} />}
      <span>{data.question}</span>
    </div>
    {editable && !editing && count > 0 && <button type="button" data-topic-collapse data-export-omit="edit"
      data-type-surface="topic-action" data-tooltip={foldLabel} aria-label={foldLabel} aria-expanded={!topic.folded}
      className="nodrag nopan" onClick={e => { e.stopPropagation(); foldTopic(id); }}>
      {topic.folded ? count : <Minus size={14} />}
    </button>}
    {showTools &&
      <button type="button" data-topic-add data-export-omit="edit" data-type-surface="topic-action" className="nodrag nopan"
        aria-label={zh ? '添加子主题' : 'Add child topic'} data-tooltip={zh ? '添加子主题 · Tab' : 'Add child · Tab'}
        onClick={e => { e.stopPropagation(); addTopic(id); }}><Plus size={15}/></button>
    }
  </div>
    {showTools && <MindMapToolbar onAddChild={() => addTopic(id)} onAddSibling={parent ? () => addTopic(id, true) : undefined}
        onRename={start} onToggleFold={count ? () => foldTopic(id) : undefined}
        folded={!!topic.folded} onColor={color => tintTopic(id, color)} color={topic.color}
        layout={layout ?? 'right'} onLayout={mode => arrangeTopics(id, mode)}
        onDetach={parent ? () => detachTopic(id) : undefined} />
    }
  </>;
}
