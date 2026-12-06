import { useEffect, useRef, useState } from 'react';
import type { SuperDoc } from 'superdoc';
import type { SelectionSlice } from 'superdoc/ui';
import { useT } from '../i18n';
import { applyParagraphOperations, paragraphOperations, readDocxParagraphs, type ParagraphFields } from '../lib/docx-paragraph';

export default function DocxParagraphPanel({ instance, selection, disabled, onApplied, onCancel }: {
  instance: SuperDoc; selection: SelectionSlice | null; disabled: boolean; onApplied: () => void; onCancel: () => void;
}) {
  const t = useT();
  const [source, setSource] = useState<Awaited<ReturnType<typeof readDocxParagraphs>>>();
  const [draft, setDraft] = useState<ParagraphFields>();
  const [failed, setFailed] = useState(false);
  const [applying, setApplying] = useState(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    let current = true;
    void readDocxParagraphs(instance, selection).then(value => {
      if (current) { setSource(value); setDraft(value.fields); }
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; alive.current = false; };
  }, [instance, selection]);

  const operations = source && draft && paragraphOperations(source.fields, draft);
  const apply = async () => {
    if (!source || !operations?.length || disabled || applying) return;
    setApplying(true);
    try {
      const success = await applyParagraphOperations(instance, source.paragraphs, operations);
      if (!alive.current) return;
      if (success) onApplied();
      else setFailed(true);
    } catch { if (alive.current) setFailed(true); }
    finally { if (alive.current) setApplying(false); }
  };
  const placeholder = (key: keyof ParagraphFields) => t(source?.mixed.has(key) ? 'nativeDocument.mixed' : 'nativeDocument.inherited');
  const field = (key: 'before' | 'after' | 'left' | 'right' | 'amount' | 'line', label: string, min?: number) =>
    <label>{label}<input className="native-document-select" type="number" step="any" min={min}
      data-docx-field={key} value={draft?.[key] ?? ''} placeholder={placeholder(key)}
      disabled={key === 'amount' && !['firstLine', 'hanging'].includes(draft?.special ?? '')}
      onChange={event => draft && setDraft({ ...draft, [key]: event.target.value,
        ...(key === 'line' && event.target.value && !draft.rule ? { rule: 'auto' } : {}) })} /></label>;

  return <>
    {draft && <fieldset className="docx-paragraph-fields" disabled={disabled || applying}>
      {field('before', t('nativeDocument.spaceBefore'), 0)}
      {field('after', t('nativeDocument.spaceAfter'), 0)}
      <label>{t('nativeDocument.lineRule')}<select className="native-document-select" data-docx-field="rule"
        value={draft.rule} onChange={event => setDraft({ ...draft, rule: event.target.value as ParagraphFields['rule'] })}>
        {!draft.rule && <option value="">{placeholder('rule')}</option>}
        {(['auto', 'exact', 'atLeast'] as const).map(rule => <option key={rule} value={rule}>{t(`nativeDocument.line.${rule}`)}</option>)}
      </select></label>
      {field('line', t(!draft.rule || draft.rule === 'auto' ? 'nativeDocument.lineMultiple' : 'nativeDocument.linePoints'), 0)}
      {field('left', t('nativeDocument.indentLeft'))}
      {field('right', t('nativeDocument.indentRight'))}
      <label>{t('nativeDocument.specialIndent')}<select className="native-document-select" data-docx-field="special"
        value={draft.special} onChange={event => setDraft({ ...draft, special: event.target.value as ParagraphFields['special'] })}>
        {!draft.special && <option value="">{placeholder('special')}</option>}
        {(['none', 'firstLine', 'hanging'] as const).map(mode => <option key={mode} value={mode}>{t(`nativeDocument.indent.${mode}`)}</option>)}
      </select></label>
      {field('amount', t('nativeDocument.indentAmount'), 0)}
    </fieldset>}
    {failed && <span role="alert">{t('nativeDocument.commandFailed')}</span>}
    {!failed && !draft && <span role="status">{t('reader.loading')}</span>}
    <div className="docx-paragraph-actions">
      <button type="button" className="native-document-text-action" onClick={onCancel}>{t('common.cancel')}</button>
      <button type="button" className="native-document-text-action native-document-save" data-docx-apply-paragraph
        disabled={disabled || applying || !operations?.length} onClick={() => void apply()}>{t('nativeDocument.apply')}</button>
    </div>
  </>;
}
