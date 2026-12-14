import { canRetryAgentHost, ensureAgentHost } from './host';

export interface CodexUsage {
  planType: string | null;
  windows: {
    remainingPercent: number;
    windowMinutes: number | null;
    /** Unix seconds, as reported by the connected runtime. */
    resetsAt: number | null;
  }[];
  credits: { balance: string | null; unlimited: boolean } | null;
}

/** Older hosts, API-key logins and offline connections may have no subscription data. */
export async function readCodexUsage(retry = false): Promise<CodexUsage | null> {
  try {
    // Join the startup probe. Reconnect a missing host only on manual refresh.
    if (!await ensureAgentHost(retry && canRetryAgentHost())) return null;
    const usage = await window.desktopAgents?.codexUsage?.();
    if (!usage || !Array.isArray(usage.windows) || !usage.windows.every(w => Number.isFinite(w?.remainingPercent))) return null;
    return usage;
  } catch {
    return null;
  }
}
