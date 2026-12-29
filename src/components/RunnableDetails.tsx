import { useRef, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { useT } from '../i18n';
import { useStore } from '../store';
import { useUiStore } from '../lib/ui-store';
import { isViewerMode } from '../lib/viewer';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { confirmNodeDeletion } from '../lib/node-deletion';
import ReadingPanelShell from './focus-panel/ReadingPanelShell';
import RunnableWorkspace from './RunnableWorkspace';

export default function RunnableDetails({ nodeId, inactive = false }: { nodeId: string; inactive?: boolean }) {
  const t = useT();
  const node = useStore(state => state.nodes.find(item => item.id === nodeId));
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const close = () => useUiStore.getState().setPanelOpen(false);
  useDismissableLayer({ open: !inactive, refs: [ref], dismissOnOutside: false, restoreFocus: false, onDismiss: close });
  if (!node) return null;
  const kind = node.data.stepKind === 'cli' || node.data.stepKind === 'notebook-cell' ? node.data.stepKind : 'python';
  return <ReadingPanelShell ref={ref} id="canvas-node-details" inactive={inactive} data-focus-node-id={nodeId}
    data-export-omit={inactive ? 'hidden-page' : undefined} aria-label={t('runnable.details')}>
    <div className="focus-panel-header flex items-center gap-related shrink-0">
      <h2 className="focus-panel-title flex-1" data-reading-node-name>{node.data.displayName || t(`palette.${kind}`)}</h2>
      {!isViewerMode && <button type="button" data-button="quiet" data-icon-only className="object-action-danger" data-runnable-delete aria-label={t('actions.deleteNode')}
        onClick={() => { void confirmNodeDeletion({ nodeIds: [nodeId] }); }}><Trash2 size={16} /></button>}
      <button type="button" data-button="quiet" data-icon-only data-node-details-close onClick={close} aria-label={t('panel.close')}><X size={16} /></button>
    </div>
    <div className="runnable-details-content">
      <RunnableWorkspace key={nodeId} id={nodeId} data={node.data} kind={kind} surface="panel" editable={!isViewerMode}
        editing={editing} onEditingChange={setEditing} />
    </div>
  </ReadingPanelShell>;
}
