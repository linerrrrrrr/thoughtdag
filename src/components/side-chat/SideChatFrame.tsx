import type { ReactNode, RefObject } from 'react';
import { useT } from '../../i18n';
import { protect } from './side-chat-dom';
import { SideChatWidth } from './SideChatWidth';
import { useSideViewport } from './use-side-viewport';

type Panel = RefObject<HTMLElement | null>;
type FrameProps = {
  host: HTMLElement;
  panel: Panel;
  owner: string;
  saved?: number;
  branch?: string;
  nested?: boolean;
  near?: boolean;
  answered?: boolean;
  reading?: boolean;
  label?: string;
  children: ReactNode;
};

// Keep the border, port clearance and resize handle identical across rail entries.
export function SideChatFrame({ host, panel, owner, saved, branch, nested, near, answered, reading, label, children }: FrameProps) {
  const t = useT();
  useSideViewport(host, panel, owner, near ? 'passage' : 'dock');
  return <aside className="side-chat-window nodrag nopan nowheel" ref={panel} data-side-placement={near ? 'passage' : 'left'}
    data-branch={branch} data-nested={nested || undefined} data-side-owner={owner} data-selection-menu="" data-cursor="native"
    data-type-surface="canvas-geometry" data-export-omit="" data-answered={answered || undefined}
    data-reading-slot={reading ? '' : undefined} aria-label={label ?? t(reading ? 'sideChat.reading' : near ? 'sideChat.popup' : 'sideChat.title')} {...protect}>
    {!near && <SideChatWidth owner={owner} host={host} saved={saved} reading={reading} />}
    {children}
  </aside>;
}
