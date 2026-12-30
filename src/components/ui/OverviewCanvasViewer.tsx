import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, Copy, Download, Maximize2, Package } from 'lucide-react';
import { fmt, useI18n, useT } from '../../i18n';
import { useAppearance } from '../../lib/appearance';
import { downloadFile } from '../../lib/export';
import type { OverviewSource } from '../../lib/overview-canvases';
import type { OverviewExport } from '../../lib/overview-export';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import type { OverviewControls, PreviewFrame } from '../../lib/visual-frame';

interface Props {
  source: OverviewSource;
  fromLibrary: boolean;
  restore: RefObject<HTMLElement | null>;
  onClose: () => void;
  onCopy: () => Promise<void>;
  busy: boolean;
  error: string;
}

export default function OverviewCanvasViewer({ source, fromLibrary, restore, onClose, onCopy, busy, error }: Props) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const theme = useAppearance(state => state.resolved);
  const panel = useRef<HTMLElement>(null);
  const frame = useRef<PreviewFrame>(null);
  const [controls, setControls] = useState<OverviewControls>();
  const [review, setReview] = useState<OverviewExport>();
  const [approved, setApproved] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState('');
  const scene = review?.sample ?? source.scene;
  const leave = () => {
    if (review) {
      setApproved(false);
      setStatus('');
      setReview(undefined);
    } else onClose();
  };
  const close = useRef(leave);
  useLayoutEffect(() => { close.current = leave; });
  useDismissableLayer({ open: true, refs: [panel], modal: true, dismissOnOutside: false,
    restoreFocusRef: restore, onDismiss: leave });
  useLayoutEffect(() => {
    const element = frame.current!;
    let alive = true;
    setControls(undefined);
    setFailed(false);
    element.overview = {
      lang, theme, scene,
      ready: next => { if (alive) setControls(next); },
      fail: () => { if (alive) setFailed(true); },
      close: () => { if (alive) close.current(); },
    };
    const host = window as Window & { launchPreviewFrame?: (frame: HTMLIFrameElement) => void };
    if (host.launchPreviewFrame) host.launchPreviewFrame(element);
    else element.src = new URL(location.pathname, location.href).href;
    return () => { alive = false; delete element.overview; };
  }, [lang, theme, scene]);

  async function prepare() {
    if (!controls || preparing) return;
    setPreparing(true);
    setStatus('');
    try {
      const { prepareOverviewExport } = await import('../../lib/overview-export');
      const pack = await prepareOverviewExport(source.scene, source.name, controls.startPoint);
      if (pack) setReview(pack);
      else setStatus(t('overview.noContent'));
    } catch { setStatus(t('overview.exportFailed')); }
    finally { setPreparing(false); }
  }

  return <div data-scrim="none" className="contents"><section role="dialog" aria-modal="true" aria-label={source.name} ref={panel} tabIndex={-1}
    data-overview-viewer className="overview-viewer">
    <header className="overview-viewer-head">
      <button type="button" data-button="quiet" data-overview-back onClick={leave}>
        <ArrowLeft size={16} aria-hidden />{t(review ? 'overview.inspect' : 'settings.demoCanvas')}
      </button>
      <h2 className="text-title font-semibold" data-tooltip={source.name} data-tooltip-overflow>{source.name}</h2>
      <button type="button" data-button="quiet" disabled={!controls || failed} onClick={() => controls?.focus()}>
        <Maximize2 size={16} aria-hidden />{t('visual.all')}
      </button>
      {!review && (fromLibrary
        ? <button type="button" data-button="primary" disabled={!controls || failed || busy} onClick={onCopy}>
            <Copy size={16} aria-hidden />{t('overview.copyToList')}
          </button>
        : <button type="button" data-button="primary" data-overview-review disabled={!controls || failed || preparing} onClick={prepare}>
            <Package size={16} aria-hidden />{t('overview.review')}
          </button>)}
    </header>
    <div className="overview-frame">
      <iframe key={review ? 'review' : 'preview'} ref={frame} data-visual-frame data-type-surface="native-document"
        aria-label={source.name} sandbox="allow-scripts allow-same-origin" />
      {(!controls || failed) && <div className="text-control" role="status">{t(failed ? 'overview.loadFailed' : 'overview.loading')}</div>}
    </div>
    {review && <div className="overview-review text-control">
      <div>
        <strong>{fmt(t('overview.package'), { n: review.sample.graph.nodes.length, edges: review.sample.graph.edges.length,
          size: review.bytes.size > 1048576 ? (review.bytes.size / 1048576).toFixed(1) + ' MB' : Math.ceil(review.bytes.size / 1024) + ' KB' })}</strong>
        <p className="text-meta text-ink-muted">{fmt(t('overview.exclusions'), { nodes: review.excluded, files: review.omitted })}</p>
        {!!review.files.length && <details>
          <summary>{fmt(t('overview.attachments'), { n: review.count })}</summary>
          <ul>{review.files.map(file => <li key={file.key}>{file.name}</li>)}</ul>
        </details>}
      </div>
      {review.flagged ? <span role="alert" className="text-danger">{t('overview.flagged')}</span>
        : <label><input type="checkbox" data-overview-approve checked={approved} onChange={event => setApproved(event.target.checked)} />
          {t('overview.approve')}</label>}
      <button type="button" data-button="primary" data-overview-export disabled={!controls || failed || !approved || review.flagged}
        onClick={() => {
          downloadFile('overview.default.json', review.bytes, 'application/json');
          setStatus(t('overview.exported'));
        }}><Download size={16} aria-hidden />{t('overview.export')}</button>
    </div>}
    <footer className="overview-status text-control" aria-live="polite">
      {error || status || t(review ? 'overview.reviewHint' : 'overview.readOnly')}
    </footer>
  </section></div>;
}
