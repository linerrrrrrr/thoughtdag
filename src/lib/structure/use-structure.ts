import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import type { Attachment } from '../../types';
import { nodeDraftKey } from '../node-draft-key';
import { isMarkdownAttachment } from '../ruler-chapters';
import { useUiStore, type StructureTarget } from '../ui-store';
import { mergeHeadings, type ChapterCut } from './allocation';
import { currentStructure, relocate, structureProblem, structureRevision,
  type RulerOptions, type Section, type Structure } from './model';
import { readStructure } from './read';
import { readConversation, structureSource, withConversationStructure } from './conversation';
import { identifySections } from './recognize';
import { RecognitionConnectionError, requestRecognition } from './recognition-model';
import { RecognitionLog } from './recognition-log';
import { useI18n, type MessageKey } from '../../i18n';

interface Draft {
  index?: Structure;
  instructions: string;
  selection?: string;
  baseline: string;
  dirty?: boolean;
  cut?: ChapterCut;
  editing?: { id: string; title: string; parentId: string };
}
type Version = Pick<Draft, 'index' | 'selection' | 'dirty'>;

function base(file: Attachment) {
  const index = file.readingStructure;
  return index ? JSON.stringify([index.revision, index.sections]) : '';
}
function begin(file: Attachment, key: string): Draft {
  const value = useUiStore.getState().drafts[key];
  if (value) {
    try {
      const saved = JSON.parse(value) as Draft;
      if (saved.index?.version === 1 || typeof saved.instructions === 'string') return saved;
    } catch { /* Ignore incompatible session data. */ }
  }
  return { baseline: base(file), instructions: '', index: file.readingStructure };
}

export function useStructure(target: StructureTarget, file: Attachment) {
  const { nodeId, fileId, project } = target;
  const key = nodeDraftKey('structure', project, nodeId, fileId);
  const [draft, setDraft] = useState(() => begin(file, key));
  const localCopy = useRef<Structure | undefined>(undefined);
  const [past, setPast] = useState<Version[]>([]), [future, setFuture] = useState<Version[]>([]);
  const unsaved = useRef<Draft | null>(null);
  const [pending, setPending] = useState<{ job: 'read' | 'ai'; done: number; total: number }>();
  const [recognition, setRecognition] = useState<RecognitionLog>();
  const [offer, suggest] = useState<{ source: Structure; job: 'ai' | 'read'; changes: Section[]; additions: number; models: string[] }>();
  const [message, hint] = useState<MessageKey>();
  const request = useRef<AbortController | null>(null);
  const storedOptions = useStore(s => s.nodes.find(n => n.id === nodeId)?.data.rulerOptions);
  const streaming = useStore(s => s.nodes.some(n => n.id === nodeId && n.data.isLoading));
  const revision = structureRevision(file);
  const conflict = useMemo(() => draft.baseline !== base(file), [draft.baseline, file]);
  const index = draft.index;
  const hasIndex = !!index;
  const options = useMemo(() => {
    if (storedOptions || file.readingStructure || !index?.pageRatios || index.sections.length <= 32) return storedOptions;
    const depths = [...new Set(index.sections.filter(item => !item.disabled).map(item => item.depth))].sort((a, b) => a - b);
    return depths.length > 2 ? { excludedDepths: depths.slice(2) } : undefined;
  }, [index, file.readingStructure, storedOptions]);
  const stale = !!index && revision !== index.revision;
  const selection = index?.sections.find(row => row.id === draft.selection) ?? index?.sections[0];
  const issue = useMemo(() => index && structureProblem(index), [index]);

  function update(change: Partial<Draft>) {
    const next = { ...(unsaved.current ?? draft), ...change };
    setDraft(next);
    hint(undefined);
    unsaved.current = next;
  }
  function stop() {
    request.current?.abort();
    request.current = null;
    setPending(undefined);
    if (!index) hint('structure.stopped');
  }
  function close() {
    stop();
    if (useUiStore.getState().structureTarget === target) useUiStore.setState({ structureTarget: null });
  }
  function live() {
    const projects = useProjects.getState();
    if (projects.switching || projects.activeId !== project || useUiStore.getState().structureTarget !== target) return;
    return structureSource(useStore.getState().nodes.find(n => n.id === nodeId)?.data, fileId);
  }
  function display(change: Partial<RulerOptions>) {
    if (!live()) return;
    useStore.getState().pushHistory();
    useStore.setState(state => ({ nodes: state.nodes.map(node => node.id === nodeId
      ? { ...node, data: { ...node.data, rulerOptions: { ...options, ...node.data.rulerOptions, ...change } } } : node) }));
    useStore.getState().pushHistory();
  }
  function settle(accepted: boolean) {
    if (accepted && offer && !stale && !conflict) commit(offer.source, offer.changes[0]?.id);
    suggest(undefined);
  }
  function commit(next: Structure, selection: string | undefined = draft.selection) {
    if (conflict) return;
    if (index) {
      setPast(history => [...history.slice(-49), { index, selection: draft.selection, dirty: draft.dirty }]);
      setFuture([]);
    }
    update({ index: next, selection, dirty: true, cut: undefined, editing: undefined, baseline: base(file) });
  }
  function travel(undo: boolean) {
    const from = undo ? past : future, next = from.at(-1);
    if (!index || !next || pending || conflict || offer || draft.cut) return;
    const now = { index, selection: draft.selection, dirty: draft.dirty };
    if (undo) { setFuture([...future, now]); setPast(past.slice(0, -1)); }
    else { setPast([...past, now]); setFuture(future.slice(0, -1)); }
    update({ ...next, editing: undefined });
  }
  function previewChanges(source: Structure, job: 'read' | 'ai', models: string[]) {
    if (!index) return false;
    const previous = new Map(index.sections.map(s => [s.id, s]));
    const changes = source.sections.filter(s => {
      const prior = previous.get(s.id);
      return !prior || s.title !== prior.title || s.depth !== prior.depth || s.disabled !== prior.disabled || s.rulerLabel !== prior.rulerLabel;
    });
    if (!changes.length) return false;
    suggest({ job, source, changes, additions: changes.filter(s => !previous.has(s.id)).length, models });
    return true;
  }
  function reviewSections(sections: Section[], model: string, log: RecognitionLog) {
    if (!index || !live() || stale || conflict || offer || pending) return;
    const source = { ...index, sections: mergeHeadings(index, sections, true) };
    if (structureProblem(source)) { hint('structure.aiError'); return; }
    if (!previewChanges(source, 'ai', [model])) { hint('structure.noResult'); return; }
    hint(undefined);
    setRecognition(log);
  }
  async function load(action: 'read' | { model: string; scope?: Section; instructions: string }, reset = false, initial = false) {
    const job = action === 'read' ? 'read' : 'ai';
    const scope = action === 'read' ? undefined : action.scope;
    const models = new Set<string>();
    const original = live();
    if (!original || original.isExtracting || (!reset && conflict)) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const signal = controller.signal;
    const valid = () => {
      const latest = live();
      return !signal.aborted && latest && structureRevision(latest) === revision && base(latest) === base(original);
    };
    const report = (done: number, total: number) => { if (!signal.aborted) setPending({ job, done, total }); };
    hint(undefined);
    if (job === 'ai') setRecognition(undefined);
    report(0, 0);
    try {
      let source = job === 'ai' && index && !stale ? index : fileId
        ? await readStructure(original, project, nodeId, signal, (done, total) => {
          if (!signal.aborted) setPending({ job: 'read', done, total });
        }) : readConversation(original);
      if (!valid()) return;
      if (!source.body.trim()) { hint('structure.empty'); return; }
      if (action !== 'read') {
        const log = new RecognitionLog();
        setRecognition(log);
        const sections = await identifySections(source, action.instructions, signal, report, async (messages, batch) => {
          const reply = await requestRecognition(messages, action.model, signal, log, batch);
          models.add(reply.model);
          return reply.text;
        }, scope, useI18n.getState().lang);
        if (!valid()) return;
        if (!sections) { hint('structure.noResult'); return; }
        source = { ...source, sections };
      } else if (index && !reset) {
        if (stale) {
          const moved = relocate(index, source);
          if (!moved) { hint('structure.unresolved'); return; }
          source = moved;
        } else if (source.body === index.body) {
          source = { ...source, sections: mergeHeadings(index, source.sections) };
        } else {
          const moved = relocate(index, source);
          if (!moved) { hint('structure.unresolved'); return; }
          source = moved;
        }
      }
      if (structureProblem(source)) { hint(job === 'ai' ? 'structure.aiError' : 'structure.unresolved'); return; }
      if (!reset && !initial && !stale && index && index.body === source.body) {
        if (previewChanges(source, job, [...models])) return;
        if (job === 'ai' || file.readingStructure || draft.dirty) {
          hint(job === 'ai' ? 'structure.noResult' : 'structure.unchanged');
          return;
        }
      }
      if (initial) {
        localCopy.current = source;
        update({ index: source, dirty: false });
      } else {
        commit(source, scope?.id ?? '');
      }
      if (!source.sections.length) hint('structure.noHeadings');
    } catch (error) {
      if (!signal.aborted) hint(job === 'read' ? 'structure.readError'
        : error instanceof RecognitionConnectionError ? 'structure.connectionError' : 'structure.aiError');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(undefined);
      }
    }
  }
  // Opening the chapter workspace initiates a local read. AI always requires a separate action.
  const readOnOpen = useEffectEvent(() => {
    if (!index && !conflict && !request.current) void load('read', false, true);
  });
  useEffect(() => {
    if (file.isExtracting) return;
    const timer = setTimeout(readOnOpen, 0);
    return () => clearTimeout(timer);
  }, [key, file.isExtracting, hasIndex, revision]);
  // Serialize the full document once on dismissal, never on each keystroke.
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    const latest = unsaved.current;
    if (latest) useUiStore.getState().setDraft(key, latest.dirty || latest.instructions || latest.cut || latest.editing ? JSON.stringify(latest) : '');
  }, [key]);
  const stopStaleRequest = useEffectEvent(() => {
    if (request.current) stop();
  });
  useEffect(() => { stopStaleRequest(); }, [revision]);
  function discard() {
    stop();
    unsaved.current = null;
    useUiStore.getState().setDraft(key, '');
    setPast([]); setFuture([]);
    const fresh = begin(file, key);
    if (!fresh.index && localCopy.current?.revision === revision) fresh.index = localCopy.current;
    setDraft(fresh);
    hint(undefined);
  }
  const canSaveFirstRead = !file.readingStructure && !!index?.sections.length && !isMarkdownAttachment(file);
  const canApply = !!index && !!index.body.trim() && (!!draft.dirty || canSaveFirstRead) && !draft.cut && !pending
    && !issue && !stale && !conflict && !streaming && !file.isExtracting;
  function apply() {
    const original = live();
    if (!original || !canApply || !index || structureRevision(original) !== index.revision || draft.baseline !== base(original)) return;
    const state = useStore.getState();
    if (state.nodes.find(n => n.id === nodeId)?.data.isLoading) return;
    const saved = { ...index, sections: index.sections.map(section => ({ ...section, title: section.title.trim() })) };
    state.pushHistory();
    if (fileId) state.setAttachmentData(nodeId, fileId, { readingStructure: saved });
    else useStore.setState(current => ({ nodes: current.nodes.map(node => node.id === nodeId
      ? { ...node, data: withConversationStructure(node.data, saved) } : node) }));
    if (!storedOptions && options) useStore.setState(current => ({ nodes: current.nodes.map(node =>
      node.id === nodeId && !node.data.rulerOptions ? { ...node, data: { ...node.data, rulerOptions: options } } : node) }));
    useStore.getState().pushHistory();
    unsaved.current = null;
    useUiStore.getState().setDraft(key, '');
    setDraft({ index: saved, baseline: base({ ...original, readingStructure: saved }), instructions: '', selection: selection?.id });
    setPast([]); setFuture([]);
    hint('structure.applied');
    return true;
  }
  return { index, draft, selection, options, offer, settle, pending, recognition, reviewSections,
    clearRecognition: () => setRecognition(undefined), canApply, conflict, stale,
    message: conflict ? 'structure.conflict' as const : message === 'structure.unresolved' ? message
      : stale ? 'structure.stale' as const : file.isExtracting ? 'structure.extracting' as const
        : issue ?? message ?? (streaming ? 'structure.streaming' as const : undefined),
    saved: !!currentStructure(file), load, stop, update, commit, travel, canUndo: !!past.length, canRedo: !!future.length, display, apply, discard, close };
}

export type StructureSession = ReturnType<typeof useStructure>;
