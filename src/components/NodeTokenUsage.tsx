import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Wrench } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { useUiStore } from '../lib/ui-store';
import { isToolStep, thinkingTokens, toolFingerprint } from '../lib/turn-insight';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import type { ThoughtData } from '../types';
import { countTokens } from '../utils';
import './NodeTokenUsage.css';

const numberFormat = new Intl.NumberFormat('en-US');
const percentFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function shareOf(value: number, total: number): string {
  if (total === 0) return '—';
  const percent = value / total * 100;
  return percent > 0 && percent < 0.1 ? '<0.1%' : `${percentFormat.format(percent)}%`;
}

export default memo(function NodeTokenUsage({ data }: { data: ThoughtData }) {
  const t = useT();
  const { question, response, attachments, excludedAttachmentIds, reasonings, reasoningTokens, responseIndex } = data;
  const explicitOnly = useUiStore(s => s.explicitContextOnly);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  const keyboardOpen = useRef(false);
  const panelId = useId();
  const cancelLeave = () => window.clearTimeout(leaveTimer.current);
  useDismissableLayer({
    open, refs: [trigger, panel], onDismiss: () => setOpen(false),
    restoreFocusRef: trigger, dismissOnFocusOutside: true,
  });
  useLayoutEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const anchor = trigger.current;
    const stop = followAnchoredMenu(anchor, panel.current, (rect, width) => rect.left + (rect.width - width) / 2, 0);
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || !entry.boundingClientRect.width) setOpen(false);
    });
    observer.observe(anchor);
    if (keyboardOpen.current) panel.current.focus({ preventScroll: true });
    return () => { stop(); observer.disconnect(); cancelLeave(); };
  }, [open]);
  const usage = useMemo(() => {
    const excluded = new Set(excludedAttachmentIds);
    let tool = 0;
    let toolSteps = 0;
    let forwardedSteps = 0;
    for (const attachment of attachments ?? []) {
      if (!isToolStep(attachment)) continue;
      tool += countTokens(attachment.content);
      toolSteps++;
      if (!excluded.has(attachment.id)) forwardedSteps++;
    }
    const recordedCount = reasoningTokens?.[responseIndex];
    const hasThinking = !!reasonings?.[responseIndex]
      || (typeof recordedCount === 'number' && Number.isFinite(recordedCount) && recordedCount >= 0);
    const think = hasThinking ? thinkingTokens({ reasonings, reasoningTokens, responseIndex }) : 0;
    const q = countTokens(question);
    const a = countTokens(response);
    return { q, a, tool, think, hasThinking, total: q + a + tool + think, toolSteps, forwardedSteps };
  }, [question, response, attachments, excludedAttachmentIds, reasonings, reasoningTokens, responseIndex]);

  const parts = [
    { key: 'question', label: t('insight.usageQuestion'), value: usage.q },
    { key: 'answer', label: t('insight.usageAnswer'), value: usage.a },
    { key: 'tool', label: t('insight.usageTools'), value: usage.tool },
    { key: 'think', label: t('insight.usageThinking'), value: usage.think },
  ];
  // Paint one continuous surface. Separate scaled rectangles can acquire
  // different antialiased edges even when their layout heights are equal.
  let accumulated = 0;
  const colorStops = parts.filter(part => part.value > 0).map(part => {
    const start = accumulated / usage.total * 100;
    accumulated += part.value;
    const end = accumulated / usage.total * 100;
    return `var(--node-usage-${part.key}) ${start}% ${end}%`;
  });
  const total = `≈ ${numberFormat.format(usage.total)} tokens`;
  const toolCountLabel = fmt(t('insight.toolCalls'), { n: usage.toolSteps });
  const title = t('insight.usageTitle');

  return (
    <>
      <button ref={trigger} type="button" className="node-token-usage" data-node-token-usage
        aria-label={`${title} · ${total}${usage.toolSteps > 0 ? ` · ${toolCountLabel}` : ''}`}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined}
        onClick={event => {
          event.stopPropagation();
          keyboardOpen.current = event.detail === 0;
          setOpen(value => !value);
        }}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.keyCode === 229) event.preventDefault();
        }}
        onPointerEnter={cancelLeave}
        onPointerLeave={event => {
          if (!open || event.pointerType === 'touch') return;
          // Allow a diagonal path from the narrow trigger into the wider card.
          cancelLeave();
          leaveTimer.current = window.setTimeout(() => setOpen(false), 180);
        }}>
        <span className="node-token-heading">
          <span className="node-token-total" data-node-token-total>{total}</span>
          {usage.toolSteps > 0 && <span className="node-tool-marks" data-tool-marks>
            <Wrench size={13} strokeWidth={1.75} aria-hidden="true" />
            {numberFormat.format(usage.toolSteps)}
          </span>}
        </span>
        <span className="node-token-bar" data-comp-bar aria-hidden="true"
          style={{ backgroundImage: colorStops.length ? `linear-gradient(to right, ${colorStops.join(', ')})` : undefined }} />
      </button>
      {open && createPortal(<div ref={panel} id={panelId} role="dialog" aria-label={title} tabIndex={-1}
        className="node-token-details nodrag nopan nowheel" data-node-token-details data-type-surface="portal"
        onPointerEnter={cancelLeave}
        onPointerLeave={event => { if (event.pointerType !== 'touch') setOpen(false); }}
        onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
        <div className="node-token-details-heading">
          <h2>{title}</h2>
          <span>{total}</span>
        </div>
        <table aria-label={title}><tbody>
          {parts.map(part => {
            const missing = part.key === 'think' && !usage.hasThinking;
            return <tr key={part.key} data-token-part={part.key}>
              <th scope="row">
                <span className="node-token-swatch" style={{ backgroundColor: `var(--node-usage-${part.key})` }} />
                {part.label}
              </th>
              <td>{missing ? t('insight.usageUnrecorded') : numberFormat.format(part.value)}</td>
              <td>{missing ? '—' : shareOf(part.value, usage.total)}</td>
            </tr>;
          })}
        </tbody></table>
        {usage.toolSteps > 0 && <p className="node-token-notes">
          {toolCountLabel} · {toolFingerprint({ attachments }).map(mark => `${mark.name}×${mark.count}`).join(' · ')}<br />
          {fmt(t('insight.usageForwarded'), { k: explicitOnly ? 0 : usage.forwardedSteps, n: usage.toolSteps })}
        </p>}
      </div>, document.body)}
    </>
  );
});
