import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useUiStore } from '../lib/ui-store';
import { useT } from '../i18n';
import { handleDismissableLayerKeyDown } from '../lib/use-dismissable-layer';

/** Reading a node never changes the canvas selection or its format draft. */
export default function NodeDetailsButton({ nodeId, label = false, className = '', onToggle }: { nodeId: string; label?: boolean; className?: string; onToggle?: () => void }) {
  const t = useT();
  const active = useUiStore((state) => state.panelOpen && state.panelNodeId === nodeId);
  const text = t(active ? 'ctx.closePanel' : 'ctx.openPanel');
  const hint = t(active ? 'ctx.closePanelHint' : 'ctx.openPanelHint');
  const Icon = active ? PanelRightClose : PanelRightOpen;
  return <button type="button" data-node-details={nodeId} aria-pressed={active}
    aria-controls={active ? 'canvas-node-details' : undefined}
    aria-label={text} aria-description={hint} data-tooltip={hint}
    onPointerDown={(event) => event.stopPropagation()}
    onMouseDown={(event) => event.stopPropagation()}
    onFocus={(event) => event.stopPropagation()}
    onKeyDown={label ? undefined : (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') handleDismissableLayerKeyDown(event.nativeEvent);
    }}
    onDoubleClick={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      const ui = useUiStore.getState();
      ui.setPanelOpen(!(ui.panelOpen && ui.panelNodeId === nodeId), nodeId);
      onToggle?.();
    }}
    className={`nodrag nopan inline-flex shrink-0 items-center justify-center gap-1.5 rounded-control text-control transition-colors focus-visible:outline-2 focus-visible:outline-accent ${label ? 'min-h-8 px-2' : 'w-7 h-7'} ${active ? 'text-accent bg-accent/10' : 'text-ink-muted hover:text-accent hover:bg-wash'} ${className}`}>
    <Icon size={label ? 17 : 14} strokeWidth={1.75} aria-hidden />{label && text}
  </button>;
}
