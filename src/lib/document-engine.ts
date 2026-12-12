import { officeHealth } from './office-document-client';

export type DocumentEngine = 'builtin' | 'office';

let discovered: Promise<DocumentEngine> | undefined;
let generation = 0;
const listeners = new Set<() => void>();
export const documentModeVersion = () => generation;
export const subscribeDocumentMode = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function documentModeChanged() {
  discovered = undefined;
  generation++;
  listeners.forEach(listener => listener());
}

/** An explicitly selected service must never silently open a second editor. */
export function configuredDocumentEngine(): DocumentEngine | undefined {
  // The installed app reads its service settings at launch. A frontend build
  // flag must not override that user's runtime configuration after packaging.
  if (typeof window !== 'undefined' && window.desktop) return undefined;
  const setting = import.meta.env.VITE_DOCX_ENGINE;
  if (setting === 'onlyoffice' || (!setting && import.meta.env.MODE === 'development')) return 'office';
  if (setting !== 'auto') return 'builtin';
  return undefined;
}

/** Desktop discovers its bundled host at runtime; static sites opt in explicitly.
 * A configured but unavailable service remains selected, so connection failures
 * never silently open a second editor with a different document model. */
export function discoverDocumentEngine(retry = false): Promise<DocumentEngine> {
  const configured = configuredDocumentEngine();
  if (configured) return Promise.resolve(configured);
  if (!discovered || retry) discovered = officeHealth(AbortSignal.timeout(4_000))
    .then(health => health.configured ? 'office' as const : 'builtin' as const)
    .catch(error => {
      discovered = undefined;
      throw error;
    });
  return discovered;
}
