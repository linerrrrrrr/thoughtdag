// Picker stories supply their own models. Opening a menu must not discover a host.
export const canRetryAgentHost = () => !!window.desktopAgents;
export const ensureAgentHost = () => Promise.resolve(!!window.desktopAgents);
