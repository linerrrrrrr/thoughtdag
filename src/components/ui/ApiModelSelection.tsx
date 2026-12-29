import { useRef, type ReactNode } from 'react';
import { ArrowDownAZ, ArrowUpDown, Image, Plus, RefreshCw, Search, X } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { addManualEntries, normalizeSearch, type ApiDraft } from '../../lib/api-editor';
import { isImeComposing } from '../../utils';

export function ChoiceStrip<T extends string>({ label, options, value, onChange }: {
  label: string; options: [T, ReactNode][]; value: T; onChange: (key: T) => void;
}) {
  return <div role="group" className="connection-segments" aria-label={label}>
    {options.map(([key, display]) => <button type="button" key={key} aria-pressed={value === key}
      onClick={() => { if (value !== key) onChange(key); }}>{display}</button>)}
  </div>;
}

type Props = {
  form: ApiDraft;
  change: (patch: Partial<ApiDraft>) => void;
  refresh: () => void;
  setError: (msg: string) => void;
  probing: boolean;
};

export default function ApiModelSelection({ form, change, refresh, setError, probing }: Props) {
  const t = useT();
  const manual = useRef<HTMLInputElement>(null);
  const { catalog, picked, mode, alphabetical, filter } = form;
  const authorized = form.access !== 'oauth' || !!form.apiKey;
  const query = normalizeSearch(filter);
  const rows = catalog.filter(m => (mode === 'selected' ? picked.has(m.id) : mode === 'vision' ? m.vision : true)
    && (!query || normalizeSearch(m.id).includes(query)));
  if (alphabetical) rows.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  const selected = rows.filter(m => picked.has(m.id)).length;
  const all = !!rows.length && selected === rows.length;
  const toggle = (ids: string[], select: boolean) => {
    const next = new Set(picked);
    for (const id of ids) {
      if (select) next.add(id); else next.delete(id);
    }
    if (next.size > 60) return setError(t('connections.modelLimit'));
    change({ picked: next });
  };
  const append = () => {
    try { change(addManualEntries(form)); manual.current?.focus(); }
    catch { setError(t('connections.invalidModel')); }
  };
  return <section className="connection-section api-models">
    <div className="connection-heading">
      <h4 className="text-title font-semibold">{t('connections.enable')}</h4>
      {authorized && !!catalog.length && <span className="text-meta text-ink-muted" aria-live="polite">
        {fmt(t('provider.pickedCount'), { n: picked.size })} / {catalog.length}
      </span>}
      {authorized && <div className="connection-actions ms-auto">
        {!form.preset.fixedModels && <button type="button" className="connection-link" data-provider-probe
          disabled={probing} onClick={refresh}>
          <RefreshCw size={14} className={probing ? 'animate-spin' : ''} aria-hidden />
          {t(catalog.length ? 'plan.refresh' : 'provider.probe')}
        </button>}
        {!form.manual && <button type="button" className="connection-link" data-manual-toggle
          onClick={() => { change({ manual: true }); requestAnimationFrame(() => manual.current?.focus()); }}>
          <Plus size={14} aria-hidden />{t('connections.manual')}</button>}
      </div>}
    </div>
    {!authorized ? <div className="text-ink-muted">{t('connections.authorizeFirst')}</div> : <>
      {form.manual && <div className="api-manual">
        <input data-editor="field" ref={manual} value={form.modelId} maxLength={2048} aria-label={t('connections.manualModel')}
          autoComplete="off" spellCheck={false} placeholder={t('connections.manualHint')}
          onChange={e => change({ modelId: e.target.value })} onKeyDown={event => {
            if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); append(); }
          }} />
        <button type="button" className="settings-add-button" disabled={!form.modelId.trim()} data-manual-add
          onClick={append}>{t('connections.add')}</button>
        <button className="connection-icon" type="button" aria-label={t('common.close')} onClick={() => change({ manual: false })}>
          <X size={15} aria-hidden /></button>
      </div>}
      {catalog.length ? <>
        <div className="api-list-controls">
          <label data-editor-frame="field" className="connection-search">
            <Search size={15} aria-hidden />
            <input data-editor="embedded" type="search" autoComplete="off" value={filter} placeholder={t('connections.searchModel')}
              aria-label={t('connections.searchModel')} onChange={e => change({ filter: e.target.value })} />
          </label>
          <ChoiceStrip<ApiDraft['mode']> label={t('connections.enable')} value={mode} onChange={mode => change({ mode })}
            options={[[ 'all', t('connections.all') ], [ 'selected', t('connections.selected') ], [ 'vision', t('connections.images') ]]} />
        </div>
        <div className="api-table">
          <div className="api-table-head text-meta text-ink-muted">
            <input type="checkbox" aria-label={t('connections.selectResults')} checked={all} disabled={!rows.length}
              ref={el => { if (el) el.indeterminate = selected > 0 && !all; }}
              onChange={() => toggle(rows.map(m => m.id), !all)} />
            <button type="button" aria-pressed={alphabetical} onClick={() => change({ alphabetical: !alphabetical })}>
              {t('connections.model')} ID {alphabetical ? <ArrowDownAZ size={15} aria-hidden /> : <ArrowUpDown size={14} aria-hidden />}
            </button>
            <span>{t('connections.vision')}</span>
          </div>
          <div className="api-table-body" key={mode + filter + alphabetical}>
            {rows.map(model => <div key={model.id} className="api-table-row" data-api-model={model.id}>
              <label>
                <input type="checkbox" checked={picked.has(model.id)} onChange={event => toggle([model.id], event.target.checked)} />
                <code>{model.id}</code>
              </label>
              <button type="button" className="connection-icon" aria-pressed={!!model.vision}
                aria-label={model.id + ' · ' + t('connections.vision')} data-tooltip={t('provider.visionToggle')}
                onClick={() => change({ catalog: catalog.map(item => item === model ? { ...item, vision: !item.vision } : item) })}>
                <Image size={16} aria-hidden />
              </button>
            </div>)}
            {!rows.length && <div className="connection-empty">{t('connections.empty')}</div>}
          </div>
        </div>
      </> : !form.manual && <div className="connection-empty">{t('connections.noModels')}</div>}
    </>}
  </section>;
}
