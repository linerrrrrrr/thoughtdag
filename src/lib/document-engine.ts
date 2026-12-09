import { officeHealth } from './office-document-client';

export type DocumentEngine = 'builtin' | 'office';

let discovered: Promise<DocumentEngine> | undefined;

/** An explicitly selected service must never silently open a second editor. */
export function configuredDocumentEngine(): DocumentEngine | undefined {
  const setting = import.meta.env.VITE_DOCX_ENGINE;
  if (setting === 'onlyoffice') return 'office';
  if (setting !== 'auto') return 'builtin';
  return undefined;
}

/** Auto discovery is opt-in. Existing static/offline installations keep their
 * built-in engine; service deployments pin their choice and fail visibly offline. */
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
