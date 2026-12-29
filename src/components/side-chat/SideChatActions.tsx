import { useReactFlow } from '@xyflow/react';
import { CornerUpLeft, MessagesSquare, PanelLeftOpen, Plus } from 'lucide-react';
import { protect } from './side-chat-dom';
import { motionDuration } from '../../lib/motion';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { attachSide } from '../../lib/side-chat';
import { askSide, showSide, toggleSide, useSideInfo, useSideView } from './side-chat-view';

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
  const open = useSideView(s => s.view?.owner === id && s.view.mode === 'dock' && !s.view.reading);
  const role = item ? undefined : 'menuitem';
  return <>
    {detached && item && <ReturnToSide id={id} item={item} onClose={onClose} />}
    {count > 0 && <button type="button" role={role} data-show-side className={item} onClick={() => { onClose?.(); toggleSide(id); }}>
      <PanelLeftOpen size={14} />{t(open ? 'sideChat.fold' : 'sideChat.title')} ({count})
    </button>}
    {canCreate && <button type="button" role={role} data-new-chat className={item} onClick={() => { onClose?.(); askSide(id); }}>
      <Plus size={14} />{t('sideChat.new')}
    </button>}
  </>;
}

export function SideChatActions({ id, reading = false }: { id: string; reading?: boolean }) {
  const t = useT();
  const { count, detached } = useSideInfo(id);
  const mode = useSideView(s => s.view?.owner === id ? s.view.mode : null);
  const expanded = mode === 'dock' || (reading && !count && mode === 'rail');
  const sideLabel = reading && mode !== 'passage' ? t(expanded ? 'sideChat.foldPanels' : 'sideChat.panels')
    : t(mode === 'dock' ? 'sideChat.fold' : mode === 'passage' ? 'sideChat.dock' : count ? 'sideChat.resume' : 'sideChat.new');
  return <span className="side-chat-actions nodrag nopan" data-cursor="native" data-export-omit="" data-flow-actions={id}
    data-reading-panels={reading || undefined} {...protect}>
    {detached && <ReturnToSide id={id} />}
    <button type="button" data-flow-resume aria-label={sideLabel} aria-expanded={expanded} data-tooltip={sideLabel}
      onClick={() => toggleSide(id, reading)}>
      <MessagesSquare /><span>{t(reading ? 'sideChat.panels' : count ? 'sideChat.title' : 'sideChat.new')}</span>{count > 0 && <b>{count}</b>}
    </button>
  </span>;
}
