export const LOCAL_CHAT_PREFIX: string;
export function isLocalChat(id: string | null | undefined): boolean;
export function localCodexModelId(id: string | null | undefined, kind: 'api' | 'codex'): string | undefined;
export function planAccountLabel(id: string | null | undefined): string | undefined;
export function planModel(id: string | null | undefined): { sourceId: string; modelId: string } | null;
export function planModelId(id: string | null | undefined, kind: 'api' | 'codex'): string | undefined;
export function isApiConnectionId(id: unknown): id is string;
export function apiConnectionModelId(sourceId: string, modelId: string): string;
export function parseApiConnectionModelId(id: string | null | undefined): { sourceId: string; modelId: string } | null;
