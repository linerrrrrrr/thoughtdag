import { lazy, Suspense, useEffect, useId, useRef, type RefObject } from 'react';
import { ChevronRight, ListTree } from 'lucide-react';
import { useT } from '../i18n';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import type { Attachment, ThoughtData } from '../types';
import { canStructure } from '../lib/structure/model';
import { hasNodeText, structureSource } from '../lib/structure/conversation';
import { useUiStore } from '../lib/ui-store';
import { isViewerMode } from '../lib/viewer-mode';

const StructureManager = lazy(() => import('./StructureManager'));

export function RulerIcon() {
  return <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="2" width="10" height="16" rx="2" /><path d="M15 6h-5m5 4h-3m3 4h-5" />
  </svg>;
}

interface EntryProps {
  nodeId: string;
  file?: Attachment;
  data?: ThoughtData;
  className?: string;
  label?: boolean;
  onOpen?: () => void;
  role?: 'menuitem';
  restoreFocusRef?: RefObject<HTMLButtonElement | null>;
}

export function StructureEntry({ file, data, nodeId, label, role, className = '', onOpen, restoreFocusRef }: EntryProps) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const isOpen = useUiStore(state => state.structureTarget?.id === id);
  if (isViewerMode || (file ? !canStructure(file) : !data || !hasNodeText(data))) return null;
  return <button ref={trigger} type="button" role={role} data-ruler={label ? '' : undefined}
    data-structure-open={file?.id ?? nodeId} data-export-omit="edit"
    aria-label={t(label ? 'structure.ruler' : 'structure.manage')} aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} aria-haspopup="dialog"
    className={`nodrag nopan ${label ? '' : 'shrink-0 inline-flex items-center justify-center w-8 h-8 rounded-control text-ink-muted hover:text-ink hover:bg-wash aria-expanded:text-accent-strong aria-expanded:bg-wash'} ${className}`}
    onClick={event => {
      // Menu items bubble to their owner for dismissal and focus restoration.
      if (role !== 'menuitem') event.stopPropagation();
      const { activeId, switching } = useProjects.getState();
      if (switching) return;
      useUiStore.setState({ structureTarget: isOpen ? null : { id, nodeId, fileId: file?.id ?? '', project: activeId,
        trigger: restoreFocusRef ?? trigger } });
      onOpen?.();
    }}>
    {label ? <><RulerIcon />{t('structure.ruler')}<ChevronRight className="next" size={14} aria-hidden="true" /></>
      : <ListTree size={15} strokeWidth={1.75} aria-hidden="true" />}
  </button>;
}

/** The panel outlives the virtualized card that opened it. */
export function StructureHost() {
  const target = useUiStore(s => s.structureTarget);
  const available = useProjects(s => !s.switching && s.activeId === target?.project);
  const file = useStore(s => target && available
    ? structureSource(s.nodes.find(n => n.id === target.nodeId)?.data, target.fileId) : undefined);
  useEffect(() => {
    if (target && !file && useUiStore.getState().structureTarget === target) useUiStore.setState({ structureTarget: null });
  }, [target, file]);
  return target && file && !isViewerMode ? <Suspense fallback={null}>
    <StructureManager key={target.id} target={target} file={file} />
  </Suspense> : null;
}
