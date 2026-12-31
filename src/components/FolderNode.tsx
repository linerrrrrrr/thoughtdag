import { useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Folder, Settings2, Trash2 } from 'lucide-react';
import { useT } from '../i18n';
import { manageCanvasFolders } from '../lib/folder-actions';
import { confirmNodeDeletion } from '../lib/node-deletion';
import { setNodeDetail, useNodeDetail } from '../lib/node-detail';
import { defaultFolderHeight } from '../lib/node-geometry';
import { nodeShellMetrics } from '../lib/node-shell-metrics';
import { isViewerMode } from '../lib/viewer-mode';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { ThoughtNode } from '../types';
import FolderExplorer from './FolderExplorer';
import NodeOverview from './NodeOverview';
import NodeResizeControls from './NodeResizeControls';
import './FolderNode.css';

export default function FolderNode({ id, data, selected, width, height, readOnly }: NodeProps<ThoughtNode> & { readOnly?: boolean }) {
  const t = useT();
  const canvasId = useProjects(s => s.activeId);
  const active = useStore(s => s.selectedNodeId === id) || selected;
  const { tier } = useNodeDetail(data.detailLevel);
  const [working, setWorking] = useState(false);
  const editable = !isViewerMode && !readOnly;
  const level = tier === 'work' || working ? 'full' : tier === 'glyph' ? 'compact' : 'summary';
  const overview = level !== 'full';
  const title = data.displayName || t('canvasFiles.folder');
  const label = t(data.folderRootId === 'canvas' ? 'folder.own' : 'folder.linked');
  return <div className={`content-card folder-node w-full min-w-0 flex flex-col bg-card rounded-node border border-line ${active ? 'node-selected' : ''}`}
    data-folder-node data-type-surface="canvas-geometry" data-cursor="inherit"
    data-node-overview-kind={overview ? 'folder' : undefined} data-node-overview-surface={overview ? level : undefined}
    data-overview-sized={overview && data.overviewResizeHeight !== undefined || undefined}
    data-node-detail-level={level} data-node-detail-locked={data.detailLevel || undefined}
    style={{ ...nodeShellMetrics(width, height), height: overview ? data.overviewResizeHeight : height ?? defaultFolderHeight }}
    onClick={event => { if (editable && !event.ctrlKey && !event.metaKey && !event.shiftKey) useStore.getState().setSelectedNodeId(id); }}>
    {overview ? <div className="drag-handle" data-cursor="inherit" onDoubleClick={event => {
      if (editable) { event.stopPropagation(); setNodeDetail(id, 'full'); }
    }}>
      <NodeOverview name={title} compact={level === 'compact'} variant="file" typeLabel={label} icon={<Folder size={16} />} />
    </div> : <div className="node-reading-frame">
      <div className="material-header folder-header flex shrink-0 items-center border-b py-section-gap drag-handle" data-type-surface="canvas-object">
        <Folder size={18} className="shrink-0 text-ink-muted" aria-hidden />
        <strong data-node-name className="truncate text-control font-semibold" data-tooltip={title} data-tooltip-overflow>{title}</strong>
        <span className="text-control text-ink-muted truncate">{label}</span>
        {editable && <div className="ml-auto flex items-center nodrag nopan">
          <button type="button" data-button="quiet" data-icon-only aria-label={t('folder.manage')} onClick={manageCanvasFolders}>
            <Settings2 size={16} aria-hidden />
          </button>
          <button type="button" data-node-header-delete data-icon-only data-button="quiet" className="object-action-danger"
            aria-label={t('actions.deleteNode')} onClick={event => {
              event.stopPropagation();
              void confirmNodeDeletion({ nodeIds: [id] });
            }}><Trash2 size={16} aria-hidden /></button>
        </div>}
      </div>
      <div className="folder-content nodrag nopan nowheel" data-type-surface="canvas-object">
        {editable && canvasId && data.folderRootId
          ? <FolderExplorer key={data.folderRootId} canvasId={canvasId} rootId={data.folderRootId} onWorking={setWorking} />
          : <p className="p-4 text-control text-ink-muted">{t(editable ? 'folder.denied' : 'folder.offline')}</p>}
      </div>
    </div>}
    {editable && <NodeResizeControls id={id} selected={active} overview={overview} />}
  </div>;
}
