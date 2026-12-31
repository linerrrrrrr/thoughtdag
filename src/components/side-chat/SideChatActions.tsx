import { useReactFlow } from '@xyflow/react';
import { CornerUpLeft, LocateFixed, MessagesSquare, PanelLeftOpen, Plus } from 'lucide-react';
import { protect } from './side-chat-dom';
import { motionDuration } from '../../lib/motion';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { useUiStore } from '../../lib/ui-store';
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

export function SideChatMenu({ id, item, onClose, canCreate, canMinimize = true, cards = 0 }: {
  id: string; item?: string; onClose?: () => void; canCreate: boolean; canMinimize?: boolean; cards?: number;
}) {
  const t = useT();
  const { count, detached, discussions } = useSideInfo(id);
  const nodes = useStore(s => discussions.length ? s.nodes : null);
  const { fold, toggle } = useSideToggle(id);
  const showToggle = (count > 0 || cards > 0) && (canMinimize || fold?.label !== 'sideChat.hide');
  const role = item ? undefined : 'menuitem';
  return <>
    {detached && item && <ReturnToSide id={id} item={item} onClose={onClose} />}
    {discussions.map(target => {
      const node = nodes?.find(n => n.id === target && !n.hidden);
      if (!node) return null;
      return <button key={target} type="button" role={role} className={item} data-locate-discussion={target} onClick={() => {
        onClose?.();
        useStore.getState().setSelectedNodeId(target);
        useUiStore.getState().setArrivalFocusNodeId(target);
      }}><LocateFixed size={14} />{t('discussion.sourceLink')} #{node.data.nodeNumber}</button>;
    })}
    {showToggle && <button type="button" role={role} data-show-side className={item} onClick={() => { onClose?.(); toggle(); }}>
      <PanelLeftOpen size={14} />{t(fold?.label ?? (count ? 'sideChat.title' : 'cards.cards'))} ({count || cards})
    </button>}
    {canCreate && <button type="button" role={role} data-new-chat className={item} onClick={() => { onClose?.(); askSide(id); }}>
      <Plus size={14} />{t('sideChat.new')}
    </button>}
  </>;
}

export function SideChatActions({ id, reading = false, cards = 0 }: { id: string; reading?: boolean; cards?: number }) {
  const t = useT();
  const { count, detached } = useSideInfo(id);
  const { fold, popup, toggle } = useSideToggle(id, reading);
  const title = reading ? 'sideChat.panels' : count ? 'sideChat.title' : cards ? 'cards.cards' : 'sideChat.new';
  const sideLabel = t(fold?.label ?? (popup ? 'sideChat.dock' : !reading && count ? 'sideChat.resume' : title));
  return <span className="side-chat-actions nodrag nopan" data-cursor="native" data-export-omit="" data-flow-actions={id}
    data-reading-panels={reading || undefined} {...protect}>
    {detached && <ReturnToSide id={id} />}
    <button type="button" data-flow-resume aria-label={sideLabel} aria-expanded={!!fold} data-tooltip={sideLabel} onClick={toggle}>
      <MessagesSquare /><span>{t(title)}</span>{!!(count || cards) && <b>{count || cards}</b>}
    </button>
  </span>;
}
