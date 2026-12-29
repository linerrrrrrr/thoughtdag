import type { PreviewFrame } from './visual-frame';

// UI settings initialize before the graph and the viewer decoder. Keep this
// check independent of both so guest sessions cannot migrate editor secrets.
const frame = typeof window !== 'undefined' ? window.frameElement as PreviewFrame | null : null;
export const isOverviewViewer = !!frame?.overview && frame.hasAttribute('data-visual-frame');
export const isViewerMode = isOverviewViewer || (typeof window !== 'undefined' && !!window.location?.hash?.startsWith('#view='));
