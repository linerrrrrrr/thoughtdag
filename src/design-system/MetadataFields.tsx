import { useLayoutEffect, useRef } from 'react';
import { LoaderCircle, WandSparkles } from 'lucide-react';
import { observeFormViewport } from '../lib/reveal-control';
import type { MessageKey } from '../i18n';

/** Form content shared by the editor and the isolated design reference.
 * The host owns request cancellation, persistence and dismissal. */
export function MetadataFields({ editorId, t, title, summary, writeTitle, writeSummary,
  busy, canGenerate, saveDisabled, generate, cancel, save, error }: {
  editorId: string;
  t: (key: MessageKey) => string;
  title: string;
  summary: string;
  writeTitle: (value: string) => void;
  writeSummary: (value: string) => void;
  busy?: boolean;
  canGenerate: boolean;
  saveDisabled?: boolean;
  generate: () => void;
  cancel: () => void;
  save: () => void;
  error?: string;
}) {
  const fieldsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (fieldsRef.current) return observeFormViewport(fieldsRef.current);
  }, []);
  return <>
    <div ref={fieldsRef} id={editorId} className="node-metadata-fields" data-disclosure-fields>
      <label className="node-metadata-field">
        <span>{t('node.metadataTitle')}</span>
        <input value={title} onChange={event => writeTitle(event.target.value)} autoFocus data-node-title-input data-editor="field"
          placeholder={t('node.metadataTitlePlaceholder')} />
      </label>
      <label className="node-metadata-field">
        <span>{t('node.metadataSummary')}</span>
        <textarea value={summary} onChange={event => writeSummary(event.target.value)} rows={2} data-node-summary-input data-editor="body"
          placeholder={t('node.metadataSummaryPlaceholder')}
          className="nowheel" />
      </label>
      {error && <p role="alert" className="editor-error">{error}</p>}
    </div>
    <div className="node-metadata-actions editor-actions" data-action-group="inline">
      <button type="button" onClick={generate} disabled={busy || !canGenerate}
        aria-label={t(busy ? 'node.metadataGenerating' : 'node.metadataGenerate')} aria-busy={busy || undefined}
        data-node-metadata-generate data-button="quiet" data-icon-only>
        {busy ? <LoaderCircle size={14} aria-hidden className="animate-spin" /> : <WandSparkles size={14} aria-hidden />}
      </button>
      <div data-action-pair>
        <button type="button" onClick={cancel} data-node-metadata-cancel data-editor-action="cancel">
          <span data-button-label>{t('common.cancel')}</span>
        </button>
        <button type="button" onClick={save} disabled={saveDisabled} data-node-metadata-save data-editor-action="save">
          <span data-button-label>{t('common.save')}</span>
        </button>
      </div>
    </div>
  </>;
}
