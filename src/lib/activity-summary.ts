import type { AgentActivityEntry } from '../types';
import type { MessageKey } from '../i18n';
import { basenameOf, localPathHref } from './local-target';

type Detail = Record<string, unknown>;
const object = (value: unknown): Detail => value && typeof value === 'object' && !Array.isArray(value) ? value as Detail : {};
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const list = (value: unknown) => Array.isArray(value) ? value : [];

interface ActivityFact {
  label?: MessageKey;
  value: string;
  href?: string;
  message?: string;
}
interface ActivitySummary {
  title: MessageKey;
  subject?: string;
  facts?: ActivityFact[];
}

const commands = new Map<string, MessageKey>([
  ['read', 'activity.readFile'], ['listFiles', 'activity.listFiles'], ['search', 'activity.searchFiles'],
]);
const cooperation = new Map<string, MessageKey>([
  ['spawnAgent', 'activity.spawn'], ['started', 'activity.spawn'], ['spawn_agent', 'activity.spawn'],
  ['wait', 'activity.wait'], ['wait_agent', 'activity.wait'],
  ['sendInput', 'activity.send'], ['sendMessage', 'activity.send'], ['interacted', 'activity.send'], ['send_message', 'activity.send'], ['send_input', 'activity.send'],
  ['followupTask', 'activity.followup'], ['followup_task', 'activity.followup'], ['resumeAgent', 'activity.followup'], ['resume_agent', 'activity.followup'],
  ['closeAgent', 'activity.closeAgent'], ['interruptAgent', 'activity.stopAgent'], ['interrupted', 'activity.stopAgent'],
  ['close_agent', 'activity.closeAgent'], ['interrupt_agent', 'activity.stopAgent'], ['list_agents', 'activity.listAgents'],
  ['completed', 'activity.agentComplete'], ['listAgents', 'activity.listAgents'],
]);
const states = new Map<string, MessageKey>([
  ['running', 'activity.running'], ['pendingInit', 'activity.pending'], ['interrupted', 'activity.interrupted'],
  ['completed', 'activity.done'], ['errored', 'activity.failed'], ['shutdown', 'activity.agentClosed'], ['notFound', 'activity.agentMissing'],
]);

/** Use only recorded actions. Commands without structured actions keep their original command. */
export function activitySummary(entry: AgentActivityEntry): ActivitySummary | undefined {
  const detail = object(entry.details);
  if (entry.kind === 'command') {
    const actions = list(detail.commandActions).map(object);
    const facts: ActivityFact[] = [];
    for (const action of actions) {
      const label = commands.get(text(action.type));
      if (!label) continue;
      const path = text(action.path);
      const value = [text(action.query), path || text(action.name)].filter(Boolean).join(' · ');
      if (value) facts.push({ label, value, href: action.type === 'read' && path ? localPathHref(path) : undefined });
    }
    if (actions.length === 1 && facts[0]?.label) return {
      title: facts[0].label, facts, subject: text(actions[0].query) || basenameOf(facts[0].value),
    };
    if (facts.length) return { title: 'activity.command', facts };
    return;
  }
  if (entry.sourceType === 'webSearch') {
    const action = object(detail.action);
    const open = action.type === 'openPage' || action.type === 'open_page';
    const find = action.type === 'findInPage' || action.type === 'find_in_page';
    const queries = list(action.queries).map(text).filter(Boolean);
    const primary = text(action.query) || text(entry.text);
    const terms = find ? [text(action.pattern) || primary] : open ? [] : queries.length ? queries : [primary];
    const facts: ActivityFact[] = [...new Set(terms.filter(Boolean))].map(value => ({ value }));
    const urls = new Set<string>();
    for (const result of [action, ...list(detail.results).map(object)]) {
      const href = text(result.url);
      if (!/^https?:\/\//i.test(href) || !URL.canParse(href) || urls.has(href)) continue;
      urls.add(href);
      facts.push({ value: text(result.title) || href, href, message: text(result.snippet) });
    }
    return { title: open ? 'activity.openPage' : find ? 'activity.findInPage' : 'activity.webSearch',
      subject: terms.filter(Boolean).join(' · ') || text(action.url) || primary, facts };
  }
  if (['collabAgentToolCall', 'collabToolCall', 'subAgentActivity'].includes(entry.sourceType ?? '')) {
    const key = text(detail.kind) || text(detail.tool) || text(entry.title);
    const facts: ActivityFact[] = [];
    if (text(detail.model)) facts.push({ value: [text(detail.model), text(detail.reasoningEffort)].filter(Boolean).join(' · ') });
    const agents = object(detail.agentsStates);
    const targets = new Set([...list(detail.receiverThreadIds), detail.receiverThreadId, detail.newThreadId, ...Object.keys(agents)].map(text).filter(Boolean));
    for (const target of targets) {
      const state = object(agents[target] ?? detail.agentStatus);
      const status = text(state.status) || text(detail.agentStatus);
      facts.push({ label: states.get(status), value: target, message: text(state.message) });
    }
    return { title: cooperation.get(key) ?? 'activity.agents', facts };
  }
  // Rollout tools carry the action in the call name and the task in its arguments.
  if (entry.kind === 'tool' && entry.sourceType) {
    const action = entry.sourceType.replace(/^(?:collaboration|multi_agent)[./]/, '');
    const title = action.includes('_') && cooperation.get(action);
    if (!title) return;
    const args = object(detail.arguments);
    const target = text(args.task_name) || text(args.target) || text(args.id) || list(args.ids).map(text).filter(Boolean).join(' · ');
    const message = text(args.message);
    return { title, subject: target || message, facts: target || message ? [{ value: target || message, message: target ? message : undefined }] : [] };
  }
}
