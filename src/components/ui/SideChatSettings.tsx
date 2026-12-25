import { useId, useState } from 'react';
import { fmt, useT } from '../../i18n';
import { displayModelName, groupBySource, modelName } from '../../lib/model-sources';
import { defaults, historyOptions, saveSideChatPreferences, sideChatModels, useSideChatPreferences } from '../../lib/side-chat';
import { useUiStore } from '../../lib/ui-store';
import { useModels } from '../../lib/use-models';

const field = 'settings-field-control min-h-8 rounded-control border border-line bg-wash px-2 py-1 text-control text-ink focus-visible:outline-accent';

export default function SideChatSettings({ onBack }: { onBack?: () => void }) {
  const t = useT();
  const id = useId();
  const [failed, setFailed] = useState(false);
  const selected = useUiStore(s => s.selectedModel);
  const { saved, draft } = useSideChatPreferences();
  const settings = draft ?? saved;
  const { models, model } = sideChatModels(useModels(), selected, settings.model);
  const dirty = settings.model !== saved.model || settings.history !== saved.history || settings.instructions !== saved.instructions;
  const change = (patch: Partial<typeof settings>) => {
    setFailed(false);
    useSideChatPreferences.setState({ draft: { ...settings, ...patch } });
  };
  const cancel = () => {
    useSideChatPreferences.setState({ draft: null });
    setFailed(false);
    onBack?.();
  };
  const save = () => {
    try {
      saveSideChatPreferences(settings);
      setFailed(false);
      onBack?.();
    } catch { setFailed(true); }
  };
  const row = onBack ? 'flex flex-col gap-related' : 'settings-field-row';
  return <section className={onBack ? 'flex flex-col gap-surface-inset' : 'settings-field-section'} data-side-chat-settings>
    <p className="text-control text-ink-muted">{t('sideChat.scope')}</p>
    <div>
      <div className={row}>
        <label htmlFor={id} className="settings-field-title">{t('sideChat.model')}</label>
        <select id={id} className={field} data-side-chat-model value={settings.model}
          onChange={event => change({ model: event.target.value })}>
          <option value="">{t('sideChat.follow')}</option>
          {settings.model && !model && <option value={settings.model} disabled>{displayModelName(settings.model)}</option>}
          {groupBySource(models).map(source => <optgroup key={source.key} label={[source.label, source.detail].filter(Boolean).join(' · ')}>
            {source.models.map(item => <option key={item.id} value={item.id}>{modelName(item, source)}</option>)}
          </optgroup>)}
        </select>
      </div>
      {(!settings.model || !model) && <p className="settings-field-hint">
        {model ? fmt(t('sideChat.using'), { model: displayModelName(model.id, model.name) }) : t('sideChat.noModel')}
        {!model && <button type="button" className="ms-2 text-accent hover:underline"
          onClick={() => useUiStore.getState().setApiKeyModalOpen(true, 'providers')}>{t('sideChat.connections')}</button>}
      </p>}
    </div>
    <div className={row}>
      <label htmlFor={id + '-history'} className="settings-field-title">{t('sideChat.history')}</label>
      <select id={id + '-history'} className={field} data-side-chat-history value={settings.history}
        onChange={event => change({ history: Number(event.target.value) })}>
        {historyOptions.map(n => <option key={n} value={n}>
          {n ? fmt(t('sideChat.turns'), { n }) : t('sideChat.noHistory')}
        </option>)}
      </select>
    </div>
    <div>
      <label className={onBack ? 'block mb-related settings-field-title' : 'settings-field-caption settings-field-title'} htmlFor={id + '-prompt'}>
        {t('sideChat.instructions')}
      </label>
      <textarea id={id + '-prompt'} data-editor="body" rows={onBack ? 3 : 5}
        placeholder={t('sideChat.example')} value={settings.instructions} onChange={event => change({ instructions: event.target.value })} />
    </div>
    {failed && <p role="alert" className="editor-error">{t('storage.writeFailed')}</p>}
    <div className="editor-actions">
      <button type="button" className="me-auto" data-editor-action="cancel" onClick={() => change(defaults)}>{t('sideChat.reset')}</button>
      <button type="button" data-editor-action="cancel" disabled={!onBack && !dirty} onClick={cancel}>{t('common.cancel')}</button>
      <button type="button" data-editor-action="save" disabled={!dirty || (!!settings.model && !model)} onClick={save}>{t('common.save')}</button>
    </div>
  </section>;
}
