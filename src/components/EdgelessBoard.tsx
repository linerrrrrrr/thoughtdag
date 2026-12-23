import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Import, Move } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { BoardSession, type BoardState } from '../lib/edgeless';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

export default function EdgelessBoard({ project, onClose }: { project: string; onClose: () => void }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  const session = useRef<BoardSession | null>(null);
  const [state, setState] = useState<BoardState>('loading');
  const [feedback, setFeedback] = useState('');
  const [discard, setDiscard] = useState(false);
  const [closing, setClosing] = useState(false);
  const failed = state === 'failed' || state === 'conflict';

  const abandoning = useRef(false);
  useLayoutEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (session.current?.dirty) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      session.current?.dispose(abandoning.current);
      session.current = null;
    };
  }, []);

  async function close() {
    if (closing) return;
    if (failed) { setDiscard(true); return; }
    setClosing(true);
    if (!session.current || await session.current.flush()) onClose();
    else setClosing(false);
  }

  useDismissableLayer({
    open: true, refs: [panel], modal: true, dismissOnOutside: false,
    onDismiss: () => { if (discard) setDiscard(false); else void close(); },
  });
  const button = 'inline-flex items-center justify-center gap-1.5 rounded-control px-3 py-2 text-control text-ink hover:bg-wash disabled:opacity-50';
  return createPortal(
    <div ref={panel} role="dialog" aria-modal="true" aria-label={t('board.title')} data-edgeless-panel
      data-type-surface="portal" className="fixed inset-0 z-[100] flex flex-col bg-card text-ink"
      onKeyDown={event => { if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation(); }}>
      <div className="flex shrink-0 items-center gap-2 flex-wrap border-b border-line px-3 py-2">
        <button className={button} data-board-close onClick={() => void close()} disabled={closing}>
          <ArrowLeft size={16}/>{t('board.back')}
        </button>
        <strong className="text-title">{t('board.title')}</strong>
        <span className="text-control text-ink-muted">{t('board.hint')}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <span role="status" className={failed ? 'text-control text-danger' : 'text-control text-ink-muted'}
            data-board-state={state}>{state === 'saved' && feedback ? feedback : t(`board.${state}`)}</span>
          {failed && <button className={button} onClick={() => setDiscard(true)}>{t('board.exit')}</button>}
          {state === 'failed' && <button className={button} onClick={() => void session.current?.flush()}>{t('board.retry')}</button>}
          <button className={button} data-board-append disabled={state !== 'saved' || closing}
            onClick={() => setFeedback(fmt(t('board.added'), { n: session.current?.append() ?? 0 }))}>
            <Import size={15}/>{t('board.append')}
          </button>
          <button className={button} data-board-apply disabled={state !== 'saved' || closing}
            onClick={() => setFeedback(fmt(t('board.applied'), { n: session.current?.applyPositions() ?? 0 }))}>
            <Move size={15}/>{t('board.apply')}
          </button>
        </div>
      </div>
      {discard && <div role="alert" className="flex items-center justify-center flex-wrap gap-2 bg-wash text-control p-2">
        {t('board.unsaved')}
        <button className={button} onClick={() => setDiscard(false)}>{t('board.stay')}</button>
        <button className={button} onClick={() => { abandoning.current = true; onClose(); }}>{t('board.discard')}</button>
      </div>}
      <iframe data-type-surface="native-document" aria-label={t('board.title')} data-edgeless-frame className="min-h-0 w-full flex-1 border-0"
        inert={closing || discard || state === 'unavailable'} src={import.meta.env.BASE_URL + 'edgeless/board.html'}
        onLoad={event => {
          if (session.current) return;
          const board = new BoardSession(project, setState);
          session.current = board;
          void board.open(event.currentTarget).catch(() => setState('unavailable'));
        }}/>
    </div>, document.body,
  );
}
