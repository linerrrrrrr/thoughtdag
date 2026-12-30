import { useReactFlow } from '@xyflow/react';
import { CornerUpLeft, MessagesSquare, PanelLeftOpen, Plus } from 'lucide-react';
import { protect } from './side-chat-dom';
import { motionDuration } from '../../lib/motion';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { attachSide } from '../../lib/side-chat';
import { askSide, resumeSide, showSide, sideFold, useSideInfo, useSideView } from './side-chat-view';

function useSideToggle(id: string, reading = false) {
  const view = useSideView(s => s.view?.owner === id ? s.view : null);
  const fold = view && view.mode !== 'passage' && (reading || !view.reading) ? sideFold(view) : null;
  return { fold, popup: view?.mode === 'passage', toggle: fold?.run ?? (() => resumeSide(id, reading)) };
}

function ReturnToSide({ id, item, onClose }: { id: string; item?: string; onClose?: () => void }) {
  const t = useT();
  const flow = useReactFlow();
  const back = () => {
    onClose?.();
    const owner = attachSide(id);
    if (!owner) return;
    useStore.getState().setSelectedNodeId(owner);
    showSide(owner, id);
    requestAnimationFrame(() => void flow.fitView({ nodes: [{ id: owner }], maxZoom: 1, padding: .4, duration: motionDuration(130) }));
  };
  if (item) return <button type="button" data-return-side className={item} onClick={back}>
      <CornerUpLeft size={14} />{t('sideChat.back')}
    </button>;
  return <button type="button" data-back-chat aria-label={t('sideChat.back')} data-tooltip={t('sideChat.back')} onClick={back}>
    <CornerUpLeft /><span>{t('sideChat.back')}</span>
  </button>;
}

export function SideChatMenu({ id, item, onClose, canCreate }: {
  id: string; item?: string; onClose?: () => void; canCreate: boolean;
}) {
  const t = useT();
  const { count, detached } = useSideInfo(id);
  const { fold, toggle } = useSideToggle(id);
  const role = item ? undefined : 'menuitem';
  return <>
    {detached && item && <ReturnToSide id={id} item={item} onClose={onClose} />}
    {count > 0 && <button type="button" role={role} data-show-side className={item} onClick={() => { onClose?.(); toggle(); }}>
      <PanelLeftOpen size={14} />{t(fold?.label ?? 'sideChat.title')} ({count})
    </button>}
    {canCreate && <button type="button" role={role} data-new-chat className={item} onClick={() => { onClose?.(); askSide(id); }}>
      <Plus size={14} />{t('sideChat.new')}
    </button>}
  </>;
}

export function SideChatActions({ id, reading = false }: { id: string; reading?: boolean }) {
  const t = useT();
  const { count, detached } = useSideInfo(id);
  const { fold, popup, toggle } = useSideToggle(id, reading);
  const sideLabel = t(fold?.label ?? (popup ? 'sideChat.dock' : reading ? 'sideChat.panels' : count ? 'sideChat.resume' : 'sideChat.new'));
  return <span className="side-chat-actions nodrag nopan" data-cursor="native" data-export-omit="" data-flow-actions={id}
    data-reading-panels={reading || undefined} {...protect}>
    {detached && <ReturnToSide id={id} />}
    <button type="button" data-flow-resume aria-label={sideLabel} aria-expanded={!!fold} data-tooltip={sideLabel} onClick={toggle}>
      <MessagesSquare /><span>{t(reading ? 'sideChat.panels' : count ? 'sideChat.title' : 'sideChat.new')}</span>{count > 0 && <b>{count}</b>}
    </button>
  </span>;
}
