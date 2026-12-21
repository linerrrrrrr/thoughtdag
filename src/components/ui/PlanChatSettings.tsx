import { useRef, useState } from 'react';
import { fmt, useT } from '../../i18n';
import { isImeComposing } from '../../utils';
import { useInlineEditDismiss } from '../../lib/use-inline-edit-dismiss';
import { planAccountLabel, planModel, planModelId } from '../../../runtime/api-model-sources.mjs';
import { agentTarget } from '../../lib/agents/agent-runtime';
import { PLAN_USAGE_URL, planMessage } from '../../lib/plan-chat';
import { toast, useUiStore } from '../../lib/ui-store';
import { setPlanAlias, storedSourceModels, type ModelData, type PlanChat } from '../../lib/use-models';
import type { usePlanActions } from '../../lib/use-plan-actions';

const button = 'settings-add-button text-control disabled:opacity-50 max-w-full';

export function PlanAccountName({ account, current }: { account: PlanChat['accounts'][number]; current: boolean }) {
  const t = useT();
  const [draft, setDraft] = useState<string>();
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = planAccountLabel(account.id) ?? '';
  const edit = fmt(t('plan.aliasEdit'), { account: label });
  const save = () => {
    if (draft === undefined) return;
    try { setPlanAlias(account.id, draft); }
    catch { toast('error', t('storage.writeFailed')); }
    setDraft(undefined);
  };
  const dismiss = useInlineEditDismiss({
    active: draft !== undefined, ref, onOutside: save, onCancel: () => setDraft(undefined), restoreFocusRef: trigger,
  });
  return <div ref={ref} onBlur={dismiss.onBlur}>
    <div className="settings-field-title">
      {[label, account.alias, current && t('plan.current')].filter(Boolean).join(' · ')}
      {draft === undefined && <button type="button" ref={trigger} aria-label={edit} data-plan-alias
        className="ms-2 text-control font-normal text-ink-muted hover:text-accent" onClick={() => setDraft(account.alias ?? '')}>
        {t('plan.alias')}
      </button>}
    </div>
    {draft !== undefined && <div className="flex gap-2 items-center">
      <input autoFocus aria-label={edit} maxLength={40} value={draft} placeholder={t('plan.alias')}
        className="settings-field-control min-h-8 rounded-control border border-line bg-wash px-2 text-control text-ink focus-visible:outline-accent"
        onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); save(); }
        }} />
      <button type="button" className={button} onClick={save}>{t('common.save')}</button>
    </div>}
  </div>;
}

export default function PlanChatSettings({ data, actions }: { data: ModelData; actions: ReturnType<typeof usePlanActions> }) {
  const t = useT();
  const selected = useUiStore(s => s.selectedModel);
  const active = planModel(selected);
  const agent = selected ? agentTarget(selected) : null;
  const kind = agent?.runtime === 'codex' ? 'codex' : 'api';
  const rememberedModels = storedSourceModels();
  const { busy, attempt } = actions;
  const plan = data.planChat;
  if (!plan) return null;
  return <section className="settings-field-section settings-section-divider" data-plan-chat>
    <h4 className="text-title font-semibold">{t('plan.title')}</h4>
    <p className="text-control text-ink-muted">{t(data.runtimes?.codex?.localChat && !plan.accounts.length ? 'plan.localChatHint' : 'plan.hint')}</p>
    {plan.accounts.map(account => {
      const models = data.models.filter(m => m.sourceId === account.id && !m.id.startsWith('codex/'));
      const current = active?.sourceId === account.id;
      const remembered = rememberedModels[(kind === 'codex' ? 'agent/' : 'api/') + account.id];
      const target = models.find(m => m.modelId === (active?.modelId ?? agent?.id))
        ?? models.find(m => m.id === planModelId(remembered, 'api')) ?? models[0];
      const next = planModelId(target?.id, kind);
      const status = account.error ? planMessage(account.error) : !account.connected ? t('plan.signedOut')
        : models.length === 1 ? t('plan.oneModel') : fmt(t('provider.modelCount'), { n: models.length });
      return <div key={account.id} className="settings-field-row" data-plan-account={account.id}>
        <div>
          <PlanAccountName account={account} current={current} />
          <p className="settings-field-hint">{[account.email, status].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {next && next !== selected &&
            <button type="button" className={button} disabled={busy} data-plan-switch
              onClick={() => useUiStore.getState().setSelectedModel(next)}>
              {fmt(t('plan.use'), { model: (kind === 'codex' ? 'Agent · ' : '') + target.name })}
            </button>}
          {(!account.connected || account.error === 'reauthorize' || account.error === 'permission') &&
            <button type="button" className={button} disabled={busy} data-plan-reauthorize
              onClick={() => void actions.signIn(account.id)}>{t('plan.reconnect')}</button>}
          {account.connected && <button type="button" className="text-control text-ink-muted hover:text-accent min-h-8"
            disabled={busy} data-plan-sign-out onClick={() => void actions.signOut(account.id)}>{t('plan.disconnect')}</button>}
        </div>
      </div>;
    })}
    {plan.error && <p className="text-control text-ink-muted" role="alert">{planMessage(plan.error)}</p>}
    <div className="flex flex-wrap items-center gap-3">
      {attempt ? <>
        <a href={attempt.url} target="_blank" rel="noreferrer" className="text-control text-accent hover:underline">{t('plan.waiting')}</a>
        <button type="button" className={button} onClick={actions.cancel}>{t('common.cancel')}</button>
      </> : <button type="button" className={button} disabled={busy} data-plan-connect
        onClick={() => void actions.signIn()}>{t(plan.accounts.length ? 'plan.add' : 'plan.connect')}</button>}
      {(plan.error || plan.accounts.some(a => a.connected)) &&
        <button type="button" className="text-control text-ink-muted hover:text-accent min-h-8" disabled={busy}
          onClick={() => void actions.retry()}>{t('plan.refresh')}</button>}
      <a className="text-control text-accent hover:underline" href={PLAN_USAGE_URL} target="_blank" rel="noreferrer">{t('plan.usage')}</a>
    </div>
  </section>;
}
