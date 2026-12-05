// Shared by the live workspace and the offline viewer. All widths are in UI units.

export const READER_MIN_WIDTH = 380;
export const READER_DEFAULT_WIDTH = 560;
export const READER_STRIP_WIDTH = 44;
/** The canvas never gets narrower than this beside the dock while it is the
 *  thing being read (no node panel open). */
export const CANVAS_MIN_WIDTH = 600;
/** The compact canvas toolbar and its insets must fit between the reading columns. */
export const CANVAS_MIN_BESIDE_PANEL = 320;
/** Below this window width there is no room to dock: the overlay shows. */
export const DOCK_MIN_WINDOW = 1000;

export interface ReaderDock {
  /** the reader is open and shows as a column (or a strip) on the left */
  docked: boolean;
  /** docked but folded to a strip: not even the minimum column fits */
  collapsed: boolean;
  /** UI-layout width reserved beside the canvas: column, strip, or 0 */
  width: number;
  /** the widest the column may be right now (resize upper bound) */
  maxWidth: number;
}

export function readerDockGeometry(windowWidth: number, preferDock: boolean, readerWidth: number, panelWidth: number): ReaderDock {
  const docked = preferDock && windowWidth >= DOCK_MIN_WINDOW;
  const maxWidth = panelWidth > 0
    ? windowWidth - panelWidth - CANVAS_MIN_BESIDE_PANEL
    : windowWidth - CANVAS_MIN_WIDTH;
  const collapsed = docked && maxWidth < READER_MIN_WIDTH;
  const width = !docked ? 0 : collapsed ? READER_STRIP_WIDTH : Math.min(Math.max(readerWidth, READER_MIN_WIDTH), maxWidth);
  return { docked, collapsed, width, maxWidth };
}
