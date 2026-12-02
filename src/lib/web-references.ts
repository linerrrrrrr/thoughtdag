import type { ThoughtData } from '../types';

/** The original canvas format stores sources for the last generated answer. */
function webReferencesForVersion(data: ThoughtData, index: number) {
  const latest = Math.max(0, (data.responses?.length ?? 0) - 1);
  return (index ?? latest) === latest ? data.references : data.priorReferences?.[index] ?? undefined;
}

export function activeWebReferences(data: ThoughtData) {
  // A refresh during an API retry can leave partial text next to the previous saved version.
  const saved = data.responses?.[data.responseIndex];
  if (data.isLoading || (saved !== undefined && saved !== data.response)) return undefined;
  return webReferencesForVersion(data, data.responseIndex);
}

export function webReferenceVersions(data: ThoughtData) {
  if (!data.references?.length && !data.priorReferences?.some(sources => sources?.length)) return undefined;
  return data.responses.map((_, index) => webReferencesForVersion(data, index));
}
