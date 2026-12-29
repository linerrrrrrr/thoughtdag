import { useRef, useState } from 'react';
import { fmt, useT } from '../../i18n';
import { isImeComposing } from '../../utils';
import { useInlineEditDismiss } from '../../lib/use-inline-edit-dismiss';
import { Check, Pencil, X, ExternalLink, RefreshCw } from 'lucide-react';
import type { AgentRuntime } from '../../types';
import ConnectionMenu from './ConnectionMenu';
import ConnectionLogo from './ConnectionLogo';
import { planAccountLabel, planTool } from '../../../runtime/api-model-sources.mjs';
import { planUsage } from '../../lib/plan-chat';
import { toast } from '../../lib/ui-store';
import { setPlanAlias, type PlanChat } from '../../lib/use-models';
import type { usePlanActions } from '../../lib/use-plan-actions';

export type PlanActions = ReturnType<typeof usePlanActions>;

export function PlanAccountName({ account, name }: { account: PlanChat['accounts'][number]; name: string }) {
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
  return <div className="connection-actions" ref={ref} onBlur={dismiss.onBlur}>
    {draft === undefined ? <>
      <span>{name}</span>
      <button type="button" ref={trigger} aria-label={edit} data-plan-alias className="connection-icon"
        onClick={() => setDraft(account.alias ?? '')}><Pencil size={14} aria-hidden /></button>
    </> : <>
      <input data-editor="field" autoFocus aria-label={edit} maxLength={40} value={draft} placeholder={label}
        onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); save(); }
        }} />
      <button type="button" className="connection-icon" aria-label={t('common.save')} onClick={save}><Check size={16} aria-hidden /></button>
      <button type="button" className="connection-icon" aria-label={t('common.cancel')} onClick={() => setDraft(undefined)}><X size={15} aria-hidden /></button>
    </>}
  </div>;
}

export function PlanLogin({ actions, accountId, onConnected, allowCopilot, runtime }: {
  actions: PlanActions; accountId?: string; onConnected?: (id: string) => void;
  allowCopilot?: boolean; runtime?: AgentRuntime;
}) {
  const t = useT();
  const { attempt, busy } = actions;
  if (attempt) return <div className="connection-actions">
    {attempt.userCode && <code className="select-text font-semibold" data-device-code>{attempt.userCode}</code>}
    <a href={attempt.url} target="_blank" rel="noreferrer" className="connection-link">
      {t(attempt.userCode ? 'connections.device' : 'plan.waiting')}</a>
    <button type="button" className="connection-link" onClick={actions.cancel}>{t('common.cancel')}</button>
  </div>;
  const tool = planTool(accountId) ?? runtime;
  if (!tool && allowCopilot) return <ConnectionMenu compact label={t('connections.signIn')}
    field="subscription" value={t('connections.signIn')} disabled={busy}>
    <button className="connection-option" type="button" data-plan-connect onClick={() => void actions.signIn(undefined, onConnected)}>
      <ConnectionLogo source="openai" size={17} />ChatGPT</button>
    <button className="connection-option" type="button" data-copilot-connect
      onClick={() => void actions.signIn(undefined, onConnected, 'copilot')}>
      <ConnectionLogo source="copilot" size={17} />GitHub Copilot</button>
  </ConnectionMenu>;
  const github = tool === 'copilot';
  return <button type="button" className="connection-link" disabled={busy}
    data-plan-reauthorize={accountId} data-plan-connect={!accountId && !github || undefined}
    data-copilot-connect={!accountId && github || undefined}
    onClick={() => void actions.signIn(accountId, onConnected, github ? 'copilot' : undefined)}>
    {accountId ? t('plan.reconnect') : fmt(t('connections.loginTo'), { name: github ? 'GitHub Copilot' : 'ChatGPT' })}
  </button>;
}

export default function PlanChatSettings({ account, actions }: {
  account: PlanChat['accounts'][number]; actions: PlanActions;
}) {
  const t = useT();
  return <div className="connection-actions connection-sensitive">
    <button type="button" className="connection-link" disabled={actions.busy} onClick={() => void actions.retry()}>
      <RefreshCw size={14} aria-hidden />{t('plan.refresh')}</button>
    <a className="connection-link" target="_blank" rel="noreferrer" href={planUsage(account.id)}>
      <ExternalLink size={14} aria-hidden />{t('plan.usage')}</a>
    {account.connected && <button type="button" className="connection-link text-danger" disabled={actions.busy}
      data-plan-sign-out onClick={() => void actions.signOut(account.id)}>{t('plan.disconnect')}</button>}
  </div>;
}
