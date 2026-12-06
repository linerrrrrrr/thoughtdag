/** Imports can preserve both node and attachment IDs across distinct canvases. */
export function nodeDraftKey(field: string, projectId: string | null, nodeId: string, attachmentId?: string): string {
  const entity = attachmentId === undefined ? [projectId, nodeId] : [projectId, nodeId, attachmentId];
  // Existing sessions use this prefix for Markdown source, including empty drafts.
  const prefix = field === 'markdown' ? 'note' : field;
  return `${prefix}:${JSON.stringify(entity)}`;
}
