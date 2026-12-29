import { useState } from 'react';
import { fmt, t } from '../i18n';
import { API_BASE } from './constants';
import { planAccountLabel } from '../../runtime/api-model-sources.mjs';
import { planUsage, planMessage } from './plan-chat';
import { storedProviders, pushProviders } from './runtime-providers';
import { confirmDialog, toast } from './ui-store';
import { setModelsCache } from './use-models';

type Attempt = { ticket: string; url: string; userCode?: string };
type Result = { status: 'waiting' | 'connected' | 'failed'; id?: string; error?: string; first?: boolean };

async function command<T>(action: string, body: object): Promise<T> {
  const response = await fetch(API_BASE + '/api/plan-chat/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(planMessage(data.error));
  return data;
}

// Keep the pending attempt in the mounted settings owner when the user
// returns to the canvas or visits another page during browser sign-in.
export function usePlanActions() {
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState<Attempt>();
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); }
    catch (error) { toast('error', error instanceof Error ? error.message : t('plan.unavailable'), 9000); }
    finally { setBusy(false); setAttempt(undefined); }
  }

  async function refresh() {
    setModelsCache(await pushProviders(storedProviders()));
  }

  async function signIn(id?: string, onConnected?: (id: string) => void, service?: 'copilot') {
    const next = await command<Attempt>('start', { id, service });
    const url = new URL(next.url);
    if (next.userCode ? url.href !== 'https://github.com/login/device'
      : url.origin !== 'http://127.0.0.1:' + url.port || url.pathname !== '/open/' + next.ticket) {
      throw new Error(t('plan.unavailable'));
    }
    setAttempt(next);
    if (!next.userCode) window.open(next.url, '_blank', 'noopener,noreferrer');
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 1200));
      const result = await command<Result>('poll', { ticket: next.ticket });
      if (result.status === 'waiting') continue;
      if (result.error === 'cancelled') return;
      if (result.status !== 'connected') throw new Error(planMessage(result.error));
      setAttempt(undefined);
      await refresh();
      if (result.id) onConnected?.(result.id);
      if (result.first) {
        const manage = await confirmDialog({
          title: t('plan.connected'), message: t('plan.welcome'), initialFocus: 'cancel',
          cancelLabel: t('tutorial.close'), confirmLabel: t('plan.usage'),
        });
        if (manage) window.open(planUsage(result.id), '_blank', 'noopener,noreferrer');
      } else toast('success', t('plan.connected'));
      return;
    }
  }

  async function signOut(id: string) {
    const confirmed = await confirmDialog({
      title: fmt(t('plan.disconnectTitle'), { account: planAccountLabel(id) ?? '' }),
      message: t('plan.disconnectHint'), confirmLabel: t('plan.disconnect'), initialFocus: 'cancel',
    });
    if (!confirmed) return;
    const { revoked } = await command<{ revoked: boolean }>('sign-out', { id });
    if (!revoked) toast('info', t('plan.revokeFailed'), 12000);
    await refresh();
  }

  return {
    busy, attempt,
    signIn: (id?: string, onConnected?: (id: string) => void, service?: 'copilot') => run(() => signIn(id, onConnected, service)),
    signOut: (id: string) => run(() => signOut(id)),
    retry: () => run(refresh),
    cancel: () => attempt && command('cancel', { ticket: attempt.ticket }).catch(() => toast('error', t('plan.unavailable'))),
  };
}
