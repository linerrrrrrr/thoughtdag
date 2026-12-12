import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import type { Attachment } from '../types';
import type { OverviewRulerMark } from '../lib/overview-ruler';
import type { OfficeReading } from './OfficeDocumentPreview';
import { attachmentOfficeFormat } from '../lib/office-formats';
import { configuredDocumentEngine, discoverDocumentEngine, documentModeVersion, subscribeDocumentMode, type DocumentEngine } from '../lib/document-engine';
import { useT } from '../i18n';

const BuiltinDocumentEditor = lazy(() => import('./SuperDocEditor'));
const OfficeDocumentEditor = lazy(() => import('./OfficeDocumentEditor'));

export interface DocumentEditorProps {
  nodeId: string;
  attachment: Attachment;
  compact?: boolean;
  readOnly?: boolean;
  onEditingChange?: (attachmentId: string, active: boolean) => void;
  actionsHost?: HTMLElement | null;
  statusHost?: HTMLElement | null;
  rulerMark?: OverviewRulerMark;
  reading?: OfficeReading;
  onRulerMarkHandled?: (mark: OverviewRulerMark) => void;
}

/** The same document entry points share one engine selection per page. */
export default function DocumentEditor(props: DocumentEditorProps) {
  const t = useT();
  const generation = useSyncExternalStore(subscribeDocumentMode, documentModeVersion);
  const comparison = attachmentOfficeFormat(props.attachment) === 'docx';
  const [engine, setEngine] = useState<DocumentEngine | undefined>(configuredDocumentEngine);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!comparison) return;
    let current = true;
    void discoverDocumentEngine(attempt > 0).then(value => {
      if (current) { setEngine(value); setFailed(false); }
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [attempt, comparison, generation]);
  if (comparison && !engine) return <div className="flex flex-wrap items-center gap-related p-surface-inset text-control text-ink-muted" role={failed ? 'alert' : 'status'}>
    {t(failed ? 'officeDocument.unavailable' : 'officeDocument.loading')}
    {failed && <button type="button" className="rounded-control px-3 py-1.5 hover:bg-wash" onClick={() => {
      setFailed(false); setAttempt(value => value + 1);
    }}>{t('officeDocument.retry')}</button>}
  </div>;
  return <Suspense fallback={<p className="text-control text-ink-muted" role="status">{t('officeDocument.loading')}</p>}>
    {!comparison || engine === 'office' ? <OfficeDocumentEditor key={generation} {...props} /> : <BuiltinDocumentEditor {...props} />}
  </Suspense>;
}
