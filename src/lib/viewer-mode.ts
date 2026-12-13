// UI settings initialize before the graph and the viewer decoder. Keep this
// check independent of both so guest sessions cannot migrate editor secrets.
export const isViewerMode = typeof window !== 'undefined' && !!window.location?.hash?.startsWith('#view=');
