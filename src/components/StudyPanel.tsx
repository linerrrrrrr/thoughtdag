import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, Check, ChevronRight, GraduationCap, Layers, Lightbulb, Loader2, Send, X } from 'lucide-react';
import type { Attachment } from '../types';
import { useI18n } from '../i18n';
import { isImeComposing } from '../utils';
import { localCodexModelId, planModelId } from '../../runtime/api-model-sources.mjs';
import { useUiStore } from '../lib/ui-store';
import { availableExecutionModels, useModels } from '../lib/use-models';
import { isApiModel } from '../lib/background-model';
import { useSessionDraft } from '../lib/use-session-draft';
import { buildStudySource, studyAttachmentText, type StudySection, type StudySource } from '../lib/study-source';
import { lessonAt, newCourse, nextLesson, recordTurn, resumeCourse, selectLesson, tutorContext, type Course } from '../lib/study-course';
import { loadStudy, saveStudy, StudyConflict } from '../lib/study-storage';
import { runStudyTutor, type TutorInput } from '../lib/study-tutor';
import { Markdown } from './Markdown';
import StudyCards from './StudyCards';
import './StudyPanel.css';

interface Props {
  storageKey: string;
  title: string;
  attachment?: Attachment;
  text: string;
  onClose: () => void;
  onLocate: (section: StudySection) => void;
  onPin: (section: StudySection, text: string) => void;
}

type Tab = 'lesson' | 'progress' | 'cards';

export default function StudyPanel(props: Props) {
  const { attachment, text, storageKey } = props;
  const zh = useI18n(s => s.lang === 'zh');
  const source = useMemo(() => buildStudySource(attachment ? studyAttachmentText(attachment) : text, attachment), [attachment, text]);
  const key = storageKey + ":" + source.revision;
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data?: Course; failed?: boolean }>();
  useEffect(() => {
    let stopped = false;
    void loadStudy(storageKey).then(data => {
      if (!stopped) setLoaded({ key, data });
    }, () => { if (!stopped) setLoaded({ key, failed: true }); });
    return () => { stopped = true; };
  }, [storageKey, retry, key]);
  const reload = () => { setLoaded(undefined); setRetry(value => value + 1); };
  return (
    <aside data-study-panel className="reader-discussion study-panel text-control text-ink" aria-label={zh ? '教材学习' : 'Study textbook'}>
      {!source.sections.length || !loaded || loaded.key !== key || loaded.failed ? (
        <div className="study-empty">
          <button type="button" className="study-action self-end" onClick={props.onClose} aria-label={zh ? '关闭学习' : 'Close study'}><X size={16} /></button>
          {!source.sections.length ? <p>{attachment?.isExtracting
            ? (zh ? '正在提取教材正文…' : 'Extracting textbook text…')
            : (zh ? '暂时没有可用正文。请先识别扫描页，或导入含文字的教材。' : 'No readable text. Recognize scanned pages or import a text-based book.')}</p>
            : loaded?.failed ? <button type="button" className="study-action" onClick={reload}>{zh ? '进度读取失败，重新读取' : 'Unable to load progress. Retry'}</button>
            : <Loader2 className="animate-spin" size={18} />}
        </div>
      ) : <StudyDesk key={key} {...props} source={source} saved={loaded.data} reload={reload} />}
    </aside>
  );
}

function StudyDesk({ source, saved, storageKey, title, onClose, onLocate, onPin, reload }: Props & {
  source: StudySource; saved?: Course; reload: () => void;
}) {
  const { sections, revision, missingPages } = source;
  const lang = useI18n(s => s.lang);
  const zh = lang === 'zh';
  const [book, setBook] = useState(() => saved ? resumeCourse(saved, sections) : newCourse(revision, sections[0].id));
  const [tab, setTab] = useState<Tab>('lesson');
  const [mode, setMode] = useState<'ask' | 'answer'>('answer');
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [previous, setPrevious] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const inFlight = useRef<AbortController | null>(null);
  const saving = useRef(false);
  const [selection, setSelection] = useState(book.model);
  const selected = useUiStore(s => s.selectedModel);
  const models = useModels();
  const options = availableExecutionModels(models, 'api').filter(m => isApiModel(m.id));
  const preferred = selection || localCodexModelId(selected, 'api') || planModelId(selected, 'api') || selected || models?.default;
  const model = options.find(m => m.id === preferred);
  const [goal, setGoal] = useSessionDraft(storageKey + ':goal', book.goal);
  const index = sections.findIndex(s => s.id === book.current);
  const section = sections[index];
  const lesson = lessonAt(book, section.id);
  const [draft, setDraft] = useSessionDraft(storageKey + ':' + book.current + ':' + mode);
  const [auto, setAuto] = useState(book.autoAdvance ?? true);
  const due = book.cards.filter(c => c.due <= now).length;
  const passed = sections.filter(s => book.lessons[s.id]?.passed).length;
  const done = passed === sections.length;
  const locked = busy || writing || blocked;
  const currentLabel = (index + 1) + ' / ' + sections.length;
  const lastTurn = lesson.turns.at(-1);
  const latest = lastTurn?.reply;
  const next = nextLesson(book, sections);
  const pageLabel = (s: StudySection) => s.page ? (zh ? '第 ' + s.page + ' 页' : 'p. ' + s.page) : '';
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => { window.clearInterval(timer); inFlight.current?.abort(); };
  }, []);
  // Restore the teacher's place on opening or changing lessons, not when
  // the learner is simply looking up a passage for a flashcard.
  const locate = useRef(onLocate);
  useEffect(() => { locate.current = onLocate; });
  useEffect(() => { if (book.version || index > 0) locate.current(section); }, [section.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (tab === 'lesson' && root.current) {
      const recent = root.current.querySelector<HTMLElement>('[data-study-latest]');
      root.current.scrollTop = previous ? 0 : recent?.offsetTop ?? 0;
    }
  }, [lesson.turns.length, section.id, tab, previous]);

  async function commit(value: Course) {
    if (saving.current) return;
    saving.current = true;
    setWriting(true);
    try {
      const stored = await saveStudy(storageKey, value, revision);
      setBook(stored);
      setNow(Date.now());
      return stored;
    } catch (failure) {
      const conflict = failure instanceof StudyConflict;
      setBlocked(true);
      setError(conflict
        ? (zh ? '另一窗口已更新进度。重新读取后再继续。' : 'Progress changed in another window. Reload to continue.')
        : (zh ? '未能保存本次更改。请检查本地存储后重新读取。' : 'Changes were not saved. Check local storage and reload.'));
    } finally {
      saving.current = false;
      setWriting(false);
    }
  }

  async function changeAuto(checked: boolean) {
    setAuto(checked);
    if (!await commit({ ...book, autoAdvance: checked })) setAuto(book.autoAdvance ?? true);
  }

  async function discuss(intent: TutorInput['intent'], target = section) {
    if (!model || locked || inFlight.current || saving.current) return;
    const answer = intent === 'answer' || intent === 'ask' ? draft.trim() : '';
    if ((intent === 'answer' || intent === 'ask') && !answer) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setError('');
    setPrevious('');
    try {
      const start = { ...book, model: model.id, goal: goal.trim() };
      const step = async (base: Course, part: StudySection, kind: TutorInput['intent'], text: string) => {
        const active = selectLesson(base, part.id);
        const input = tutorContext(active, part, title, lang, kind, text, sections);
        const reply = await runStudyTutor(input, model.id, controller.signal);
        controller.signal.throwIfAborted();
        return commit(recordTurn(active, input, reply, Date.now()));
      };
      const result = await step(start, target, intent, answer);
      if (!result) return;
      if (answer) setDraft('');
      setMode('answer');
      const finished = result.lessons[target.id];
      const following = finished.passed && auto && nextLesson(result, sections);
      if (following && !controller.signal.aborted) {
        // At most one new lesson per submitted answer. Save the assessment
        // first, so a failed second request cannot replay the student's work.
        const changed = result.lessons[following.id]?.question
          ? await commit(selectLesson(result, following.id))
          : await step(result, following, 'teach', '');
        if (changed) setPrevious(finished.turns.at(-1)!.reply.message);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : (zh ? '请求失败，请重试。' : 'Request failed. Please retry.'));
    } finally {
      if (inFlight.current === controller) { inFlight.current = null; setBusy(false); }
    }
  }

  async function switchLesson(part: StudySection) {
    if (locked || inFlight.current || saving.current) return;
    if (part.id !== book.current && !await commit(selectLesson(book, part.id))) return;
    setError('');
    setPrevious('');
    setMode('answer');
    setTab('lesson');
    if (part.id === section.id) onLocate(part);
  }
  const chooseTab = (value: Tab) => {
    if (!busy && !writing) { setTab(value); setNow(Date.now()); }
  };
  const pin = () => {
    if (!latest) return;
    const pair = [lesson.turns.at(-2)?.reply.question, lastTurn?.answer, latest.message, latest.question].filter(Boolean).join('\n\n');
    onPin(section, pair);
  };
  const tabs = [['lesson', zh ? '课堂' : 'Lesson'], ['progress', zh ? '进度' : 'Progress'], ['cards', zh ? '卡片' : 'Cards']] as const;
  return (
    <>
      <div className="study-tabs">
        {tabs.map(([key, label]) => <button type="button" key={key} data-study-tab={key} aria-pressed={tab === key}
          disabled={busy || writing} onClick={() => chooseTab(key)}>{label}
          {key === 'cards' && due > 0 && <span className="text-meta" aria-label={zh ? due + ' 张待复习' : due + ' due'}>{due}</span>}
        </button>)}
        <button type="button" className="study-action ml-auto" onClick={onClose} aria-label={zh ? '关闭学习' : 'Close study'}><X size={16} /></button>
      </div>
      {error && <div role="alert" className="study-error text-danger">{error}
        {blocked && <button type="button" className="study-action" onClick={reload}>{zh ? '重新读取' : 'Reload'}</button>}
      </div>}
      <div className="study-scroll" key={tab} ref={root} data-cursor="native">
        {book.revision !== revision && <p className="study-notice">{zh ? '教材已变更。保留内容未变的进度和原有卡片，改写的小节重新学习。' : 'Source changed. Unchanged sections and cards are retained. Revisit edited sections.'}</p>}
        {!!missingPages.length && <p className="study-notice">{zh ? '以下页缺少正文，暂未纳入课程' : 'Excluded pages without text'} · {missingPages.slice(0, 10).join(', ')}{missingPages.length > 10 ? '…' : ''}</p>}
        {tab === 'cards' && <div inert={writing || blocked}>
          <StudyCards lang={lang} cards={book.cards} sections={sections} sectionId={book.current} draftKey={storageKey} now={now}
            onChange={async cards => !!await commit({ ...book, cards })}
            onLocate={id => { const part = sections.find(s => s.id === id); if (part) onLocate(part); }} />
        </div>}
        {tab === 'progress' && <>
          <div className="study-overview">
            <div className="flex items-center justify-between gap-related">
              <h3 className="text-title font-semibold">{zh ? '教材进度' : 'Book progress'}</h3>
              <span className="text-meta text-ink-muted">{zh ? '通过 ' : 'Passed '}{passed} / {sections.length}</span>
            </div>
            <progress value={passed} max={sections.length} />
            <p className="text-meta text-ink-muted">{zh ? '已读 ' : 'Read '}{sections.filter(s => book.lessons[s.id]?.read).length}
              {' · '}{zh ? '待答 ' : 'Pending '}{sections.filter(s => book.lessons[s.id]?.question).length}
              {' · '}{zh ? '待复习 ' : 'Due '}{due}</p>
          </div>
          {sections.map((part, i) => {
            const entry = book.lessons[part.id];
            const points = Object.entries(entry?.points ?? {});
            return <div className="study-row" key={part.id} aria-current={book.current === part.id ? 'step' : undefined}>
              <button type="button" className="study-choose" data-study-select={i} disabled={locked} onClick={() => void switchLesson(part)}>
                <span className="text-ink-muted text-meta">{i + 1}</span>
                <span className="min-w-0 flex-1">{part.title}
                  <span className="block text-meta text-ink-muted">{pageLabel(part)} {entry?.read ? (zh ? '已读 · ' : 'Read · ') : ''}
                    {entry?.passed ? (zh ? '通过' : 'Passed') : entry?.question ? (zh ? '待答' : 'Awaiting answer') : (zh ? '未测试' : 'Untested')}</span>
                </span>
                <ChevronRight size={14} />
              </button>
              {points.length > 0 && <details><summary>{zh ? '知识点' : 'Concepts'} · {points.length}</summary>
                {points.map(([point, evidence]) => <p key={point}>{point} · {evidence.result === 'independent'
                  ? (zh ? '独立答对' : 'Independent') : evidence.result === 'assisted' ? (zh ? '提示后答对' : 'With help') : (zh ? '待巩固' : 'Needs practice')}
                  <span className="text-meta text-ink-faint"> {new Date(evidence.at).toLocaleDateString()}</span></p>)}
              </details>}
            </div>;
          })}
        </>}
        {tab === 'lesson' && <>
          <div className="study-section">
            <div className="flex items-center gap-related">
              <span className="text-meta text-ink-muted">{currentLabel} {pageLabel(section)}</span>
              <button type="button" className="study-action ml-auto" data-study-read aria-pressed={!!lesson.read}
                disabled={locked} onClick={() => void commit(selectLesson(book, book.current, { read: !lesson.read }))}>
                {lesson.read && <Check size={14} />}{lesson.read ? (zh ? '已读' : 'Read') : (zh ? '标为已读' : 'Mark read')}
              </button>
              <button type="button" className="study-action" data-study-locate onClick={() => onLocate(section)}>
                <BookOpen size={14} />{zh ? '原文' : 'Source'}</button>
            </div>
            <h3 className="text-title font-semibold">{section.title}</h3>
          </div>
          {previous && <div className="study-feedback">
            <p className="text-meta text-ink-muted">{zh ? '上一节已通过' : 'Previous section passed'}</p>
            <div className="markdown-body text-body"><Markdown>{previous}</Markdown></div>
          </div>}
          {due > 0 && !latest && <button type="button" className="study-action" onClick={() => chooseTab('cards')}>
            <Layers size={15} />{zh ? '复习到期卡片' : 'Review due cards'} · {due}</button>}
          <details className="study-options" key={section.id} open={!latest || !model}>
            <summary>{zh ? '教学设置' : 'Lesson settings'}{model && <span className="text-meta text-ink-muted"> · {model.name}</span>}</summary>
            <div className="study-settings">
              <label>{zh ? '对话模型' : 'Chat model'}
                <select data-study-model value={model?.id ?? ''} onChange={e => setSelection(e.target.value)} disabled={locked}>
                  <option value="" disabled>{options.length ? (zh ? '选择模型' : 'Choose a model') : (zh ? '请先在设置中连接对话模型' : 'Connect a chat model in settings')}</option>
                  {options.map(m => <option key={m.id} value={m.id}>{m.sourceLabel || m.provider} · {m.name}</option>)}
                </select>
              </label>
              <label>{zh ? '学习目标和基础（选填）' : 'Goal and background (optional)'}
                <textarea data-editor="body" data-study-goal rows={2} maxLength={1600} value={goal}
                  placeholder={zh ? '例如，学完整本书，能独立推导和解题' : 'e.g. Work through the book and solve problems independently'}
                  onChange={e => setGoal(e.target.value)} disabled={locked} />
              </label>
              <label className="flex items-center gap-related">
                <input type="checkbox" data-study-auto checked={auto} disabled={locked}
                  onChange={e => void changeAuto(e.target.checked)} />
                {zh ? '通过后自动讲下一节' : 'Teach the next section after passing'}
              </label>
              <p className="text-meta text-ink-muted">{zh ? '开始或提交后，所选模型会收到本节、相邻片段、近期问答和知识点掌握情况。自动进入新课会再请求一次。'
                : 'The selected model receives this section, nearby text, recent answers and concept progress. Auto-advance may make one additional request.'}</p>
            </div>
          </details>
          {!latest && !busy && <button type="button" data-study-start className="study-primary" disabled={!model || locked}
            onClick={() => void discuss('teach')}><GraduationCap size={17} />{zh ? '开始上课' : 'Start lesson'}</button>}
          {lesson.turns.map((turn, i) => (
            <div key={i} className="study-turn" data-study-latest={turn === lastTurn || undefined}>
              {turn.answer && <p className="study-student text-body">{turn.answer}</p>}
              <div className="flex items-center gap-related text-meta text-ink-muted">
                <span>{turn.intent === 'hint' ? (zh ? '提示' : 'Hint') : turn.intent === 'ask' ? (zh ? '插问' : 'Aside')
                  : turn.reply.verdict === 'retry' ? (zh ? '再试一次' : 'Try again')
                  : turn.intent === 'teach' ? (zh ? '导师' : 'Tutor') : turn.assisted ? (zh ? '提示后答对' : 'With help')
                  : (zh ? '独立答对' : 'Independent')} · {turn.reply.point}</span>
                {turn === lastTurn && <button type="button" data-study-pin onClick={pin}
                  aria-label={zh ? '将本轮问答摘到画布' : 'Clip this turn to canvas'} className="study-action ml-auto"><ArrowUpRight size={16} /></button>}
              </div>
              <div className="markdown-body text-body"><Markdown>{turn.reply.message}</Markdown></div>
              {turn.reply.question && <div className="markdown-body text-body study-question" data-study-question><Markdown>{turn.reply.question}</Markdown></div>}
            </div>
          ))}
          {lesson.passed && !busy && (next
            ? <button type="button" className="study-primary" disabled={locked || (!book.lessons[next.id]?.question && !model)}
                data-study-next onClick={() => book.lessons[next.id]?.question ? void switchLesson(next) : void discuss('teach', next)}>
                {zh ? '继续学习' : 'Continue'}<ChevronRight size={14} /></button>
            : done && <p className="study-finished" data-study-complete>
              {zh ? '已通过全部可读小节' : 'All readable sections passed'} · {passed} / {sections.length}
              <button type="button" className="study-action" onClick={() => chooseTab('cards')}>{zh ? '查看卡片' : 'Open cards'}</button>
            </p>)}
        </>}
      </div>
      {busy && <div role="status" className="study-busy">
        <Loader2 size={15} className="animate-spin" />{zh ? '导师正在准备…' : 'Tutor is preparing…'}
        <button type="button" className="study-action ml-auto" onClick={() => inFlight.current?.abort()}>{zh ? '停止' : 'Stop'}</button>
      </div>}
      {tab === 'lesson' && !!lesson.question && !busy && <div className="study-composer">
        <div data-editor-frame="composer">
          <textarea data-editor="embedded" data-study-answer value={draft} maxLength={12000} rows={2}
            aria-label={mode === 'answer' ? (zh ? '回答问题' : 'Answer question') : (zh ? '向导师插问' : 'Ask the tutor')}
            placeholder={mode === 'answer' ? (zh ? '试着用自己的话回答…' : 'Answer in your own words…') : (zh ? '这一步哪里不明白？' : 'What is unclear?')}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) {
                e.preventDefault(); void discuss(mode);
              }
            }} />
          <div className="flex items-center flex-wrap gap-1">
            <button type="button" data-study-mode className="study-action" aria-pressed={mode === 'ask'}
              onClick={() => setMode(mode === 'ask' ? 'answer' : 'ask')}>{mode === 'ask' ? (zh ? '返回作答' : 'Answer') : (zh ? '插问' : 'Ask')}</button>
            <button type="button" data-study-hint className="study-action" disabled={locked || !model}
              onClick={() => void discuss('hint')}><Lightbulb size={14} />{zh ? '提示' : 'Hint'}</button>
            <button type="button" data-study-send className="study-primary ml-auto" disabled={locked || !draft.trim() || !model}
              onClick={() => void discuss(mode)}><Send size={14} />{mode === 'ask' ? (zh ? '提问' : 'Ask tutor') : (zh ? '提交' : 'Submit')}</button>
          </div>
        </div>
      </div>}
    </>
  );
}
