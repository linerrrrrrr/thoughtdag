import { useId, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, KeyRound } from 'lucide-react';
import { useT } from '../../i18n';
import {
  canUseResponses, changeRegion, fetchEntries, formError, hasRegion, providerFromDraft,
  serviceName, usesPlanKey, type ApiDraft, type ApiDrafts,
} from '../../lib/api-editor';
import { commitProvider } from '../../lib/use-connection-settings';
import type { ModelConnection } from '../../lib/model-connections';
import { startOpenRouterOAuth } from '../../lib/openrouter-oauth';
import type { AgentRuntime } from '../../types';
import ConnectionLogo from './ConnectionLogo';
import ApiModelSelection, { ChoiceStrip } from './ApiModelSelection';

function ApiField({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return <div className="connection-line">
    {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
    <div className="api-field">{children}</div>
  </div>;
}

export default function ApiConnectionEditor({ form, drafts, runtime, onSave, onCancel }: {
  form: ApiDraft; drafts: ApiDrafts; runtime?: AgentRuntime;
  onSave: (source?: ModelConnection) => void; onCancel: () => void;
}) {
  const t = useT();
  const id = useId();
  const { preset, original, access } = form;
  const [error, setError] = useState('');
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [renew, setRenew] = useState(false);
  const inFlight = useRef(0);
  const endpointChanged = original && (form.address.trim() !== original.baseURL || form.apiKey.trim() !== original.apiKey
    || form.protocol !== (original.protocol ?? 'chat'));
  const savedSecret = !renew && original && form.apiKey === original.apiKey && form.apiKey;
  const change = (patch: Partial<ApiDraft>) => {
    inFlight.current++;
    setError('');
    setProbing(false);
    drafts.change(form.key, patch);
  };
  const probe = async () => {
    const error = formError(form);
    if (error) return setError(error);
    const ticket = ++inFlight.current;
    setError('');
    setProbing(true);
    try {
      const result = await fetchEntries(form);
      if (ticket === inFlight.current) change(result);
    } catch (err) {
      if (ticket === inFlight.current) setError(err instanceof Error ? err.message : t('provider.probeEmpty'));
    } finally { if (ticket === inFlight.current) setProbing(false); }
  };
  const save = async () => {
    const error = formError(form);
    if (error) return setError(error);
    if (!form.picked.size || form.picked.size > 60 || saving) return;
    setSaving(true);
    setError('');
    try {
      const item = await commitProvider(providerFromDraft(form), original);
      drafts.clear(form.key);
      onSave(item);
    } catch (err) { setError(err instanceof Error ? err.message : t('storage.writeFailed')); }
    finally { setSaving(false); }
  };
  return <>
    <div className="settings-page-scroll">
      <fieldset disabled={saving} className="connection-stack api-editor text-control" data-api-editor={preset.id}>
        <section className="connection-section">
          <div className="connection-heading">
            <ConnectionLogo source={preset.id} size={22} />
            <h4 className="text-title font-semibold">{serviceName(preset)}</h4>
            {(usesPlanKey(preset) || preset.noKey) && <span className="text-meta connection-badge">
              {t(preset.noKey ? 'connections.local' : 'connections.subscriptionKey')}</span>}
          </div>
          <div className="connection-sheet">
            <ApiField label={t('connections.apiName')} htmlFor={id + '-name'}>
              <input data-editor="field" id={id + '-name'} name="connectionName" type="text" maxLength={40} value={form.name}
                autoComplete="off" placeholder={serviceName(preset)} onChange={e => change({ name: e.target.value })} />
            </ApiField>
            {hasRegion(preset) && <ApiField label={t('connections.region')}>
              <ChoiceStrip label={t('connections.region')} value={preset.region ?? 'zh'}
                onChange={lang => change(changeRegion(form, lang))} options={[[ 'zh', t('connections.china') ], [ 'en', t('connections.global') ]]} />
            </ApiField>}
            {(preset.id === 'custom' || preset.id === 'ollama') && <ApiField label={t('connections.apiAddress')} htmlFor={id + '-url'}>
              <input data-editor="field" id={id + '-url'} name="baseURL" type="url" autoComplete="off" maxLength={512}
                value={form.address} placeholder="https://example.com/v1" spellCheck={false} onChange={event => {
                  const address = event.target.value;
                  const clear = !!form.apiKey && address.trim() !== form.address.trim();
                  change({ address, ...(clear && { apiKey: '' }) });
                  if (clear) setError(t('connections.keyChange'));
                }} />
            </ApiField>}
            {canUseResponses(preset.id) && <ApiField label={t('connections.protocol')}>
              {runtime === 'codex' ? 'Responses' :
                <ChoiceStrip<ApiDraft['protocol']> label={t('connections.protocol')} value={form.protocol}
                  options={[[ 'responses', 'Responses' ], [ 'chat', 'Chat Completions' ]]} onChange={protocol => change({ protocol })} />}
            </ApiField>}
            {(preset.id === 'custom' || preset.id === 'openrouter') && <ApiField label={t('connections.apiAuth')}>
              <ChoiceStrip<ApiDraft['access']> label={t('connections.apiAuth')} value={access} onChange={access => change({ access, apiKey: '' })}
                options={[[ 'key', t('connections.apiKey') ], preset.id === 'custom'
                  ? [ 'none', t('connections.apiNoKey') ] : [ 'oauth', t('connections.apiOAuth') ]]} />
            </ApiField>}
            {access === 'key' && <ApiField label={t(usesPlanKey(preset) ? 'connections.subscriptionKey' : 'connections.apiKey')} htmlFor={id + '-key'}>
              <div className="api-key">
                <KeyRound size={15} aria-hidden />
                <input data-editor="field" id={id + '-key'} name="apiKey" type="password" spellCheck={false} autoComplete="new-password"
                  placeholder={savedSecret ? '••••••••••••' : undefined} value={savedSecret ? '' : form.apiKey}
                  onChange={event => { setRenew(true); change({ apiKey: event.target.value }); }} />
                {preset.keyUrl && <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="connection-link">
                  {t('connections.getKey')}<ExternalLink size={13} aria-hidden /></a>}
              </div>
            </ApiField>}
            {access === 'oauth' && <ApiField label={t('connections.auth')}>
              <div className="connection-actions">
                <span className={form.apiKey ? 'connection-ready' : 'text-ink-muted'}>
                  {t(form.apiKey ? 'connections.authorized' : 'connections.notAuthorized')}</span>
                <button type="button" className="settings-add-button" onClick={() => void startOpenRouterOAuth()}>
                  <ExternalLink size={14} aria-hidden />{t('connections.authorize')}</button>
              </div>
            </ApiField>}
          </div>
        </section>
        <ApiModelSelection form={form} change={change} setError={setError} refresh={() => void probe()} probing={probing} />
      </fieldset>
    </div>
    <footer data-action-group="form" className="settings-page-footer connection-footer text-control">
      <span role="status" className={error ? 'text-danger' : 'text-ink-muted'}>
        {error || (endpointChanged && original.verifiedModels && t('connections.apiReset'))}
      </span>
      <div data-action-pair>
        <button type="button" disabled={saving} data-button="quiet" onClick={() => {
          inFlight.current++; drafts.clear(form.key); onCancel();
        }}>{t('common.cancel')}</button>
        <button type="button" data-provider-save disabled={saving || probing || !form.picked.size || (access === 'oauth' && !form.apiKey)}
          data-button="primary" onClick={() => void save()}>
          {t(original ? 'connections.save' : runtime ? 'connections.saveContinue' : 'connections.saveConnection')}
        </button>
      </div>
    </footer>
  </>;
}
