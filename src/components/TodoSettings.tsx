import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useT } from '../i18n';
import type { ThoughtData } from '../types';
import { useProjects } from '../store/projects';
import { workingTodoGroups, type TodoDocument, type TodoTarget } from '../lib/todo';
import { todoMessages } from '../lib/todo-dialogue';
import { recentExchange, todoKey } from '../lib/todo-send';
import { TodoIcon } from './TodoParts';

interface Props {
  id: string;
  data: ThoughtData;
  doc: TodoDocument;
  instruction?: string;
  target?: TodoTarget;
  close: () => void;
}

export default function TodoSettings({ id, data, doc, instruction, target, close }: Props) {
  const t = useT();
  const project = useProjects(s => s.activeId);
  const last = recentExchange(todoKey(project, id), data.attachments);
  const [preview, setPreview] = useState(!last || !!target);
  const current = preview || !last;
  const messages = useMemo(() => current ? todoMessages(id, data, doc,
    { mode: 'list', instruction, target: target ?? { kind: 'list',
      operation: workingTodoGroups(doc, data.attachments.map(file => file.id)).length ? 'modify' : 'generate' } }).messages : last.messages,
    [current, id, data, doc, last, instruction, target]);
  const prompt = String(messages[0].content).split('\n');
  const context = JSON.parse(String(messages.at(-1)?.content));
  const files: { name: string; media: string; samples: unknown[]; contents?: unknown[]; headings?: unknown[] }[] = context.files;
  return <div className="todo-settings todo-scroll nowheel" data-todo-settings-body data-cursor="text">
    <div className="todo-row">
      <strong className="flex-1">{t('todo.settings')}</strong>
      <TodoIcon label={t('common.close')} data-close-todo-settings onClick={close}><X size={16} /></TodoIcon>
    </div>
    {last && <div className="todo-row todo-wrap">
      <button type="button" className="todo-action" aria-pressed={!current} onClick={() => setPreview(false)}>{t('todo.requestLatest')}</button>
      <button type="button" className="todo-action" aria-pressed={current} onClick={() => setPreview(true)}>{t('todo.requestPreview')}</button>
    </div>}
    {files.length > 0 && <div className="todo-setting-section">
      <strong>{t('todo.includedFiles')}</strong>
      {files.map((file, index) => <p key={index} data-todo-source>{file.name}
        <span className="text-ink-muted"> · {t(!file.samples.length ? 'todo.fileOnly' :
          file.media === 'video' ? 'todo.withVideo' : file.contents?.length || file.headings?.length ? 'todo.withOutline' : 'todo.withText')}</span>
      </p>)}
    </div>}
    <div className="todo-setting-section">
      <strong>{t('todo.prompt')}</strong>
      <div data-todo-prompt>
        <p>{prompt.slice(0, -1).join('\n')}</p>
        <details><summary>{t('todo.format')}</summary><pre>{prompt.at(-1)}</pre></details>
      </div>
    </div>
    <div className="todo-setting-section">
      <strong>{t('todo.applyRule')}</strong>
      <p>{t('todo.instructionInfo')}</p>
    </div>
    <div className="todo-setting-section">
      {context.conversationShortened && <p className="text-ink-muted">{t('todo.shortened')}</p>}
      <details data-todo-context>
        <summary>{t('todo.context')}</summary>
        <p className="text-ink-muted">{t(current ? 'todo.notSent' : 'todo.submitted')}</p>
        <strong>{t('todo.untitledChat')}</strong>
        {messages.length === 2 && <p className="text-ink-muted">{t('todo.noHistory')}</p>}
        {messages.slice(1, -1).map((msg, index) => <div key={index} className="todo-setting-turn">
          <strong>{t(msg.role === 'user' ? 'todo.userText' : 'todo.assistantText')}</strong>
          <p>{String(msg.content)}</p>
        </div>)}
        <div className="todo-setting-turn"><strong>{t('todo.requestBody')}</strong>
          <p>{context.question || t('todo.noDraft')}</p><pre>{JSON.stringify(context, null, 2)}</pre>
        </div>
      </details>
      {!current && <details data-todo-result><summary>{t('todo.result')}</summary><pre>{last.text}</pre></details>}
    </div>
  </div>;
}
