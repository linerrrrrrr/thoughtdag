import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LocateFixed, Pencil, Plus, Trash2 } from 'lucide-react';
import { isImeComposing } from '../utils';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { useSessionDraft } from '../lib/use-session-draft';
import { confirmDeletion, useUiStore } from '../lib/ui-store';
import { createStudyCard, reviewStudyCard, studyQueue, type StudyCard, type StudyRating } from '../lib/study-cards';
import { Markdown } from './Markdown';
import './StudyCards.css';

interface CardProps {
  lang: 'zh' | 'en';
  cards: StudyCard[];
  sectionId: string;
  sections: { id: string; title: string }[];
  onChange: (cards: StudyCard[]) => Promise<boolean>;
  onLocate: (sectionId: string) => void;
  draftKey: string;
  now: number;
}

const labels = {
  zh: {
    due: '到期复习', add: '添加卡片', edit: '编辑卡片', remove: '删除卡片', locate: '查看原文',
    empty: '学习时，导师可以把重点整理成卡片。也可以手动添加本节要记住的内容。',
    done: '已完成到期复习', next: '下次复习', all: '全部卡片', search: '搜索问题或答案', none: '未找到卡片',
    front: '问题', back: '答案', show: '显示答案', cancel: '取消', save: '保存', ready: '已到期',
    again: '忘记了', hard: '有点难', good: '记得', easy: '很轻松',
    delay: '10 分钟', days: (n: number) => n + ' 天',
    warning: '这张卡片的复习记录也会删除。教材和学习进度会保留。', missing: '原文已变更，无法定位',
  },
  en: {
    due: 'Due now', add: 'Add card', edit: 'Edit card', remove: 'Delete card', locate: 'View source',
    empty: 'Your tutor can make cards as you learn. You can also add your own for this section.',
    done: 'Reviews complete', next: 'Next review', all: 'All cards', search: 'Search questions or answers', none: 'No cards found',
    front: 'Question', back: 'Answer', show: 'Show answer', cancel: 'Cancel', save: 'Save', ready: 'Due',
    again: 'Again', hard: 'Hard', good: 'Good', easy: 'Easy',
    delay: '10 min', days: (n: number) => n + (n === 1 ? ' day' : ' days'),
    warning: 'This also deletes the review history of this card. Your textbook and learning progress will be kept.',
    missing: 'Original passage no longer available',
  },
};

function clearDraft(key: string) {
  const { setDraft } = useUiStore.getState();
  setDraft(key + ':front', '');
  setDraft(key + ':back', '');
}

function StudyCardEditor({ lang, card, draftKey, close, save }: {
  lang: CardProps['lang']; card?: StudyCard; draftKey: string;
  close: () => void; save: (front: string, back: string) => Promise<boolean>;
}) {
  const t = labels[lang];
  const [front, setFront] = useSessionDraft(draftKey + ':front', card?.front);
  const [back, setBack] = useSessionDraft(draftKey + ':back', card?.back);
  const ref = useRef<HTMLDivElement>(null);
  function discard() {
    clearDraft(draftKey);
    close();
  }
  const boundary = useInlineEditDismiss({ ref, active: true, onOutside: close, onCancel: discard });
  const valid = !!front.trim() && !!back.trim();
  async function submit() {
    if (!valid || !await save(front.trim(), back.trim())) return;
    // Do not erase a newer draft on a delayed storage acknowledgement.
    const { drafts } = useUiStore.getState();
    if ((drafts[draftKey + ':front'] ?? card?.front) === front &&
        (drafts[draftKey + ':back'] ?? card?.back) === back) discard();
  }
  return (
    <div data-cursor="neutral" ref={ref} {...boundary} className="study-card-editor text-control" onKeyDown={e => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || isImeComposing(e)) return;
      e.preventDefault();
      void submit();
    }}>
      <label>{t.front}<textarea autoFocus data-editor="body" rows={2} value={front} onChange={e => setFront(e.target.value)} /></label>
      <label>{t.back}<textarea data-editor="body" rows={3} value={back} onChange={e => setBack(e.target.value)} /></label>
      <div className="editor-actions">
        <button type="button" data-editor-action="cancel" onClick={discard}>{t.cancel}</button>
        <button type="button" data-editor-action="save" onClick={submit} disabled={!valid}>{t.save}</button>
      </div>
    </div>
  );
}

const ratings: StudyRating[] = ['again', 'hard', 'good', 'easy'];

function StudyCardReview({ lang, card, now, rate, onLocate }: Pick<CardProps, 'lang' | 'now'> & {
  card: StudyCard; rate: (card: StudyCard) => void; onLocate?: CardProps['onLocate'];
}) {
  const t = labels[lang];
  const [revealed, setRevealed] = useState(false);
  return (
    <div className="study-card-review">
      <div className="markdown-body text-body text-ink"><Markdown>{card.front}</Markdown></div>
      {revealed ? <>
        <div className="markdown-body text-body text-ink study-card-answer"><Markdown>{card.back}</Markdown></div>
        <div className="study-card-ratings">
          {ratings.map(rating => {
            const { intervalDays } = reviewStudyCard(card, rating, now);
            return <button key={rating} type="button" className="text-control"
              onClick={() => rate(reviewStudyCard(card, rating))}>
              {t[rating]}
              <span className="text-meta text-ink-muted">{intervalDays ? t.days(intervalDays) : t.delay}</span>
            </button>;
          })}
        </div>
      </> : <button type="button" data-editor-action="save" onClick={() => setRevealed(true)}>{t.show}</button>}
      {onLocate ? <button type="button" className="study-card-link text-control" onClick={() => onLocate(card.sectionId)}>
        <LocateFixed size={15} />{t.locate}
      </button> : <span className="text-ink-muted">{t.missing}</span>}
    </div>
  );
}

export default function StudyCards(props: CardProps) {
  const { lang, cards, sectionId, sections, onChange, onLocate, draftKey, now } = props;
  const t = labels[lang];
  const [editing, setEditing] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const { ordered, due, next } = useMemo(() => studyQueue(cards, now), [cards, now]);
  const titles = useMemo(() => new Map(sections.map(section => [section.id, section.title])), [sections]);
  const formatter = useMemo(() => new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en', {
    dateStyle: 'medium', timeStyle: 'short',
  }), [lang]);
  const query = search.trim().toLowerCase();
  const matches = query ? ordered.filter(card => [card.front, card.back].some(value => value.toLowerCase().includes(query))) : ordered;
  const keyFor = (id: string) => draftKey + ':card:' + id;
  const createKey = keyFor('add:' + sectionId);
  const update = (changed: StudyCard) => onChange(cards.map(card => card.id === changed.id ? changed : card));
  const close = () => setEditing(null);

  // The tutor may append cards while the confirmation dialog is open.
  const live = useRef<CardProps | null>(props);
  useLayoutEffect(() => {
    live.current = props;
    return () => { live.current = null; };
  }, [props]);
  async function remove(card: StudyCard) {
    if (!await confirmDeletion({ title: t.remove, message: card.front.slice(0, 160) + '\n\n' + t.warning })) return;
    const current = live.current;
    if (current?.draftKey !== draftKey) return;
    if (await current.onChange(current.cards.filter(item => item.id !== card.id))) clearDraft(keyFor(card.id));
  }

  return (
    <div className="study-cards text-control text-ink">
      <div className="study-card-heading">
        <h3 className="text-title font-semibold" aria-live="polite">{t.due} · {due.length}</h3>
        <button type="button" className="study-card-link" onClick={() => setEditing(createKey)}>
          <Plus size={16} />{t.add}
        </button>
      </div>
      {editing === createKey && <StudyCardEditor lang={lang} draftKey={createKey} close={close}
        save={(front, back) => onChange([...cards, createStudyCard(sectionId, front, back, now)])} />}
      {due.length ? <StudyCardReview key={due[0].id} lang={lang} card={due[0]} now={now} rate={update}
          onLocate={titles.has(due[0].sectionId) ? onLocate : undefined} />
        : <div role="status" className="text-ink-muted">
            {!next ? t.empty : <>{t.done}<p>{t.next} · {formatter.format(next.due)}</p></>}
          </div>}
      {cards.length > 0 && <details className="study-card-list">
        <summary className="font-medium">{t.all} · {cards.length}</summary>
        <input type="search" data-editor="field" value={search} placeholder={t.search} aria-label={t.search}
          onChange={e => setSearch(e.target.value)} />
        {!matches.length && <p className="text-ink-muted">{t.none}</p>}
        {matches.map(card => (
          <div className="study-card-row" key={card.id}>
            <div className="study-card-heading">
              <span className="text-meta text-ink-muted">{card.due <= now ? t.ready : formatter.format(card.due)}</span>
              <button type="button" className="reader-discussion-action" aria-label={t.edit} onClick={() => setEditing(keyFor(card.id))}>
                <Pencil size={15} />
              </button>
              <button type="button" className="reader-discussion-action object-action-danger" data-icon-only
                aria-label={t.remove} onClick={() => void remove(card)}><Trash2 size={15} /></button>
            </div>
            {editing === keyFor(card.id)
              ? <StudyCardEditor lang={lang} draftKey={keyFor(card.id)} card={card} close={close}
                  save={(front, back) => update({ ...card, front, back })} />
              : <p className="text-body">{card.front}</p>}
            {titles.has(card.sectionId)
              ? <button type="button" className="study-card-link" onClick={() => onLocate(card.sectionId)}>
                  <LocateFixed size={14} />
                  <span className="truncate" data-tooltip={titles.get(card.sectionId)} data-tooltip-overflow>
                    {titles.get(card.sectionId) || t.locate}
                  </span>
                </button>
              : <span className="text-ink-muted">{t.missing}</span>}
          </div>
        ))}
      </details>}
    </div>
  );
}
