import { t, type MessageKey } from '../i18n';
import { toast, useUiStore } from './ui-store';
import { inVisualFrame } from './visual-frame';
import { planTool } from '../../runtime/api-model-sources.mjs';
import { reportPlanIssue } from './use-models';

const PLAN_USAGE_URL = 'https://chatgpt.com/settings/usage';
export const planUsage = (id?: string | null) => planTool(id) === 'copilot' ? 'https://github.com/settings/copilot' : PLAN_USAGE_URL;

const errors = new Map<string, MessageKey>([
  ['ineligible', 'plan.ineligible'], ['unsupported', 'plan.unsupported'],
  ['reauthorize', 'plan.signInAgain'], ['permission', 'plan.permission'], ['denied', 'plan.denied'],
  ['expired', 'plan.expired'], ['identity', 'plan.identity'], ['model', 'plan.noModel'],
  ['limit', 'plan.limit'], ['usage', 'plan.usageUnavailable'], ['busy', 'plan.busy'],
  ['incomplete', 'plan.incomplete'],
]);

export function planMessage(code?: string) {
  return t(errors.get(code ?? '') ?? 'plan.unavailable');
}

export function planFailure(code: string, model: string | undefined) {
  reportPlanIssue(model, code);
  const message = planMessage(code);
  if (code === 'limit' || code === 'usage') {
    toast('error', message, 12000, {
      label: t('plan.usage'), run: () => window.open(planUsage(model), '_blank', 'noopener,noreferrer'),
    });
  } else if (code === 'reauthorize' || code === 'permission' || code === 'model') {
    toast('error', message, 12000, inVisualFrame() ? undefined : {
      label: t('settings.accounts'), run: () => useUiStore.getState().setApiKeyModalOpen(true, 'accounts'),
    });
  }
  return new Error(message);
}
