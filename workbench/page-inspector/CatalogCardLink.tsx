import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ExternalLink, PanelsTopLeft } from 'lucide-react';
import { useDismissableLayer } from '../../src/lib/use-dismissable-layer';
import type { ComponentCard } from '../catalog';
import { storyLink } from '../navigation';

const OpenCatalogCard = createContext<((card: ComponentCard) => void) | null>(null);

export function CatalogCardDismissal({dialog}: {dialog:HTMLDialogElement}) {
  const root = useRef(document.getElementById('storybook-root'));
  useDismissableLayer({
    open:true, refs:[root], onDismiss:() => dialog.requestClose(),
    dismissOnOutside:false, restoreFocus:false, priority:-1,
  });
  return null;
}

export function CatalogCardLink({card, className, label, describedBy, children}: {
  card: ComponentCard;
  className: string;
  label?: string;
  describedBy?: string;
  children: ReactNode;
}) {
  const open = useContext(OpenCatalogCard);
  return <a className={className} href={storyLink(card.storyId)} aria-haspopup="dialog"
    aria-label={label} aria-describedby={describedBy} onClick={event => {
      if (!open || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      open(card);
    }}>{children}<PanelsTopLeft size={14} aria-hidden="true"/></a>;
}

function CatalogCardDialog({card, close}: {card: ComponentCard; close: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useDismissableLayer({open:true, refs:[content], onDismiss:close});
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  },[]);

  const url = new URL('iframe.html', location.href);
  url.searchParams.set('id',card.storyId);
  url.searchParams.set('viewMode','story');
  url.searchParams.set('wb-example','catalog-card');
  return <dialog ref={dialog} data-scrim="viewport" className="pi-catalog-dialog" aria-label="组件说明卡"
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="pi-catalog-content" ref={content}>
      <header>
        <button type="button" onClick={close}><ArrowLeft size={16} aria-hidden="true"/>返回检查结果</button>
        <a href={storyLink(card.storyId)} target="_blank" rel="noreferrer">在新标签页打开<ExternalLink size={14} aria-hidden="true"/></a>
      </header>
      <iframe title={'组件说明卡 · '+card.title} src={url.href}/>
    </div>
  </dialog>;
}

export function CatalogCardHost({children}: {children:ReactNode}) {
  const [card,setCard] = useState<ComponentCard | null>(null);
  return <OpenCatalogCard.Provider value={setCard}>
    {children}
    {card && <CatalogCardDialog card={card} close={() => setCard(null)}/>}
  </OpenCatalogCard.Provider>;
}
