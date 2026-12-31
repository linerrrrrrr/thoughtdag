import { appendCanvasTurn, CANVAS_CHAT_LIMIT, clearCanvasChat, loadCanvasChat } from '../lib/canvas-chat-history';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useCanvasPanelPosition } from '../lib/use-canvas-panel-position';
import { useSessionDraft } from '../lib/use-session-draft';
import { Loader2, MessageCircleQuestion, Send, X } from 'lucide-react';
import { useStore } from '../store';
import { useUiStore, toast } from '../lib/ui-store';
import { useProjects } from '../store/projects';
import { useI18n, useT, fmt } from '../i18n';
import { isImeComposing, generateId } from '../utils';
import { askCanvas, aliasNodes, answerForCanvas, nodeLabel, type CanvasChatTurn } from '../lib/canvas-chat';
import { canReferenceCanvasNode } from '../lib/node-numbers';
import { isMindMapAnchor } from '../lib/mind-map-context';
import { makeNode } from '../lib/import-chat';
import { nodeRect } from '../lib/frames';
import { nodeHeight } from '../lib/layout';
import { getNodeNameSource } from '../lib/node-display-name';
import { AnswerMarkdown } from './Markdown';
import ReasoningDisclosure from './ui/ReasoningDisclosure';
import AnswerProgress from './ui/AnswerProgress';
import { renderQuestionBubble } from './QuestionBubble';
import { COLORS, LAYOUT_V_GAP } from '../lib/constants';
import type { ThoughtEdge } from '../types';

// The "ask the canvas" panel below the project toolbar: the model reads the canvas's
// outline (and the selected node's chain) and answers with [[numbers]];
// each number is a chip that locates the node, a number the canvas does not
// have is red. Turns are kept per canvas in this browser. An answer joins
// the graph only through "drop onto the canvas": a node under the focused
// node (or free-standing), wired by reference to every node it cited.

export default function CanvasChat({ open, onClose, onLocate }: { open: boolean; onClose: () => void; onLocate: (id: string) => void }) {
  const t = useT();
  const visible = open;
  const panelPosition = useCanvasPanelPosition(visible, 'right');
  const lang = useI18n((s) => s.lang);
  const projectId = useProjects((s) => s.activeId) ?? 'default';
  const nodes = useStore((s) => s.nodes);
  const edges = useStore((s) => s.edges);
  const selectedNodeId = useStore((s) => s.selectedNodeId);
  const selectedModel = useUiStore((s) => s.selectedModel);
  const [history, setTurns] = useState<CanvasChatTurn[]>([]);
  const [loaded, setLoaded] = useState<string>();
  const turns = useMemo(() => loaded === projectId ? history : [], [loaded, projectId, history]);
  const storageError = t('chat.storageError');
  const [draft, setDraft] = useSessionDraft(`canvas-chat:${projectId}`);
  const layerRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open: visible, refs: [layerRef], onDismiss: onClose, dismissOnOutside: false });
  const [pending, setPending] = useState<CanvasChatTurn | null>(null);
  const busy = pending !== null || loaded !== projectId;
  const live = pending?.project === projectId ? pending : null;
  const [focusCleared, setFocusCleared] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);
  useEffect(() => {
    if (!visible || loaded === projectId) return;
    let active = true;
    const warn = () => { if (active) toast('error', storageError); };
    void loadCanvasChat(projectId, warn).catch(() => { warn(); return []; }).then(rows => {
      if (active) { setTurns(rows); setLoaded(projectId); }
    });
    return () => { active = false; };
  }, [projectId, visible, loaded, storageError]);
  const firstProject = useRef(projectId);
  useEffect(() => { if (projectId !== firstProject.current) { firstProject.current = projectId; if (open) onClose(); } }, [projectId, open, onClose]);
  useLayoutEffect(() => {
    if (!visible) followTail.current = true;
    const el = list.current;
    if (el && followTail.current) el.scrollTop = el.scrollHeight;
  }, [visible, turns, live]);
  // Images and static documents can finish layout after their last delta.
  useLayoutEffect(() => {
    const el = list.current;
    if (!visible || !el) return;
    const observer = new ResizeObserver(() => {
      if (followTail.current) el.scrollTop = el.scrollHeight;
    });
    if (el.lastElementChild) observer.observe(el.lastElementChild);
    return () => observer.disconnect();
  }, [visible, turns, live?.id]);
  // a beacon left on by a hover must not outlive the dialog
  useEffect(() => { if (!visible) useUiStore.getState().setBeaconNodeId(null); }, [visible]);
  // the selection is the focus unless the person set it aside for this question
  useEffect(() => { setFocusCleared(false); }, [selectedNodeId]);
  const { byId } = useMemo(() => aliasNodes(nodes, false, edges), [nodes, edges]);
  const focusId = !focusCleared && selectedNodeId && byId.has(selectedNodeId) ? selectedNodeId : null;
  const focusNode = focusId ? nodes.find((n) => n.id === focusId) : undefined;
  const focusName = focusNode ? getNodeNameSource(focusNode.data, t('ctx.unnamedNode')) : '';

  const send = async () => {
    const q = draft.trim();
    if (!q || busy) return;
    // the question belongs to the canvas it is asked on: the answer is stored and shown there and nowhere else,
    // even when the person has switched canvases by the time it arrives (#59)
    const origin = projectId;
    const user: CanvasChatTurn = { id: generateId(), role: 'user', text: q, at: new Date().toISOString(), focus: focusId, project: origin };
    const next = [...turns, user];
    followTail.current = true;
    const warn = () => toast('error', storageError);
    setTurns(next); void appendCanvasTurn(origin, user).catch(warn); setDraft('');
    try {
      const turn = await askCanvas(nodes, edges, focusId, q, turns, lang, {
        model: selectedModel ?? undefined,
        onUpdate: turn => setPending({ ...turn, project: origin }),
      });
      turn.project = origin;
      await appendCanvasTurn(origin, turn, user.id).catch(warn);
      if ((useProjects.getState().activeId ?? 'default') === origin) {
        setLoaded(origin);
        setTurns([...next, turn].slice(-CANVAS_CHAT_LIMIT));
      } else setLoaded(value => value === origin ? undefined : value);
    } finally { setPending(null); }
  };

  // the map a turn's numbers were made with: its own, kept on the turn; the current one for turns from before 0.5.16
  const mapOf = (turn: CanvasChatTurn): Map<string, string> => (turn.aliases ? new Map(Object.entries(turn.aliases)) : aliasNodes(nodes, true).byAlias);
  const drop = (turn: CanvasChatTurn, question: string) => {
    if (turn.project && turn.project !== projectId) return;
    const st = useStore.getState();
    // A saved citation may refer to a turn that has since returned to a side chat.
    const available = st.nodes.filter(canReferenceCanvasNode);
    const cited = (turn.cites ?? []).filter(id => available.some(n => n.id === id));
    const focus = available.find(n => n.id === turn.focus);
    const anchor = focus ?? available.find(n => n.id === cited.at(-1));
    const below = anchor ? st.nodes.filter((n) => Math.abs(n.position.x - anchor.position.x) < 400 && n.position.y > anchor.position.y) : [];
    const position = anchor
      ? { x: anchor.position.x + (focus ? 0 : nodeRect(anchor).width + 40),
          y: focus ? Math.max(...[anchor, ...below].map(n => n.position.y + Math.max(420, nodeHeight(n) + LAYOUT_V_GAP))) : anchor.position.y }
      : { x: Math.max(0, ...st.nodes.map((n) => n.position.x + nodeRect(n).width + 40)), y: 0 };
    const node = makeNode(question, answerForCanvas(turn.text, mapOf(turn), st.nodes, lang));
    node.position = position;
    node.data = { ...node.data, isCollapsed: false, createdAt: turn.at, lastGeneratedAt: turn.at, generatedBy: [turn.model ?? null] };
    if (turn.reasoning) node.data.reasonings = [turn.reasoning];
    if (turn.figures || turn.reasoningFigures) node.data.responseMedia = [{ figures: turn.figures, reasoningFigures: turn.reasoningFigures }];
    st.pushHistory();
    const newEdges: ThoughtEdge[] = [];
    const referenced = new Set(turn.context?.filter(c => c.layer === 'reference').map(c => c.node));
    const roots = available.filter(n => referenced.has(n.id) && isMindMapAnchor(n, st.edges));
    if (roots.length) node.data.graphReferenceIds = roots.map(n => n.id);
    if (focus && !focus.data.mindMap) {
      newEdges.push({ id: `edge-${focus.id}-${node.id}`, source: focus.id, target: node.id, type: 'smoothstep', sourceHandle: 'continue', targetHandle: 'top', style: { stroke: COLORS.accent, strokeWidth: 2 }, markerEnd: { type: 'arrowclosed', color: COLORS.accent, width: 18, height: 18 } as ThoughtEdge['markerEnd'], data: {} });
    }
    // The citations as single-node references, the shape addCrossLink draws, wired in one go: that action's
    // per-edge price toast would stack fifteen times here, and the summary toast below says it once
    const now = new Date().toISOString();
    for (const id of cited) {
      if (id === turn.focus) continue;
      const src = st.nodes.find((n) => n.id === id)!;
      if (src.data.mindMap) continue;
      const vertical = position.y > src.position.y + 60 && Math.abs(position.x - src.position.x) < 320;
      newEdges.push({ id: `crosslink-${id}-${node.id}`, source: id, sourceHandle: vertical ? 'continue' : 'branch', target: node.id, targetHandle: vertical ? 'top' : 'left', type: 'smoothstep', style: { stroke: COLORS.accent, strokeDasharray: '8 4', strokeWidth: 2 }, animated: true, data: { isCrossLink: true, createdAt: now } });
    }
    st.setNodes([...st.nodes, node]);
    st.setEdges([...useStore.getState().edges, ...newEdges]);
    st.pushHistory();
    for (const e of newEdges) useStore.getState().logEvent('connect', e.id);
    useStore.getState().logEvent('ask', node.id, { chars: question.length });
    toast('success', fmt(t('chat.dropped'), { n: cited.length }), 6000);
    onLocate(node.id);
  };

  if (!visible) return null;
  const questionOf = (i: number): string => { for (let k = i - 1; k >= 0; k--) if (turns[k].role === 'user') return turns[k].text; return ''; };
  const chip = (id: string, alias: string, key: string) => {
    const n = nodes.find((x) => x.id === id);
    return <button key={key} type="button" className="cite-chip" data-tooltip={n ? nodeLabel(n.data, lang) : undefined} onClick={() => onLocate(id)} onMouseEnter={() => beacon(id)} onMouseLeave={() => beacon(null)} data-cite={id}>{alias}</button>;
  };
  // The answer uses inline node citations; clicking one locates its node.
  // and hovering a mark lights that node on the canvas with the beacon the "continue last thought" button uses
  // (a ripple that shows on cards, plaques and glyphs alike), so the reader sees where a claim rests
  const markId = (e: ReactMouseEvent): string | null => (e.target as HTMLElement).closest?.('mark[data-node-cite]')?.getAttribute('data-node-cite') || null;
  const onAnswerClick = (e: ReactMouseEvent) => { const id = markId(e); if (id) { e.stopPropagation(); onLocate(id); } };
  const beacon = (id: string | null) => useUiStore.getState().setBeaconNodeId(id);
  const onAnswerOver = (e: ReactMouseEvent) => beacon(markId(e));
  const onAnswerOut = () => beacon(null);
  const suggest = (q: string) => { setDraft(q); window.setTimeout(() => { const ta = document.querySelector<HTMLTextAreaElement>('[data-chat-input]'); ta?.focus(); ta?.setSelectionRange(q.length, q.length); }, 0); };
  const SUGGESTIONS: { k: 'Overview' | 'Locate' | 'Grounds' | 'Compare' | 'Progress' }[] = [{ k: 'Overview' }, { k: 'Locate' }, { k: 'Grounds' }, { k: 'Compare' }, { k: 'Progress' }];
  return (
    <div ref={layerRef} id="canvas-question-panel" className="fixed z-[85] w-[440px] flex flex-col rounded-panel border border-line bg-card shadow-lg" style={{ ...panelPosition, maxHeight: 'min(calc(72*var(--ui-vh)), max(0px, calc(calc(100*var(--ui-dvh)) - var(--canvas-tools-top, 82px) - 16px)))' }} data-canvas-chat>
      <div data-chat-heading className="flex items-center gap-2 px-4 py-2.5 border-b border-line shrink-0">
        <MessageCircleQuestion size={15} strokeWidth={1.75} className="text-accent" />
        <span className="text-title font-semibold text-ink flex-1">{t('chat.title')}</span>
        <button type="button" onClick={() => {
          setTurns([]);
          void clearCanvasChat(projectId).catch(() => toast('error', storageError));
        }} disabled={!turns.length || busy} className="text-control text-ink-faint hover:text-ink disabled:opacity-40" data-chat-clear>{t('chat.clear')}</button>
        <button type="button" onClick={onClose} className="text-ink-faint hover:text-ink w-7 h-7 rounded-control flex items-center justify-center hover:bg-wash" aria-label={fmt(t('common.closeNamed'), { name: t('chat.title') })}><X size={15} strokeWidth={1.75} /></button>
      </div>
      <div ref={list} className="flex-1 overflow-y-auto px-4 py-3 space-y-3 text-body" data-chat-turns
        onScroll={event => {
          const el = event.currentTarget;
          followTail.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
        }}>
        {!turns.length && (
          <div className="text-control text-ink-muted space-y-2" data-chat-empty>
            <p>{t('chat.empty')}</p>
            <div className="flex items-center gap-1 flex-wrap text-control">
              <span className="text-ink-faint mr-0.5">{t('chat.sug')}</span>
              {SUGGESTIONS.map(({ k }) => (
                <button key={k} type="button" onClick={() => suggest(t(`chat.sug${k}Q`))}  className="px-2 py-0.5 rounded-tag bg-wash text-ink-muted hover:text-accent hover:bg-accent/10 transition-colors" data-chat-suggest={k.toLowerCase()}>{t(`chat.sug${k}`)}</button>
              ))}
            </div>
          </div>
        )}
        {(live ? [...turns, live] : turns).map((turn, i) => turn.role === 'user' ? (
          <div key={turn.id} className="flex flex-col items-end gap-1" data-chat-turn="user">
            {renderQuestionBubble({ text: turn.text, canvas: true, diagrams: 'render' })}
            {turn.focus && byId.has(turn.focus) && <span className="text-control text-ink-faint">{t('chat.focus')} {chip(turn.focus, byId.get(turn.focus)!, `${turn.id}-f`)}</span>}
          </div>
        ) : (
          <div key={turn.id} className="flex flex-col items-start gap-1" data-chat-turn="assistant" aria-busy={turn === live || undefined}>
            {turn.reasoning && <div className="max-w-[92%]">
              {turn === live && !turn.text
                ? <AnswerProgress data={{ reasoning: turn.reasoning, liveResponseMedia: turn }} compact />
                : <ReasoningDisclosure text={turn.reasoning} figures={turn.reasoningFigures} />}
            </div>}
            {turn.text && <div className="max-w-[92%] bg-wash text-ink rounded-content px-3 py-2 markdown-body text-body break-words" data-cursor="text" onClick={onAnswerClick} onMouseOver={onAnswerOver} onMouseOut={onAnswerOut} data-chat-answer>
              <AnswerMarkdown text={answerForCanvas(turn.text, mapOf(turn), nodes, lang, 'alias')} streaming={turn === live} figures={turn.figures} />
            </div>}
            {turn.error && <div className="max-w-[92%] text-control text-danger bg-danger-wash rounded-content px-3 py-2 break-words">{turn.error}</div>}
            {turn === live && !turn.text && !turn.reasoning && <div className="flex items-center gap-1.5 text-control text-ink-faint" role="status"><Loader2 size={12} className="animate-spin" /> {t('chat.thinking')}</div>}
            {!turn.error && turn !== live && (
              <div className="flex items-center gap-2 text-control text-ink-faint pl-1">
                {turn.model && <span className="font-mono">{turn.model.split('/').pop()}</span>}
                {(!turn.project || turn.project === projectId) && <button type="button" onClick={() => drop(turn, questionOf(i))} className="text-accent hover:underline" data-chat-drop>{t('chat.drop')}</button>}
              </div>
            )}
          </div>
        ))}
      </div>
      <div data-chat-composer className="border-t border-line px-3 py-2 shrink-0 space-y-1.5">
        {/* the five things people ask a canvas (overview, locate, grounds, compare, progress): in the empty
            state they sit under the one-line intro; once a conversation is on, a quiet row above the input */}
        {turns.length > 0 && (
          <div className="flex items-center gap-1 flex-wrap text-control" data-chat-suggestions>
            {SUGGESTIONS.map(({ k }) => (
              <button key={k} type="button" onClick={() => suggest(t(`chat.sug${k}Q`))}  className="px-2 py-0.5 rounded-tag bg-wash text-ink-muted hover:text-accent hover:bg-accent/10 transition-colors" data-chat-suggest={k.toLowerCase()}>{t(`chat.sug${k}`)}</button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1.5 text-control text-ink-faint min-w-0" data-chat-focus>
          {focusNode
            ? <>
              <span className="shrink-0">{t('chat.focus')}</span>
              <button type="button" onClick={() => onLocate(focusNode.id)} className="text-accent truncate min-w-0 hover:underline"
                data-tooltip={focusName} data-tooltip-overflow>{focusName}</button>
              <button type="button" onClick={() => setFocusCleared(true)} className="shrink-0 w-5 h-5 rounded-control hover:bg-wash flex items-center justify-center"
                aria-label={t('chat.clearFocus')}><X size={11} /></button>
            </>
            : <span className="truncate min-w-0"><span className="text-ink-muted">{t('chat.focusAll')}</span> · {t('chat.focusAllHint')}</span>}
        </div>
        <div className="flex items-end gap-1.5">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) { e.preventDefault(); void send(); } }}
            aria-label={t('chat.questionLabel')} placeholder={t('chat.placeholder')}
            rows={1}
            data-editor="body" className="flex-1 resize-none max-h-[120px]"
            onInput={(e) => { const ta = e.currentTarget; ta.style.height = 'auto'; ta.style.height = `${Math.min(120, ta.scrollHeight)}px`; }}
            data-chat-input
          />
          <button type="button" onClick={() => void send()} disabled={!draft.trim() || busy} data-button="primary" data-icon-only
            aria-label={t('chat.send')} aria-keyshortcuts="Enter" data-tooltip={fmt(t('canvas.shortcutHint'), { action: t('chat.send'), shortcut: 'Enter' })}
            data-chat-send><Send size={14} strokeWidth={1.75} /></button>
        </div>
      </div>
    </div>
  );
}
