import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { bindTooltips, type Tip } from '../../lib/tooltip';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';

export default function GlobalTooltip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const tipId = useId();
  useEffect(() => bindTooltips(tipId, setTip), [tipId]);

  if (!tip) return null;
  return <TipBox tip={tip} id={tipId} />;
}

function TipBox({ tip, id }: { tip: Tip; id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // A help explanation can sit over an input. Reading it must never edit the field.
  useDismissableLayer({
    open: !!tip.help, refs: [ref, { current: tip.help?.button ?? null }],
    restoreFocus: false, onDismiss: () => tip.help?.dismiss(),
  });
  useLayoutEffect(() => {
    if (ref.current) tip.place(ref.current);
  }, [tip]);
  return createPortal(
    <div
      ref={ref}
      id={id}
      role="tooltip"
      data-type-surface="portal" className="tdag-tooltip"
      style={{
        pointerEvents: tip.help ? 'auto' : undefined,
        paddingBlock: tip.help ? 'var(--spacing-control-gap)' : undefined,
      }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
