import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { GitMerge, X } from 'lucide-react';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { useContextInspection } from '../lib/context-inspection';
import { inputGraph } from '../lib/node-input-sources';
import { isBranchInput } from '../lib/ruler-branches';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { copyText } from '../lib/export';
import { toast } from '../lib/ui-store';
import { useT, fmt } from '../i18n';
import ContextOrderSection from './focus-panel/ContextOrderSection';
import './NodeContextSources.css';

/** Follow the center of the gap even when a narrow header hides the divider. */
function trackHeaderDivider(label: HTMLElement) {
  const rail = label.parentElement;
  const header = rail?.parentElement?.querySelector('.node-header-main');
  const fold = header?.querySelector('[data-node-header-fold]');
  const author = header?.querySelector('.node-header-author');
  if (!rail || !fold || !author) return;
  const update = () => {
    const button = fold.getBoundingClientRect();
    const text = author.firstElementChild?.getBoundingClientRect();
    const bounds = rail.getBoundingClientRect();
    if (!button.width || !text?.width || !bounds.width) {
      label.style.removeProperty('--header-divider-center');
      return;
    }
    // The ratio cancels the canvas transform and the node's own reading scale.
    const midpoint = (button.right + text.left) / 2;
    const fraction = (midpoint - bounds.left) / bounds.width;
    label.style.setProperty('--header-divider-center', `${fraction * 100}cqi`);
  };
  const observer = new ResizeObserver(update);
  observer.observe(rail);
  observer.observe(fold, { box: 'border-box' });
  observer.observe(author, { box: 'border-box' });
  update();
  return () => {
    observer.disconnect();
    label.style.removeProperty('--header-divider-center');
  };
}

/** The two actions share a border but keep separate hit targets and focus. */
export default function NodeContextSources({ nodeId, nodeNumber }: { nodeId: string; nodeNumber?: number }) {
  const t = useT();
  const { count, references } = useStore(useShallow(state => {
    const incoming = inputGraph(state).incoming.get(nodeId);
    return { count: incoming?.length ?? 0, references: incoming?.every(isBranchInput) };
  }));
  const projectId = useProjects(state => state.activeId);
  const open = useContextInspection(state => !state.inline && state.targetId === nodeId);
  const close = useContextInspection(state => state.close);
  const reference = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = `context-sources-${nodeId}`;
  const visible = open && count > 1;

  useDismissableLayer({ open: visible, refs: [trigger, panel], onDismiss: close,
    dismissOnFocusOutside: true, restoreFocusRef: trigger });

  useEffect(() => () => {
    const inspection = useContextInspection.getState();
    if (!inspection.inline && inspection.targetId === nodeId) close();
  }, [nodeId, projectId, close]);
  useEffect(() => {
    if (count < 2 && open) close();
  }, [count, open, close]);

  useLayoutEffect(() => {
    if (!visible || !trigger.current || !panel.current) return;
    const stop = followAnchoredMenu(trigger.current, panel.current, 'start', 8);
    panel.current.focus({ preventScroll: true });
    return stop;
  }, [visible]);

  const hasNumber = !!nodeNumber;
  useLayoutEffect(() => {
    if (hasNumber && reference.current) return trackHeaderDivider(reference.current);
  }, [hasNumber, nodeId]);
  if (!hasNumber && count < 2) return null;
  const code = hasNumber ? `#${nodeNumber}` : '';
  const label = fmt(t(references ? 'contextSources.referenceCount' : 'contextSources.count'), { n: count });
  return <>
    <div ref={reference} className="node-reference-label nodrag nopan"
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
      {code && <button type="button" data-node-number={nodeId} className="node-reference-code font-mono font-medium text-ink-muted"
        aria-label={`${t('ctx.copyNodeNumber')} ${code}`} data-tooltip={`${t('ctx.copyNodeNumber')} ${code}`}
        onClick={event => {
          event.stopPropagation();
          void copyText(code).catch(() => toast('error', t('local.copyFailed')));
        }}>
        {code}
      </button>}
      {count > 1 && <button ref={trigger} type="button" className="node-context-sources-trigger"
        aria-label={label}
        data-context-sources-trigger={nodeId} aria-expanded={visible} aria-controls={panelId} aria-haspopup="dialog"
        onClick={event => { event.stopPropagation(); if (visible) close(); else useContextInspection.getState().open(nodeId); }}>
        <span className="node-context-count" aria-hidden="true"><GitMerge size={14} strokeWidth={1.75} />{count}</span>
        <span>{label}</span>
      </button>}
    </div>
    {visible && createPortal(<div ref={panel} id={panelId} tabIndex={-1} role="dialog"
      aria-label={t('contextSources.title')} data-type-surface="portal" data-context-sources-popover={nodeId}
      className="node-context-sources-popover nodrag nopan nowheel"
      onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
      <div className="node-context-sources-heading">
        <span>{t('contextSources.title')}</span>
        <button type="button" className="context-source-action" aria-label={t('common.close')} onClick={close}>
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <ContextOrderSection nodeId={nodeId} inspect />
    </div>, document.body)}
  </>;
}
