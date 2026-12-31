import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { fmt, useT } from '../../i18n';
import { downloadFile } from '../../lib/export';
import { streamingDiscussion } from '../../lib/structure/chapter-chat';
import type { RecognitionAttempt, RecognitionLog } from '../../lib/structure/recognition-log';
import { answerWithFigures } from '../../lib/answer-assets';
import { describeModel } from '../../lib/use-models';
import { Panel } from '../StructurePanels';
import { SideChatAnswer } from '../side-chat/SideChatMessage';
import AnswerProgress from '../ui/AnswerProgress';
import ReasoningDisclosure from '../ui/ReasoningDisclosure';
import './ChapterRequests.css';

function useEntries(log: RecognitionLog) {
  return useSyncExternalStore(log.subscribe, log.snapshot);
}

function Elapsed({ entry }: { entry: RecognitionAttempt }) {
  const t = useT();
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (entry.endedAt) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [entry.endedAt]);
  return <>{fmt(t('chapterRequest.time'), { n: Math.max(0, Math.floor(((entry.endedAt ?? now) - entry.startedAt) / 1000)) })}</>;
}

export function RequestState({ entry }: { entry: RecognitionAttempt }) {
  const t = useT();
  return <span data-request-state={entry.state}>{t(`chapterRequest.${entry.state}`)} · <Elapsed entry={entry} />
    {!!entry.text && <> · {fmt(t('chapterRequest.size'), { n: Array.from(entry.text).length })}</>}</span>;
}

export const ChapterStream = memo(function ChapterStream({ entry, partial, answer }: {
  entry: RecognitionAttempt; partial?: boolean; answer?: string;
}) {
  const { text, literal } = answer === undefined ? streamingDiscussion(entry.text) : { text: answer, literal: false };
  const attributes = partial ? { 'data-chat-partial': true } : answer === undefined ? { 'data-chat-stream': true } : { 'data-chat-answer': true };
  const streaming = !partial && !entry.endedAt;
  const body = answerWithFigures(entry, literal ? '' : text);
  // Titles and ruler labels are document values. Preserve their punctuation and line breaks.
  return <>
    {entry.reasoning && (streaming && !text && !entry.figures?.length
      ? <AnswerProgress data={{ reasoning: entry.reasoning, liveResponseMedia: entry }} compact />
      : <ReasoningDisclosure text={entry.reasoning} figures={entry.reasoningFigures} />)}
    {text && literal && <p {...attributes} data-cursor="text" className="st-chat-values">{text}</p>}
    {body && <SideChatAnswer {...(!literal && attributes)} data-chat-figures={entry.figures?.length ? true : undefined}
      source={{ text: body, streaming, figures: entry.figures }} />}
  </>;
});

export function BatchState({ log }: { log: RecognitionLog }) {
  const t = useT();
  const entries = useEntries(log), entry = entries.at(-1);
  if (!entry) return null;
  return <section className="st-batch" data-request-progress>
    <small role="status">{entry.batch && fmt(t('chapterRequest.batch'), entry.batch) + ' · '}
      <RequestState entry={entry} /></small>
    <ChapterStream entry={entry} />
  </section>;
}

export function LiveChatAnswer({ log }: { log: RecognitionLog }) {
  const entry = useEntries(log).at(-1);
  if (!entry) return null;
  return <>
    <small role="status">{describeModel(entry.model ?? entry.requested)} · <RequestState entry={entry} /></small>
    <ChapterStream entry={entry} />
  </>;
}

function RawText({ text }: { text: string }) {
  const t = useT();
  const ref = useRef<HTMLPreElement>(null), follow = useRef(true);
  useLayoutEffect(() => {
    if (ref.current && follow.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  return text ? <pre ref={ref} data-raw-response tabIndex={0} onScroll={({ currentTarget: el }) => {
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
  }}>{text}</pre> : <span data-empty-response>{t('chapterRequest.empty')}</span>;
}

export function ChapterRequests({ log, close }: { log: RecognitionLog; close: () => void }) {
  const t = useT();
  const entries = useEntries(log);
  const [selected, select] = useState<number>();
  const index = selected ?? entries.length - 1;
  const entry = entries[index];
  function label(item: RecognitionAttempt, i: number) {
    return [fmt(t('chapterRequest.attempt'), { n: i + 1 }),
      item.batch && fmt(t('chapterRequest.batch'), item.batch), describeModel(item.requested),
      t(`chapterRequest.${item.state}`)].filter(Boolean).join(' · ');
  }
  return <Panel title={t('chapterRequest.title')} close={close}>
    <div className="st-requests" data-chapter-requests>
      {entries.length > 1 && <select data-editor="field" aria-label={t('chapterRequest.input')}
        value={index} onChange={e => select(Number(e.target.value))}>
        {entries.map((item, i) => <option value={i} key={i}>{label(item, i)}</option>)}
      </select>}
      {entry && <>
        <div className="st-request-meta">
          <span>{entry.batch && fmt(t('chapterRequest.batch'), entry.batch) + ' · '}
            {entry.requested}{entry.model && entry.model !== entry.requested && ' → ' + entry.model}</span>
          <span><RequestState entry={entry} /> · {fmt(t('chapterRequest.events'), { n: entry.updates })}</span>
        </div>
        {!entry.dispatchedAt && <span>{t('chapterRequest.unsent')}</span>}
        <strong>{t('chapterRequest.raw')}</strong>
        <RawText key={index} text={entry.text} />
        <strong>{t('chapterRequest.input')}</strong>
        {entry.baseInstructions && <details><summary>{t('chapterRequest.runtime')}</summary>
          <pre tabIndex={0}>{entry.baseInstructions}</pre></details>}
        {entry.messages.map(({ role, content }, i) => <details key={i}>
          <summary>{role}</summary>
          <pre data-prompt-role={role} tabIndex={0}>{content}</pre>
        </details>)}
      </>}
    </div>
    <footer data-action-group="form">
      <button type="button" data-button="quiet" data-initial-focus onClick={close}>{t('common.close')}</button>
      <button type="button" data-button="primary" disabled={!entries.length} data-export-requests onClick={() =>
        downloadFile('chapter-requests.json', JSON.stringify(entries.map(request => ({
          ...request, reasoning: undefined, figures: undefined, reasoningFigures: undefined, figureOffsets: undefined,
        })), null, 2), 'application/json')}>{t('chapterRequest.save')}</button>
    </footer>
  </Panel>;
}
