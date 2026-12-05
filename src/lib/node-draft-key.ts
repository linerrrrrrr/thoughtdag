/** Imports can preserve both node and attachment IDs across distinct canvases. */
export function nodeDraftKey(field: string, projectId: string | null, nodeId: string, attachmentId?: string): string {
  const entity = attachmentId === undefined ? [projectId, nodeId] : [projectId, nodeId, attachmentId];
  return `${field}:${JSON.stringify(entity)}`;
}
