import { useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, X } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { isImeComposing } from '../utils';
import type { TodoDocument, TodoPane } from '../lib/todo';
import { TodoPresentation } from '../lib/todo-canvas';

export function TodoIcon({ label, ...props }: ComponentProps<'button'> & { label: string }) {
  return <button type="button" className="todo-icon nodrag nopan rounded-control" aria-label={label}
    data-tooltip={label} data-tooltip-icon-only {...props} />;
}

export function TodoBar({ doc, pane, count, children }: {
  doc: TodoDocument; pane: TodoPane; count?: string; children?: ReactNode;
}) {
  const t = useT();
  const present = useContext(TodoPresentation);
  const label = t(({ files: 'todo.files', talk: 'todo.talk', list: 'todo.list' } as const)[pane]);
  const collapsed = doc.folded?.includes(pane);
  const Arrow = collapsed ? ChevronRight : ChevronDown;
  return <div className="todo-bar" data-bar={pane}>
    <button type="button" className="todo-disclose" aria-expanded={!collapsed} data-toggle={pane}
      data-tooltip={[label, count].filter(Boolean).join(' ')} data-tooltip-overflow
      aria-label={fmt(t(collapsed ? 'todo.open' : 'todo.close'), { label })}
      onClick={() => present(value => ({ ...value,
        folded: collapsed ? value.folded?.filter(k => k !== pane) : [...(value.folded ?? []), pane] }))}>
      <Arrow size={16} strokeWidth={1.75} />
      <span className="truncate font-medium">{label}</span>
      {count && <span className="text-ink-muted font-normal tabular-nums truncate">{count}</span>}
    </button>
    {children}
  </div>;
}

export function TodoShortEdit({ label, initial, onSave, onCancel, allowEmpty = false }: {
  label: string; initial: string; onSave: (value: string) => void; onCancel: () => void; allowEmpty?: boolean;
}) {
  const t = useT();
  const [value, setValue] = useState(initial);
  const host = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const finish = () => {
    const title = value.trim();
    if ((!title && !allowEmpty) || title === initial) onCancel();
    else onSave(title);
  };
  const boundary = useInlineEditDismiss({ active: true, ref: host, onOutside: finish, onCancel, restoreFocus: false });
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select(); }, []);
  return <div data-editor-frame="field" className="todo-inline nodrag nopan" ref={host} {...boundary} data-cursor="neutral" onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      if (isImeComposing(event)) { event.stopPropagation(); return; }
      if (event.key !== 'Escape') event.stopPropagation();
      if (event.key === 'Enter' && event.target === input.current) { event.preventDefault(); finish(); }
    }}>
    <input data-editor="embedded" aria-label={label} placeholder={label} ref={input} value={value} maxLength={400}
      onChange={event => setValue(event.target.value)} />
    <TodoIcon label={t('common.save')} onClick={finish} disabled={!allowEmpty && !value.trim()} data-accept>
      <Check size={16} />
    </TodoIcon>
    <TodoIcon label={t('common.cancel')} onClick={onCancel}><X size={16} /></TodoIcon>
  </div>;
}
