import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { ChevronRight, FilePlus2, FileSpreadsheet, Presentation } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { isRunnableKind, RUNNABLE_KINDS, type RunnableKind } from '../types';
import { createBlankOffice, spawnContentNode } from '../lib/content';
import type { CanvasInsertion } from '../lib/canvas-insertion';
import { creationIcons, nodeKindIcons } from '../lib/content-icons';
import { navigateActionMenu } from '../lib/menu-keyboard';
import type { OfficeFormat } from '../lib/office-formats';
import { SettingsIcon } from '../lib/ui-icons';
import { useUiStore } from '../lib/ui-store';
import { useCanvasToolCard } from '../lib/use-canvas-tool-card';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { isImeComposing } from '../utils';

type Point = { x: number; y: number };
type CreationKind = 'file' | OfficeFormat | RunnableKind;
interface Props {
  category: 'document' | 'code';
  paletteDrag: (event: PointerEvent, create: (screen: Point | null) => void) => (() => void) | undefined;
  insertionAt: (screen: Point | null) => CanvasInsertion;
}

const documents = [
  ['file', creationIcons.emptyDocument, 'content.emptyDocumentNode'],
  ['docx', FilePlus2, 'document.createDocx'],
  ['xlsx', FileSpreadsheet, 'document.createXlsx'],
  ['pptx', Presentation, 'document.createPptx'],
] as const;

export default function CanvasCreationMenu({ category, paletteDrag, insertionAt }: Props) {
  const t = useT();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const cancelDrag = useRef<(() => void) | undefined>(undefined);
  const [initialItem, setInitialItem] = useState<'first' | 'last' | null>(null);
  const close = () => setInitialItem(null);
  const open = useCanvasToolCard('create-' + category, initialItem !== null, close, { placement: 'left' });
  useDismissableLayer({ open, refs: [trigger, menu], restoreFocusRef: trigger, dismissOnFocusOutside: true, onDismiss: close });
  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>(initialItem === 'last' ? 'button:last-child' : 'button')?.focus();
    // Closing the menu mid-drag must also disarm its window-level pointerup.
    return () => { cancelDrag.current?.(); cancelDrag.current = undefined; };
  }, [open, initialItem]);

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
    if (kind === 'file' || isRunnableKind(kind)) spawnContentNode(kind, position);
    else void createBlankOffice(position, kind);
  };
  return <>
    <button type="button" id={id + '-trigger'} ref={trigger} className="canvas-toolbar-button" data-creation-trigger={category}
      aria-label={title} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      data-tooltip={open ? '' : title} onClick={() => setInitialItem(open ? null : 'first')}
      onKeyDown={event => {
        if (isImeComposing(event) || !['ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        setInitialItem(event.key === 'ArrowUp' ? 'last' : 'first');
      }}>
      <TriggerIcon size={17} strokeWidth={1.75} aria-hidden />
      <ChevronRight size={10} aria-hidden />
    </button>
    {open && <div id={id} ref={menu} role="menu" aria-labelledby={id + '-trigger'} data-creation-menu={category}
      aria-orientation="vertical"
      className="canvas-tool-panel canvas-tool-menu text-control"
      onKeyDown={event => {
        if (!isImeComposing(event) && event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          returnToTrigger();
        } else navigateActionMenu(event, close);
      }}>
      {options.map(({ kind, icon: Icon, label }) => (
        <button key={kind} type="button" role="menuitem" tabIndex={-1} data-cursor="draggable"
          data-create-file={kind === 'file' ? '' : undefined}
          data-create-office={kind !== 'file' && !isRunnableKind(kind) ? kind : undefined}
          data-create-runnable={isRunnableKind(kind) ? kind : undefined}
          onPointerDown={event => {
            if (event.isPrimary && event.button === 0) cancelDrag.current = paletteDrag(event, point => create(kind, point));
          }}
          onClick={event => { if (event.detail === 0) create(kind, null); }}>
          <Icon size={16} strokeWidth={1.75} aria-hidden />
          {label}
        </button>
      ))}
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
    </div>}
  </>;
}
