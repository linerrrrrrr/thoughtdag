import { useId, useState } from 'react';
import { MessageCircleQuestion, ShieldAlert } from 'lucide-react';
import { useT } from '../../i18n';
import { isImeComposing } from '../../utils';
import type { QuestionAnswer } from '../../lib/api';
import type { ApprovalOutcome, ApprovalRequest, FormQuestion, FormAnswer } from '../../types';
import { CodexApprovalCard } from './CodexApprovalCard';

export interface ApprovalDraft {
  text?: string;
  picked?: Record<string, string[]>;
  own?: Record<string, string>;
}

interface DraftProps {
  draft: ApprovalDraft;
  onDraft: (draft: ApprovalDraft) => void;
}

/** Shared by the canvas, reading panel and desktop prompt. Only the host
 *  routes an explicit answer back to the running agent. */
export function ApprovalPrompt({ request, compact, draft, onDraft, onAnswer }: DraftProps & {
  request: ApprovalRequest;
  compact?: boolean;
  onAnswer: (answer: QuestionAnswer, mark: ApprovalOutcome, allowDir?: string) => void;
}) {
  const t = useT();
  const scopeId = useId();
  const [showArgs, setShowArgs] = useState(false);
  const text = draft.text ?? request.prefill ?? '';
  const busy = !!request.answered;
  const kind = request.kind ?? 'confirm';
  const isApproval = kind === 'confirm';
  const isForm = kind === 'form' && (request.questions?.length ?? 0) > 0;

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const btn = compact ? 'text-control px-2.5 py-1' : 'text-control px-3 py-1.5';
  const primary = `${btn} ${isApproval ? 'text-amber-950' : 'text-white'} rounded-control bg-action hover:bg-action-strong transition-colors disabled:opacity-50 whitespace-nowrap`;
  const secondary = `${btn} text-ink rounded-control border border-line hover:bg-wash transition-colors disabled:opacity-50`;

  if (isApproval && request.toolName === 'codex') {
    return <CodexApprovalCard request={request} busy={busy} onAnswer={onAnswer} />;
  }

  return (
    <div
      className={`min-w-0 rounded-content border border-amber-400/60 bg-amber-50/80 dark:bg-amber-500/10 ${compact ? 'px-3 py-2.5' : 'px-4 py-3'}`}
      onClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      data-approval-card={request.id}
      data-question-kind={kind}
    >
      <div className="flex items-center gap-2 text-control font-semibold text-amber-800 dark:text-amber-300">
        {isApproval ? <ShieldAlert size={14} strokeWidth={1.75} className="shrink-0" /> : <MessageCircleQuestion size={14} strokeWidth={1.75} className="shrink-0" />}
        <span>{isApproval ? t('approval.title') : t('approval.askTitle')}</span>
        <span className="ml-auto font-mono font-normal text-control text-ink-faint truncate max-w-[40%]">{request.name}</span>
      </div>
      {!isForm && (request.query || (isApproval && request.toolName)) && (
        <div className={`mt-1.5 ${isApproval ? 'font-mono' : ''} text-ink bg-card rounded-content px-2 py-1.5 border border-line/60 whitespace-pre-wrap break-words ${compact ? 'text-control max-h-[72px] overflow-hidden' : 'text-control'}`}>
          {showArgs && request.arguments ? request.arguments : (request.query || request.toolName)}
        </div>
      )}
      {request.reason && (
        <p className={`mt-1.5 text-ink-muted leading-relaxed [overflow-wrap:anywhere] ${compact ? 'text-control line-clamp-2' : 'text-control'}`}>
          <span className="text-ink-faint">{t('approval.reason')} · </span>{request.reason}
        </p>
      )}

      {isForm && (
        <FormQuestions key={JSON.stringify([request.channel?.runId, request.id, request.askedAt])}
          questions={request.questions!} compact={compact} busy={busy} draft={draft} onDraft={onDraft}
          onSubmit={answers => onAnswer({ answers }, 'answered')}
          onSkip={() => onAnswer({ cancelled: true }, 'cancelled')} />
      )}

      {kind === 'select' && (
        <div className={`mt-2.5 flex flex-wrap items-center ${compact ? 'gap-1.5' : 'gap-2'}`}>
          {(request.options ?? []).map((o) => (
            <button type="button" key={o} onClick={() => onAnswer({ value: o }, 'answered')} disabled={busy} className={`${secondary} max-w-full text-left whitespace-normal [overflow-wrap:anywhere]`} data-question-option={o}>{o}</button>
          ))}
          <button type="button" onClick={() => onAnswer({ cancelled: true }, 'cancelled')} disabled={busy} className={`${btn} text-ink-faint hover:text-ink hover:underline disabled:opacity-50`}>{t('approval.skip')}</button>
        </div>
      )}

      {(kind === 'input' || kind === 'editor') && (
        <div className="mt-2.5">
          <textarea data-editor="body"
            value={text}
            onChange={(e) => onDraft({ text: e.target.value })}
            onKeyDown={(e) => { e.stopPropagation(); if (kind === 'input' && e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) { e.preventDefault(); onAnswer({ value: text }, 'answered'); } }}
            placeholder={request.placeholder ?? t('approval.inputPlaceholder')}
            rows={kind === 'editor' ? (compact ? 3 : 6) : (compact ? 1 : 2)}
            disabled={busy}
            className="w-full resize-y"
            data-question-input
          />
          <div className={`mt-1.5 flex flex-wrap items-center ${compact ? 'gap-1.5' : 'gap-2'}`}>
            <button type="button" onClick={() => onAnswer({ value: text }, 'answered')} disabled={busy} className={primary} data-question-submit>{t('approval.answer')}</button>
            <button type="button" onClick={() => onAnswer({ cancelled: true }, 'cancelled')} disabled={busy} className={secondary}>{t('approval.skip')}</button>
          </div>
        </div>
      )}

      {isApproval && (
        <div className={`mt-2.5 flex flex-wrap items-center ${compact ? 'gap-1.5' : 'gap-2'}`}>
          <button type="button" onClick={() => onAnswer({ confirmed: true }, 'allowed-once')} disabled={busy} className={primary} data-approval-allow>{t('approval.allowOnce')}</button>
          {request.rule && (
            <button type="button" onClick={() => onAnswer({ confirmed: true, scope: 'session' }, 'allowed-session')} disabled={busy} className={`${btn} text-accent rounded-control border border-accent/40 hover:bg-accent/10 transition-colors disabled:opacity-50 whitespace-nowrap`} aria-describedby={`${scopeId}-session`} data-approval-allow-session>{t('approval.allowSession')}</button>
          )}
          {request.suggest && request.channel && (
            <button type="button"
              onClick={() => onAnswer({ confirmed: true }, 'allowed-once', request.suggest!)}
              disabled={busy}
              className={`${btn} text-accent rounded-control border border-accent/40 hover:bg-accent/10 transition-colors disabled:opacity-50 truncate ${compact ? 'max-w-[150px]' : 'max-w-[240px]'}`}
              data-approval-allow-location
              aria-describedby={`${scopeId}-location`}
            >
              {t('approval.allowLocation')} {request.suggest.split('/').filter(Boolean).pop()}
            </button>
          )}
          <button type="button" onClick={() => onAnswer({ confirmed: false }, 'rejected')} disabled={busy} className={secondary} data-approval-reject>{t('approval.reject')}</button>
          {!compact && request.arguments && request.arguments !== request.query && (
            <button type="button" onClick={() => setShowArgs((v) => !v)} className="text-control text-ink-faint hover:text-ink hover:underline ml-1">{t('approval.showArgs')}</button>
          )}
        </div>
      )}
      {isApproval && request.rule && <p id={`${scopeId}-session`} className="mt-1.5 text-control text-ink-faint break-words" data-approval-session-scope>{t(request.rule.startsWith('harness:') ? 'approval.allowSessionExactTitle' : 'approval.allowSessionTitle')}</p>}
      {isApproval && request.suggest && request.channel && <p id={`${scopeId}-location`} className="mt-1.5 text-control text-ink-faint break-all" data-approval-location-scope>{t('approval.allowLocationTitle')} {request.suggest}</p>}
      <div className="mt-1.5 text-control text-ink-faint">{busy ? t('approval.sending') : t(isApproval ? 'approval.waiting' : 'approval.waitingAsk')}</div>
    </div>
  );
}

/** A form's questions, answered together: a pick (or several) per question,
 *  the person's own words where the runtime takes them. Own words on a
 *  single-choice question replace the pick. Submit once every question has
 *  an answer; skip withdraws the whole form. */
function FormQuestions({ questions, compact, busy, draft, onDraft, onSubmit, onSkip }: DraftProps & {
  questions: FormQuestion[];
  compact?: boolean;
  busy: boolean;
  onSubmit: (answers: FormAnswer[]) => void;
  onSkip: () => void;
}) {
  const t = useT();
  // A secret answer never enters a shared draft, even when it is a pick.
  const [secrets, setSecrets] = useState<ApprovalDraft>({});
  const fields = (q: FormQuestion) => q.secret ? secrets : draft;
  const change = (q: FormQuestion, patch: ApprovalDraft) => {
    if (q.secret) setSecrets(prev => ({ ...prev, ...patch }));
    else onDraft({ ...draft, ...patch });
  };
  const selected = (q: FormQuestion) => {
    const picks = fields(q).picked?.[q.id];
    return Array.isArray(picks) ? picks : [];
  };
  const toggle = (q: FormQuestion, label: string) => {
    const cur = selected(q);
    const next = q.multiSelect
      ? (cur.includes(label) ? cur.filter(x => x !== label) : [...cur, label])
      : (cur[0] === label ? [] : [label]);
    change(q, { picked: { ...fields(q).picked, [q.id]: next } });
  };
  const value = (q: FormQuestion) => {
    const text = fields(q).own?.[q.id];
    return typeof text === 'string' ? text : '';
  };
  const words = (q: FormQuestion) => value(q).trim();
  const ready = questions.every(q => selected(q).length > 0 || !!words(q));
  const submit = () => {
    if (!ready || busy) return;
    onSubmit(questions.map((q) => ({
      id: q.id,
      selected: q.multiSelect || !words(q) ? selected(q) : [],
      ...(words(q) ? { custom: words(q) } : {}),
    })));
  };
  const btn = compact ? 'text-control px-2.5 py-1' : 'text-control px-3 py-1.5';
  return (
    <div className={`mt-2 flex flex-col ${compact ? 'gap-2.5' : 'gap-3.5'}`} data-question-form>
      {questions.map((q) => {
        const takesOwn = q.custom || q.options.length === 0;
        return (
          <div key={q.id} className="min-w-0 [overflow-wrap:anywhere]" data-form-question={q.id}>
            {q.header && <div className="text-control uppercase tracking-wider text-amber-800/80 dark:text-amber-300/80 font-medium">{q.header}</div>}
            <p className="text-ink leading-relaxed text-control font-medium">
              {q.question}{q.multiSelect && <span className="ml-1.5 font-normal text-ink-faint">· {t('approval.formMulti')}</span>}
            </p>
            {q.detail && (
              <div className={`mt-1 overflow-auto whitespace-pre-wrap break-words bg-card rounded-content px-2 py-1.5 border border-line/60 text-ink-muted ${compact ? 'text-control max-h-24' : 'text-control max-h-64'}`} data-form-detail>{q.detail}</div>
            )}
            {q.options.length > 0 && (
              <div className={`mt-1.5 flex flex-col ${compact ? 'gap-1' : 'gap-1.5'}`}>
                {q.options.map((o) => {
                  const on = selected(q).includes(o.label);
                  return (
                    <button
                      key={o.label}
                      type="button"
                      role={q.multiSelect ? 'checkbox' : 'radio'}
                      aria-checked={on}
                      onClick={() => toggle(q, o.label)}
                      disabled={busy}
                      className={`min-w-0 whitespace-normal [overflow-wrap:anywhere] text-left rounded-control border px-2.5 ${compact ? 'py-1' : 'py-1.5'} transition-colors disabled:opacity-50 ${on ? 'border-accent bg-accent/10' : 'border-line bg-card hover:bg-wash'}`}
                      data-question-option={o.label}
                    >
                      <span className="flex items-baseline gap-2 text-control">
                        <span className={`shrink-0 inline-block w-3 h-3 border ${q.multiSelect ? 'rounded-none' : 'shape-circle'} ${on ? 'bg-accent border-accent' : 'border-line-strong'}`} />
                        <span className="min-w-0 text-ink">{o.label}</span>
                      </span>
                      {o.description && <span className="block pl-5 text-control text-ink-faint">{o.description}</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {takesOwn && (
              <input data-editor="field"
                type={q.secret ? 'password' : 'text'}
                value={value(q)}
                aria-label={q.question}
                onChange={e => change(q, { own: { ...fields(q).own, [q.id]: e.target.value } })}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !isImeComposing(e)) { e.preventDefault(); submit(); } }}
                placeholder={q.options.length ? t('approval.formOwn') : t('approval.inputPlaceholder')}
                disabled={busy}
                className="mt-1.5 w-full"
                data-question-own={q.id}
              />
            )}
          </div>
        );
      })}
      <div className={`flex flex-wrap items-center ${compact ? 'gap-1.5' : 'gap-2'}`}>
        <button type="button" onClick={submit} disabled={busy || !ready} className={`${btn} text-white rounded-control bg-action hover:bg-action-strong transition-colors disabled:opacity-50 whitespace-nowrap`} data-question-submit>{t('approval.answer')}</button>
        <button type="button" onClick={onSkip} disabled={busy} className={`${btn} text-ink rounded-control border border-line hover:bg-wash transition-colors disabled:opacity-50 whitespace-nowrap`} data-question-skip>{t('approval.skip')}</button>
        {!ready && questions.length > 1 && <span className="text-control text-ink-faint">{t('approval.formAll')}</span>}
      </div>
    </div>
  );
}
