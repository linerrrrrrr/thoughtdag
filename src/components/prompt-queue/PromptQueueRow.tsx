import { useCallback, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent } from 'react';
import { FileText, GripVertical, Image, Loader2, Paperclip, Trash2, X } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { useInlineEditDismiss } from '../../lib/use-inline-edit-dismiss';
import { focusComposerBackground } from '../../lib/editor-focus';
import { handleDismissableLayerKeyDown } from '../../lib/use-dismissable-layer';
import type { AttachmentRef, PromptItem, PromptMode } from '../../lib/prompt-queue/types';
import type { Attachment } from '../../types';
import { AttachmentButton } from '../AttachmentMenu';
import { isImeComposing } from '../../utils';
import './PromptQueue.css';

export type PromptRowDragProps = ButtonHTMLAttributes<HTMLButtonElement> & { 'data-cursor'?: string };
export interface PromptQueueRowProps<A extends AttachmentRef = AttachmentRef> {
  item: PromptItem<A>;
  readOnly?: boolean;
  placementLocked?: boolean;
  presentation?: 'row' | 'ghost';
  modeSurface?: boolean;
  dragHandleProps?: PromptRowDragProps;
  registerRow?: (id: string, element: HTMLDivElement | null) => void;
  fileAccept?: string;
  onEditStart?: (id: string) => void;
  onTextChange?: (id: string, text: string) => void;
  onModeChange?: (id: string, mode: PromptMode) => void;
  onImportFiles?: (id: string, files: readonly File[]) => void;
  onPreviewAttachment?: (id: string, attachmentId: string) => void;
  resolveAttachment?: (ref: A) => Attachment;
  onRemoveAttachment?: (id: string, attachmentId: string) => void;
  onDelete?: (id: string) => void;
}

/** Both the canvas editor and compact queues display the current mode. */
export function PromptQueueMode({ mode, disabled, unavailable, onChange }: {
  mode: PromptMode; disabled?: boolean; unavailable?: string; onChange: (mode: PromptMode) => void;
}) {
  const t = useT();
  const next = mode === 'queue' ? 'guide' : 'queue';
  const label = t(`promptQueue.${mode}`);
  const hint = unavailable || t(next === 'queue' ? 'promptQueue.switchToQueue' : 'promptQueue.switchToGuide');
  return <button type="button" className="prompt-queue-mode" disabled={disabled} aria-disabled={!!unavailable || undefined}
    aria-label={`${label} · ${hint}`} data-tooltip={hint} data-alternate-label={t(`promptQueue.${next}`)}
    onClick={() => { if (!unavailable) onChange(next); }}><span>{label}</span></button>;
}

/** A controlled editor. Callbacks update the cached draft; no blur/Enter submission. */
export function PromptQueueRow<A extends AttachmentRef = AttachmentRef>({
  item, readOnly = false, placementLocked = false, presentation = 'row', modeSurface = false, dragHandleProps, registerRow, fileAccept,
  onEditStart, onTextChange, onModeChange, onImportFiles, onPreviewAttachment, resolveAttachment, onRemoveAttachment, onDelete,
}: PromptQueueRowProps<A>) {
  const t = useT();
  const row = useRef<HTMLDivElement>(null), textarea = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLDivElement>(null), actions = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLButtonElement>(null), picker = useRef<HTMLInputElement>(null), attach = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const ghost = presentation === 'ghost', locked = readOnly || ghost;
  const canEditText = !locked && !!onTextChange;
  const isEditing = editing && canEditText;
  const canChangePlacement = !locked && !placementLocked;
  const canDelete = canChangePlacement && !!onDelete;
  const dragLocked = !canChangePlacement || !dragHandleProps || !!dragHandleProps.disabled;
  const remove = () => { if (canDelete) onDelete(item.id); };
  const { onBlur } = useInlineEditDismiss({
    active: isEditing, ref: row, restoreFocusRef: grip, independentOutside: true,
    onOutside: () => setEditing(false), onCancel: () => setEditing(false),
  });
  const register = useCallback((element: HTMLDivElement | null) => {
    row.current = element;
    if (!ghost) registerRow?.(item.id, element);
  }, [ghost, item.id, registerRow]);

  const resize = useCallback(() => {
    const element = row.current, field = textarea.current;
    if (!element || !field || !element.clientWidth) return;
    const line = Number.parseFloat(getComputedStyle(field).lineHeight) || 28;
    delete element.dataset.multiline;
    field.style.height = `${line}px`;
    const multiline = field.clientWidth < line * 2 || field.scrollHeight > line + 1
      || (files.current?.offsetHeight ?? 0) > Math.max(line, actions.current?.offsetHeight ?? 0);
    if (multiline) element.dataset.multiline = 'true';
    field.style.height = '0px';
    field.style.height = `${Math.max(line, field.scrollHeight)}px`;
  }, []);
  useLayoutEffect(resize, [resize, item.text, item.attachments, item.mode]);
  useLayoutEffect(() => {
    const element = row.current, field = textarea.current;
    if (!element || !field) return;
    let width = element.clientWidth, textWidth = field.clientWidth, line = getComputedStyle(field).lineHeight;
    let active = true;
    const observer = new ResizeObserver(() => {
      const nextLine = getComputedStyle(field).lineHeight;
      if (width !== element.clientWidth || textWidth !== field.clientWidth || line !== nextLine) {
        resize(); width = element.clientWidth; textWidth = field.clientWidth; line = nextLine;
      }
    });
    observer.observe(element); observer.observe(field);
    void document.fonts?.ready.then(() => { if (active) resize(); });
    return () => { active = false; observer.disconnect(); };
  }, [resize]);

  const addFiles = (incoming: readonly File[]) => {
    if (locked || !incoming.length || !onImportFiles) return;
    onEditStart?.(item.id); onImportFiles(item.id, incoming);
  };
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Native editing (including Enter and IME) remains local to this row.
    if (!isImeComposing(event) && event.key === 'Escape') handleDismissableLayerKeyDown(event.nativeEvent);
    const editingText = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
    if (editingText || isImeComposing(event) || ['Delete', 'Backspace', 'Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) event.stopPropagation();
  };

  return <div ref={register} className="prompt-queue-row nodrag nopan nowheel"
    data-prompt-row={item.id} data-type-surface="conversation" data-editor-frame="composer"
    data-mode-surface={modeSurface || undefined}
    data-has-files={item.attachments.length > 0 || undefined} data-ghost={ghost || undefined}
    data-editing={isEditing || undefined} aria-hidden={ghost || undefined} inert={ghost || undefined}
    data-cursor={canEditText ? 'text' : 'neutral'}
    onBlur={onBlur} onKeyDown={keyDown}
    onMouseDown={event => { event.stopPropagation(); if (canEditText) focusComposerBackground(event); }}
    onClick={event => event.stopPropagation()}
    onPaste={event => {
      const incoming = Array.from(event.clipboardData.files);
      if (!incoming.length) return;
      event.preventDefault(); event.stopPropagation();
      if (locked) return;
      const plain = event.clipboardData.getData('text/plain');
      if (plain) {
        const field = textarea.current;
        if (event.target === field && field) {
          field.setRangeText(plain, field.selectionStart, field.selectionEnd, 'end');
          onTextChange?.(item.id, field.value);
        } else onTextChange?.(item.id, item.text ? `${item.text}\n${plain}` : plain);
      }
      addFiles(incoming);
    }}
    onDragOver={event => {
      if (!Array.from(event.dataTransfer.types).includes('Files')) return;
      event.preventDefault(); event.stopPropagation();
      event.dataTransfer.dropEffect = locked || !onImportFiles ? 'none' : 'copy';
    }}
    onDrop={event => {
      const incoming = Array.from(event.dataTransfer.files);
      if (!incoming.length) return;
      event.preventDefault(); event.stopPropagation(); addFiles(incoming);
    }}>
    <button {...dragHandleProps} ref={grip} type="button" className="prompt-queue-grip"
      data-cursor={dragLocked ? 'neutral' : dragHandleProps?.['data-cursor'] === 'dragging' ? 'dragging' : 'draggable'}
      disabled={dragLocked}
      aria-label={t('promptQueue.drag')} data-tooltip={t('promptQueue.dragHint')}
      onKeyDown={event => {
        if (!dragLocked && canDelete && !isImeComposing(event) && event.key === 'Delete') {
          event.preventDefault();
          if (!event.repeat) remove();
        } else dragHandleProps?.onKeyDown?.(event);
      }}
      onPointerDown={event => { if (dragLocked) return; setEditing(false); dragHandleProps?.onPointerDown?.(event); }}>
      <GripVertical size={16} strokeWidth={1.75} aria-hidden />
    </button>
    <textarea ref={textarea} className="prompt-queue-text" data-editor="embedded" data-cursor="text"
      value={item.text} rows={1} wrap="soft" readOnly={!canEditText}
      aria-label={t('promptQueue.body')} placeholder={isEditing ? undefined : t('promptQueue.placeholder')}
      onFocus={() => { if (canEditText) { setEditing(true); onEditStart?.(item.id); } }}
      onChange={event => { if (canEditText) onTextChange(item.id, event.target.value); }} />
    <div className="prompt-queue-footer" data-cursor="native">
      <div ref={files} className="prompt-queue-files" role="group" aria-label={t('promptQueue.attachments')}>
        {item.attachments.map(file => {
          const dot = file.name.lastIndexOf('.'), extension = dot > 0 ? file.name.slice(dot) : '';
          const basename = extension ? file.name.slice(0, dot) : file.name;
          const contents = <>
            {file.isExtracting ? <Loader2 className="animate-spin" size={12} aria-hidden />
              : file.type.startsWith('image/') ? <Image size={12} strokeWidth={1.75} aria-hidden /> : <FileText size={12} strokeWidth={1.75} aria-hidden />}
            <span className="prompt-queue-file-name"><span>{basename}</span>{extension && <span className="prompt-queue-file-extension">{extension}</span>}</span>
          </>;
          return <span className="prompt-queue-file" key={file.id} data-prompt-attachment={file.id} aria-busy={file.isExtracting || undefined}>
            {onPreviewAttachment && !ghost
              ? <AttachmentButton file={resolveAttachment && (() => resolveAttachment(file))} type="button"
                className="prompt-queue-file-open" aria-label={fmt(t('promptQueue.openAttachment'), { name: file.name })}
                data-tooltip={file.name} data-tooltip-overflow onClick={() => onPreviewAttachment(item.id, file.id)}>{contents}</AttachmentButton>
              : <span className="prompt-queue-file-label" data-tooltip={file.name} data-tooltip-overflow>{contents}</span>}
            {onRemoveAttachment && <button type="button" className="prompt-queue-file-remove" disabled={locked}
              aria-label={fmt(t('promptQueue.removeAttachment'), { name: file.name })} data-tooltip-icon-only
              onClick={() => { onRemoveAttachment(item.id, file.id); attach.current?.focus({ preventScroll: true }); }}><X size={12} aria-hidden /></button>}
          </span>;
        })}
      </div>
      <div ref={actions} className="prompt-queue-row-actions" data-cursor="native">
        <button ref={attach} type="button" className="prompt-queue-attach" disabled={locked || !onImportFiles}
          aria-label={t('promptQueue.attach')} data-tooltip-icon-only onClick={() => { onEditStart?.(item.id); picker.current?.click(); }}><Paperclip size={16} strokeWidth={1.75} aria-hidden /></button>
        <input ref={picker} type="file" hidden multiple accept={fileAccept} aria-label={t('promptQueue.attach')}
          onChange={event => { addFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }} />
        <PromptQueueMode mode={item.mode} disabled={locked || !onModeChange} onChange={mode => onModeChange?.(item.id, mode)} />
        <button type="button" className="prompt-queue-delete object-action-danger" disabled={!canDelete}
          aria-label={t('promptQueue.delete')} data-tooltip-icon-only data-icon-only onClick={remove}>
          <Trash2 size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  </div>;
}
