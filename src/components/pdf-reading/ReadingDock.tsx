import { useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../../store';
import { SideChatFrame } from '../side-chat/SideChatFrame';
import { useRevealSide } from '../side-chat/use-side-viewport';
import { useSideView } from '../side-chat/side-chat-view';

type Props = { owner: string; host: HTMLElement | null; children: ReactNode };

export function ReadingDock({ owner, host, children }: Props) {
  const panel = useRef<HTMLElement>(null);
  const saved = useStore((s) => s.nodes.find((n) => n.id === owner)?.data.sideChatWidth);
  const view = useSideView((s) => s.view?.owner === owner && s.view.reading && s.view.mode === 'dock' ? s.view : null);
  useRevealSide(panel, host, view);
  if (!host || !view) return null;
  return createPortal(
    <SideChatFrame data-type-surface="canvas-geometry" host={host} panel={panel} owner={owner} saved={saved} reading>
      {children}
    </SideChatFrame>,
    host,
  );
}
