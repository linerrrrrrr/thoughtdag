import { useRef, useState, type ChangeEvent } from 'react';
import { Check, FilePlus2, FolderPlus, Paperclip, Plus, X } from 'lucide-react';
import { fmt, useT } from '../i18n';
import type { Attachment, ThoughtData } from '../types';
import { useStore } from '../store';
import { fileIconFor } from '../lib/content-icons';
import { isViewerMode } from '../lib/viewer-mode';
import { useNodeFilesPending } from '../lib/node-file-import';
import { changeTodo, includeTodoFiles, openTodoFile, importTodoFiles } from '../lib/todo-canvas';
import { todoFile, type TodoDocument } from '../lib/todo';
import { TodoBar, TodoIcon } from './TodoParts';

function ReferencePicker({ id, files }: { id: string; files: Attachment[] }) {
  const t = useT();
  const nodes = useStore(s => s.nodes);
  const [query, setQuery] = useState('');
  const [initial] = useState(files);
  const byId = new Map<string, Attachment>();
  for (const node of nodes) {
    if (node.data.stepKind === 'file') {
      for (const file of node.data.attachments) if (todoFile(file)) byId.set(file.id, file);
    }
  }
  // A just-unchecked local file remains available until the picker closes.
  for (const file of [...initial, ...files]) byId.set(file.id, file);
  const matches = [...byId.values()].filter(file => file.name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = new Set(files.map(file => file.id));
  const fileInput = useRef<HTMLInputElement>(null), folder = useRef<HTMLInputElement>(null);
  const read = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files?.length) importTodoFiles(id, event.target.files);
    event.target.value = '';
  };
  return <div className="todo-picker" data-reference-picker>
    <input type="file" hidden multiple ref={fileInput} accept=".pdf,video/*" onChange={read} />
    <input type="file" hidden multiple ref={folder} {...{ webkitdirectory: '' }} onChange={read} />
    <div className="todo-row todo-wrap">
      {byId.size > 4 && <input data-editor="field" type="search" aria-label={t('todo.finder')} value={query}
        placeholder={t('todo.finder')} onChange={event => setQuery(event.target.value)} />}
      <button type="button" className="todo-action" data-file-add onClick={() => fileInput.current?.click()}>
        <FilePlus2 size={16} />{t('todo.pick')}
      </button>
      <button type="button" className="todo-action" data-directory-add onClick={() => folder.current?.click()}>
        <FolderPlus size={16} />{t('todo.folder')}
      </button>
      {matches.length > 1 && matches.some(file => !selected.has(file.id)) &&
        <button type="button" className="todo-action" onClick={() => includeTodoFiles(id, matches)}>{t('todo.all')}</button>}
    </div>
    <div className="todo-scroll todo-options">
      {matches.map(file => {
        const Icon = fileIconFor(file.name, file.type);
        return <label key={file.id} className="todo-row" data-cursor="action" data-include={file.id}
          data-tooltip={file.name} data-tooltip-overflow>
          <input type="checkbox" checked={selected.has(file.id)} disabled={file.isExtracting}
            onChange={event => {
              if (event.target.checked) includeTodoFiles(id, [file]);
              else useStore.getState().removeAttachment(id, file.id);
            }} />
          <Icon size={16} />
          <span className="truncate">{file.name}</span>
        </label>;
      })}
    </div>
    <p className="text-meta text-ink-muted">{t('todo.sourceNote')}</p>
  </div>;
}

export function TodoFiles({ id, data, doc }: { id: string; data: ThoughtData; doc: TodoDocument }) {
  const t = useT();
  const files = data.attachments;
  const [picking, setPicking] = useState(false);
  const closed = doc.folded?.includes('files');
  const showPicker = () => {
    if (closed) changeTodo(id, d => ({ ...d, folded: d.folded?.filter(k => k !== 'files') }));
    setPicking(closed || !picking);
  };
  const pending = useNodeFilesPending(id);
  return <section className="todo-files" aria-label={t('todo.files')}>
    <TodoBar doc={doc} pane="files">
      {!isViewerMode && <TodoIcon label={picking && !closed ? t('common.done') : t(files.length ? 'todo.manage' : 'todo.add')}
        aria-expanded={picking && !closed} data-file-picker onClick={showPicker}>
        {picking && !closed ? <Check size={16} /> : <Paperclip size={16} />}
      </TodoIcon>}
    </TodoBar>
    {!closed && (picking ? <ReferencePicker id={id} files={files} /> :
      <div className="todo-selected todo-scroll todo-wrap">
        {!isViewerMode && !files.length && <button type="button" className="todo-action" data-pick-empty onClick={showPicker}>
          <Plus size={16} />{t('todo.add')}</button>}
        {files.map(file => {
          const Icon = fileIconFor(file.name, file.type);
          return <div key={file.id} className="todo-row todo-reference">
            <button type="button" className="todo-action" data-read-file={file.id} data-tooltip={file.name}
              data-tooltip-overflow onClick={() => openTodoFile(id, { fileId: file.id })}>
              <Icon size={16} /><span className="truncate">{file.name}</span>
            </button>
            {!isViewerMode && <TodoIcon label={fmt(t('todo.remove'), { label: file.name })} data-exclude={file.id}
              onClick={() => useStore.getState().removeAttachment(id, file.id)}><X size={14} /></TodoIcon>}
          </div>;
        })}
      </div>)}
    {pending && <div className="todo-note" role="status">{t('todo.reading')}</div>}
  </section>;
}
