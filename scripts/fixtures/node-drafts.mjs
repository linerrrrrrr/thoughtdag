export function readNodeDraft(page, field, nodeId) {
  return page.evaluate(async ({ field, nodeId }) => {
    const { nodeDraftKey } = await import('/src/lib/node-draft-key.ts');
    const projectId = window.__projects.getState().activeId;
    return window.__ui.getState().drafts[nodeDraftKey(field, projectId, nodeId)];
  }, { field, nodeId });
}
