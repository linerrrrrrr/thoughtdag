import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { ChevronRight, FilePlus2, FileSpreadsheet, Presentation } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { isRunnableKind, RUNNABLE_KINDS, type RunnableKind } from '../types';
import { createBlankOffice, spawnContentNode } from '../lib/content';
import type { CanvasInsertion } from '../lib/canvas-insertion';
import { creationIcons, nodeKindIcons } from '../lib/content-icons';
import { navigateActionMenu } from '../lib/menu-keyboard';
import { followCreationMenu } from '../lib/canvas-tool-layout';
import { prefersReducedMotion } from '../lib/motion';
import type { OfficeFormat } from '../lib/office-formats';
import { SettingsIcon } from '../lib/ui-icons';
import { useUiStore } from '../lib/ui-store';
import { inVisualFrame } from '../lib/visual-frame';
import { useCanvasToolCard } from '../lib/use-canvas-tool-card';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { isImeComposing } from '../utils';

type Point = { x: number; y: number };
type CreationKind = 'file' | 'markdown' | OfficeFormat | RunnableKind;
const switchDelay = 120;
const leaveDelay = 240;

interface Props {
  category: 'document' | 'code';
  paletteDrag: (event: PointerEvent, create: (screen: Point | null) => void) => (() => void) | undefined;
  insertionAt: (screen: Point | null) => CanvasInsertion;
}

const documents = [
  ['file', creationIcons.emptyDocument, 'content.emptyDocumentNode'],
  ['markdown', nodeKindIcons.markdown, 'palette.markdownTitle'],
  ['docx', FilePlus2, 'document.createDocx'],
  ['xlsx', FileSpreadsheet, 'document.createXlsx'],
  ['pptx', Presentation, 'document.createPptx'],
] as const;

function isOfficeChoice(kind: CreationKind): kind is OfficeFormat {
  return kind !== 'file' && kind !== 'markdown' && !isRunnableKind(kind);
}

export default function CanvasCreationMenu({ category, paletteDrag, insertionAt }: Props) {
  const t = useT();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const cancelDrag = useRef<(() => void) | undefined>(undefined);
  const hoverTimer = useRef<number | undefined>(undefined);
  const [mode, setMode] = useState<'hover' | 'first' | 'last' | null>(null);
  const close = () => setMode(null);
  const open = useCanvasToolCard('create-' + category, mode !== null, close, { placement: 'left' });
  const pinned = mode === 'first' || mode === 'last';
  useDismissableLayer({ open, refs: [trigger, menu], restoreFocus: pinned, restoreFocusRef: trigger,
    dismissOnFocusOutside: true, onDismiss: close });
  const toggle = () => {
    if (pinned) return close();
    if (mode === 'hover' && !prefersReducedMotion()) {
      menu.current?.animate([
        { backgroundColor: 'var(--panel-selection)', borderColor: 'var(--color-accent)' },
        { backgroundColor: 'var(--color-card)', borderColor: 'var(--color-line)' },
      ], { duration: 420, easing: 'ease-out' });
    }
    setMode('first');
  };
  const cancelHoverTimer = () => window.clearTimeout(hoverTimer.current);
  const enter = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || event.buttons) return;
    cancelHoverTimer();
    if (open) return;
    // Open immediately, but allow travel across a sibling trigger to the current menu.
    const sibling = event.currentTarget.parentElement?.querySelector('[data-creation-menu]');
    if (!sibling) setMode('hover');
    else hoverTimer.current = window.setTimeout(() => {
      if (sibling.isConnected && !sibling.hasAttribute('data-creation-pinned')) setMode('hover');
    }, switchDelay);
  };
  const leave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    cancelHoverTimer();
    if (mode !== 'hover' || event.buttons) return;
    hoverTimer.current = window.setTimeout(() => {
      // A slow trip across the gap can leave a switch pending when this timer fires.
      if (trigger.current?.parentElement?.querySelector('[data-creation-trigger]:hover')) {
        hoverTimer.current = window.setTimeout(close, switchDelay);
      } else close();
    }, leaveDelay);
  };
  useLayoutEffect(() => {
    if (open && menu.current) return followCreationMenu(menu.current);
  }, [open]);
  useLayoutEffect(() => {
    if (open && pinned) menu.current?.querySelector<HTMLButtonElement>(mode === 'last' ? 'button:last-child' : 'button')?.focus();
    // Closing the menu mid-drag must also disarm its window-level pointerup.
    return () => { cancelHoverTimer(); cancelDrag.current?.(); cancelDrag.current = undefined; };
  }, [open, mode, pinned]);

  const isDocument = category === 'document';
  const TriggerIcon = creationIcons[category];
  const title = t(`palette.${category}`);
  const settings = t(`palette.${category}Settings`);
  const options = isDocument
    ? documents.map(([kind, icon, key]) => ({ kind, icon, label: t(key) }))
    : RUNNABLE_KINDS.map(kind => ({ kind, icon: nodeKindIcons[kind],
        label: fmt(t('palette.createRunnable'), { name: t(`palette.${kind}`) }) }));
  const returnToTrigger = () => {
    trigger.current?.focus({ preventScroll: true });
    close();
  };
  const create = (kind: CreationKind, point: Point | null) => {
    returnToTrigger();
    const position = insertionAt(point);
    if (isOfficeChoice(kind)) void createBlankOffice(position, kind);
    else spawnContentNode(kind, position);
  };
  return <>
    <button type="button" id={id + '-trigger'} ref={trigger} className="canvas-toolbar-button" data-creation-trigger={category}
      aria-label={title} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      data-tooltip={open ? '' : title}
      onPointerEnter={enter} onPointerLeave={leave}
      onClick={toggle}
      onKeyDown={event => {
        if (isImeComposing(event) || !['ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        setMode(event.key === 'ArrowUp' ? 'last' : 'first');
      }}>
      <TriggerIcon size={17} strokeWidth={1.75} aria-hidden />
      <ChevronRight size={10} aria-hidden />
    </button>
    {open && <div id={id} ref={menu} role="menu" aria-labelledby={id + '-trigger'} data-creation-menu={category}
      aria-orientation="vertical" data-creation-pinned={pinned || undefined}
      className="canvas-tool-panel canvas-tool-menu text-control"
      onPointerEnter={cancelHoverTimer} onPointerLeave={leave}
      onKeyDown={event => {
        if (!isImeComposing(event) && event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          returnToTrigger();
        } else navigateActionMenu(event, returnToTrigger);
      }}>
      {options.map(({ kind, icon: Icon, label }) => (
        <button key={kind} type="button" role="menuitem" tabIndex={-1} data-cursor="draggable"
          data-create-file={kind === 'file' ? '' : undefined}
          data-create-markdown={kind === 'markdown' ? '' : undefined}
          data-create-office={isOfficeChoice(kind) ? kind : undefined}
          data-create-runnable={isRunnableKind(kind) ? kind : undefined}
          onPointerDown={event => {
            if (event.isPrimary && event.button === 0) cancelDrag.current = paletteDrag(event, point => create(kind, point));
          }}
          onClick={event => { if (event.detail === 0) create(kind, null); }}>
          <Icon size={16} strokeWidth={1.75} aria-hidden />
          {label}
        </button>
      ))}
      {!inVisualFrame() && <>
        <div role="separator" />
        <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
          data-creation-settings={category}
          onClick={() => {
            returnToTrigger();
            useUiStore.getState().setApiKeyModalOpen(true, isDocument ? 'office' : 'code');
          }}>
          <SettingsIcon size={16} strokeWidth={1.75} aria-hidden />
          {settings}
        </button>
      </>}
    </div>}
  </>;
}
