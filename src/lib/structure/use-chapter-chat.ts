import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { del, get, updateStoredValue } from '../disk-storage';
import { nodeDraftKey } from '../node-draft-key';
import { type StructureTarget } from '../ui-store';
import { useSessionDraft } from '../use-session-draft';
import type { Chapter, ChapterTree } from './allocation';
import { chapterDiscussion, parseDiscussion, targetOf, type ChapterTurn } from './chapter-chat';
import { requestRecognition } from './recognition-model';
import { RecognitionLog } from './recognition-log';

// Store turns outside canvas snapshots. Undoing a chapter edit must never
// restore a cleared conversation, and exported documents need no transcript.
export function useChapterChat(target: StructureTarget, tree: ChapterTree) {
  const key = nodeDraftKey('structure-chat', target.project, target.nodeId, target.fileId);
  const [draft, edit] = useSessionDraft(key);
  const [turns, setTurns] = useState<ChapterTurn[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'clearing' | 'unavailable'>('loading');
  const [pending, setPending] = useState<{ question: string; log: RecognitionLog }>();
  const [failure, fail] = useState<'request' | 'write'>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    let active = true;
    void get<ChapterTurn[]>(key).then(rows => {
      if (!active) return;
      setTurns(rows ?? []);
      setState('ready');
    }, () => { if (active) setState('unavailable'); });
    return () => { active = false; controller.current?.abort(); controller.current = null; };
  }, [key]);

  function stop() {
    controller.current?.abort();
  }
  async function send(model: string, scope?: Chapter) {
    const question = draft.trim();
    if (!question || controller.current || state !== 'ready') return;
    const request = new AbortController();
    controller.current = request;
    const { signal } = request;
    const log = new RecognitionLog();
    const base = { question, revision: tree.index.revision, scope: scope && targetOf(scope) };
    fail(undefined);
    setPending({ question, log });
    try {
      let turn: ChapterTurn;
      try {
        const { messages, rows, source, batches } = chapterDiscussion(tree, scope, turns, question, useI18n.getState().lang);
        const reply = await requestRecognition(messages, model, signal, log);
        signal.throwIfAborted();
        const result = reply.text.trim() ? parseDiscussion(reply.text, rows, source, scope) : { answer: '', plans: [] };
        turn = { ...base, ...result, batches, model: reply.model, requests: log.snapshot() };
      } catch {
        if (controller.current !== request) return;
        const last = log.snapshot().at(-1);
        if (!last) { if (!signal.aborted) fail('request'); return; }
        turn = { ...base, model: last.model ?? last.requested, answer: '', plans: [],
          requests: log.snapshot(), interrupted: true };
      }
      try {
        const saved = await updateStoredValue<ChapterTurn[]>(key, current => [...(current ?? []), turn]);
        if (controller.current === request) setTurns(saved);
      } catch {
        if (controller.current === request) {
          setTurns([...turns, turn]);
          fail('write');
        }
      }
      if (!turn.interrupted && controller.current === request) edit('');
    } finally {
      if (controller.current === request) {
        controller.current = null;
        setPending(undefined);
      }
    }
  }
  async function clear() {
    if (state !== 'ready' || controller.current) return;
    setState('clearing');
    try {
      await del(key);
      setTurns([]);
      edit('');
      fail(undefined);
    } catch { fail('write'); }
    finally { setState('ready'); }
  }
  return { state, turns, draft, edit, send, pending, failure, stop, clear };
}
