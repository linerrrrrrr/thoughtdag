import type { AgentRuntime } from '../types';

export function effortName(level: string): string {
  return level.toLowerCase() === 'xhigh' ? 'XHigh' : level.charAt(0).toUpperCase() + level.slice(1);
}

/** Empty level follows the runtime. A missing source follows its runtime's selection. */
export type AgentEffortDefaults = Partial<Record<AgentRuntime, {
  level: string;
  sources: Record<string, string>;
}>>;

const runtimes: AgentRuntime[] = ['codex', 'copilot', 'pi', 'claude-code'];

export function readAgentEffortDefaults(raw: string | null, legacy: string | null): AgentEffortDefaults {
  const defaults: AgentEffortDefaults = {};
  // Only migrate the old shared choice before the first scoped write, including a reset to {}.
  if (raw === null) {
    if (legacy) for (const runtime of runtimes) {
      if (runtime !== 'copilot') defaults[runtime] = { level: legacy, sources: Object.create(null) };
    }
    return defaults;
  }
  try {
    const saved = JSON.parse(raw);
    for (const runtime of runtimes) {
      const entry = saved?.[runtime];
      if (!entry || typeof entry !== 'object') continue;
      const level = typeof entry.level === 'string' ? entry.level : '';
      const sources: Record<string, string> = Object.create(null);
      if (entry.sources && typeof entry.sources === 'object' && !Array.isArray(entry.sources)) {
        for (const [provider, value] of Object.entries(entry.sources)) {
          if (provider && typeof value === 'string' && value) sources[provider] = value;
        }
      }
      if (level || Object.keys(sources).length) defaults[runtime] = { level, sources };
    }
  } catch { /* Ignore a malformed local preference. */ }
  return defaults;
}

export function withAgentEffortDefault(
  defaults: AgentEffortDefaults, runtime: AgentRuntime, level: string, provider?: string,
): AgentEffortDefaults {
  const next = { ...defaults };
  const entry = defaults[runtime];
  const sources: Record<string, string> = Object.assign(Object.create(null), entry?.sources);
  if (provider) {
    // Choosing the current parent value explicitly must survive a later change to that parent.
    if (level) sources[provider] = level;
    else delete sources[provider];
  }
  const runtimeLevel = provider ? entry?.level ?? '' : level;
  if (runtimeLevel || Object.keys(sources).length) next[runtime] = { level: runtimeLevel, sources };
  else delete next[runtime];
  return next;
}

export function preferredAgentEffort(
  defaults: AgentEffortDefaults, target: { runtime: AgentRuntime; provider: string },
): string | undefined {
  const entry = defaults?.[target.runtime];
  return entry?.sources[target.provider] || entry?.level || undefined;
}
