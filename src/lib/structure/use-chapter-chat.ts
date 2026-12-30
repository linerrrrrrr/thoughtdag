import { useEffect, useRef, useState } from 'react';
import { del, get, updateStoredValue } from '../disk-storage';
import { nodeDraftKey } from '../node-draft-key';
import { type StructureTarget } from '../ui-store';
import { useSessionDraft } from '../use-session-draft';
import type { Chapter, ChapterTree } from './allocation';
import { chapterDiscussion, parseDiscussion, targetOf, type ChapterTurn } from './chapter-chat';
import { requestRecognition } from './recognition-model';

// Store turns outside canvas snapshots. Undoing a chapter edit must never
// restore a cleared conversation, and exported documents need no transcript.
export function useChapterChat(target: StructureTarget, tree: ChapterTree) {
  const key = nodeDraftKey('structure-chat', target.project, target.nodeId, target.fileId);
  const [draft, edit] = useSessionDraft(key);
  const [turns, setTurns] = useState<ChapterTurn[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'clearing' | 'unavailable'>('loading');
  const [pending, setPending] = useState('');
  const [failure, fail] = useState<'request' | 'write'>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    let active = true;
    void get<ChapterTurn[]>(key).then(rows => {
      if (!active) return;
      setTurns(rows ?? []);
      setState('ready');
    }, () => { if (active) setState('unavailable'); });
    return () => { active = false; controller.current?.abort(); };
  }, [key]);

  function stop() {
    controller.current?.abort();
    controller.current = null;
    setPending('');
  }
  async function send(model: string, scope?: Chapter) {
    const question = draft.trim();
    if (!question || controller.current || state !== 'ready') return;
    const request = new AbortController();
    controller.current = request;
    const { signal } = request;
    fail(undefined);
    setPending(question);
    try {
      const { messages, rows } = chapterDiscussion(tree, scope, turns, question);
      const reply = await requestRecognition(messages, model, signal);
      signal.throwIfAborted();
      const turn: ChapterTurn = {
        ...parseDiscussion(reply.text, rows), question, revision: tree.index.revision,
        scope: scope && targetOf(scope), model: reply.model,
      };
      try {
        const saved = await updateStoredValue<ChapterTurn[]>(key, current => [...(current ?? []), turn]);
        if (!signal.aborted) setTurns(saved);
      } catch {
        if (!signal.aborted) {
          setTurns([...turns, turn]);
          fail('write');
        }
      }
      if (!signal.aborted) edit('');
    } catch {
      if (!signal.aborted) fail('request');
    } finally {
      if (controller.current === request) {
        controller.current = null;
        setPending('');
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
