import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Eraser, Highlighter, Pipette } from 'lucide-react';
import { useT, type MessageKey } from '../i18n';
import { followAnchoredMenu } from '../lib/anchored-menu';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

const swatches: ReadonlyArray<readonly [string, MessageKey]> = [
  ['#ffff00', 'nativeDocument.yellow'], ['#00ff00', 'nativeDocument.green'],
  ['#00ffff', 'nativeDocument.cyan'], ['#ff00ff', 'nativeDocument.magenta'],
  ['#0000ff', 'nativeDocument.blue'], ['#ff0000', 'nativeDocument.red'],
  ['#c0c0c0', 'nativeDocument.silver'], ['#808080', 'nativeDocument.gray'],
];

export default function DocxHighlighterButton({ active, disabled, color, onToggle, onColorChange }: {
  active: boolean; disabled: boolean; color: string | null; onToggle: () => void; onColorChange: (color: string | null) => void;
}) {
  const t = useT();
  const id = useId();
  const tools = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const palette = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const [lastInk, setLastInk] = useState(color ?? '#ffff00');
  // Erasing is a separate tool; returning to the pen keeps its previous ink.
  if (color !== null && color !== lastInk) setLastInk(color);
  if (open && disabled) setOpen(false);

  const focusColor = () => {
    const selected = palette.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    (selected ?? palette.current?.querySelector('input'))?.focus({ preventScroll: true });
  };
  const close = () => {
    if (palette.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
    setOpen(false);
  };
  const openFromKeyboard = () => {
    if (open) focusColor();
    else { focusOnOpen.current = true; setOpen(true); }
  };
  useLayoutEffect(() => {
    if (!open || !trigger.current || !palette.current) return;
    const stop = followAnchoredMenu(trigger.current, palette.current, 'end', 4);
    if (focusOnOpen.current) {
      focusColor();
      focusOnOpen.current = false;
    }
    return stop;
  }, [open]);
  useDismissableLayer({
    open, refs: [tools, palette], dismissOnFocusOutside: true, restoreFocus: false,
    onDismiss: reason => { if (reason === 'escape') close(); else setOpen(false); },
  });

  return <>
    <div ref={tools} className="native-document-annotation-tools" role="group" aria-label={t('richDocument.highlight')}>
      <div className="native-document-pen-controls">
        <button type="button" className="native-document-tool native-document-pen" data-docx-highlighter data-highlighter-toggle
          aria-label={t('highlight.pen')} aria-pressed={active && color !== null} aria-keyshortcuts="ArrowDown" disabled={disabled}
          onPointerDown={event => event.preventDefault()}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.key !== 'ArrowDown') return;
            event.preventDefault();
            openFromKeyboard();
          }}
          onClick={() => {
            close();
            if (color === null) {
              onColorChange(lastInk);
              if (!active) onToggle();
            } else onToggle();
          }}>
          <Highlighter size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="native-document-ink-line" style={{ backgroundColor: color ?? lastInk }} />
        </button>
        <button ref={trigger} type="button" className="native-document-tool native-document-pen-colors" data-docx-pen-colors
          aria-label={t('richDocument.highlightColor')} aria-expanded={open} aria-haspopup="dialog"
          aria-controls={open ? id : undefined} aria-keyshortcuts="ArrowDown" disabled={disabled}
          onPointerDown={event => event.preventDefault()}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.key !== 'ArrowDown') return;
            event.preventDefault();
            openFromKeyboard();
          }}
          onClick={event => {
            if (open) close();
            else { focusOnOpen.current = event.detail === 0; setOpen(true); }
          }}>
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <button type="button" className="native-document-tool" data-docx-erase-highlight
        aria-label={t('highlight.erase')} aria-pressed={active && color === null} disabled={disabled}
        onPointerDown={event => event.preventDefault()} onClick={() => {
          close();
          if (active && color === null) onToggle();
          else onColorChange(null);
        }}>
        <Eraser size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
    {open && createPortal(<div ref={palette} id={id} role="dialog" aria-label={t('richDocument.highlightColor')}
      data-docx-pen-palette data-export-omit="files" data-type-surface="portal" className="native-document-pen-palette nodrag nopan nowheel">
      <div className="native-document-palette-title">{t('richDocument.highlightColor')}</div>
      <div className="native-document-swatches">
        {swatches.map(([ink, label]) => <button key={ink} type="button" data-docx-ink={ink}
          aria-label={t(label)} aria-pressed={(color ?? lastInk) === ink}
          onPointerDown={event => event.preventDefault()} onClick={() => { onColorChange(ink); close(); }}>
          <span style={{ backgroundColor: ink }} />
        </button>)}
      </div>
      <label className="native-document-custom-ink">
        <Pipette size={16} strokeWidth={1.75} aria-hidden="true" />{t('nativeDocument.customColor')}
        <input type="color" data-cursor="action" data-docx-highlighter-color aria-label={t('nativeDocument.customColor')}
          value={color ?? lastInk} onChange={event => onColorChange(event.target.value)} />
      </label>
    </div>, document.body)}
  </>;
}
