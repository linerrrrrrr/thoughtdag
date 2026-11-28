import { useUiStore } from '../../../src/lib/ui-store';

// Simulate the host returning a newly authorized demonstration connection.
// The product still previews the models and waits for an explicit save.
export function handMintedKeyToModal(key: string) {
  useUiStore.getState().setOauthMintedKey(key);
  useUiStore.getState().setApiKeyModalOpen(true);
}
export async function startOpenRouterOAuth() {
  handMintedKeyToModal('workbench-demo-credential');
}
export async function consumeOpenRouterCallback() { return null; }
