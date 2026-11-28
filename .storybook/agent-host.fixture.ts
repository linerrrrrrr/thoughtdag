// Picker stories supply their own models. Opening a menu must not discover a host.
export const canRetryAgentHost = () => false;
export const ensureAgentHost = () => Promise.resolve(false);
