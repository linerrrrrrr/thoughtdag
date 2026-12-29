import { llmCallStream } from './api';
import { backgroundModels } from './background-model';
import { useStore } from '../store';
import { activeSummary, countTokens } from '../utils';
import type { ThoughtNode, ThoughtEdge } from '../types';
import { isStructuralEdge } from './graph';
import { planCondensedCopy } from './condense-copy';
import { canvasLayoutErrorKey, readCanvasLayoutOptions } from './canvas-layout-preferences';
import { toast, useUiStore } from './ui-store';
import { t } from '../i18n';

export interface CondenseSegment {
  nodeIds: string[];
  headQuestion: string;
  saving: number;
  totalTurns: number;
}

const isQaTurn = (n: ThoughtNode): boolean => {
  const d = n.data;
  return !!d.response && !d.stepKind && !d.isLoading;
};

const moveType = (n: ThoughtNode): string | undefined => {
  const d = n.data;
  return d.summaryTypes?.[d.responseIndex] ?? undefined;
};

/** Fidelity rule 1: these turns are landmarks — they never collapse. */
const isLandmark = (n: ThoughtNode): boolean => ['decision', 'pivot'].includes(moveType(n) ?? '');

function turnSaving(n: ThoughtNode): number {
  const d = n.data;
  const full = countTokens(`${d.question}\n${d.response}`);
  const condensed = countTokens(activeSummary(d) ?? d.response.slice(0, 200));
  return Math.max(0, full - condensed);
}

/** Local discovery: maximal single-in/single-out runs of NON-landmark Q/A
    turns, ≥3 long. Instant — no model call. */
export function findCandidateSegments(nodes: ThoughtNode[], edges: ThoughtEdge[]): CondenseSegment[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const structural = edges.filter(isStructuralEdge);
  const out = new Map<string, string[]>();
  const inn = new Map<string, string[]>();
  for (const e of structural) {
    out.set(e.source, [...(out.get(e.source) ?? []), e.target]);
    inn.set(e.target, [...(inn.get(e.target) ?? []), e.source]);
  }
  const single = (m: Map<string, string[]>, id: string) => (m.get(id) ?? []).length === 1;
  // Frontier protection: the last few turns before every leaf are live
  // working context — condensing them would yank the ground from under an
  // ongoing conversation. A structural signal, deliberately NOT an LLM
  // judgment: recency and distance-to-leaf are graph facts.
  const FRONTIER_DEPTH = 3;
  const frontier = new Set<string>();
  for (const n of nodes) {
    if (!isQaTurn(n) || (out.get(n.id) ?? []).length > 0) continue; // leaves only
    let cur: string | undefined = n.id;
    for (let d = 0; d < FRONTIER_DEPTH && cur; d++) {
      frontier.add(cur);
      const parents: string[] = inn.get(cur) ?? [];
      cur = parents.length === 1 ? parents[0] : undefined;
    }
  }
  const collapsible = (n: ThoughtNode) => isQaTurn(n) && !isLandmark(n) && !n.data.archived
    && !frontier.has(n.id) && (inn.get(n.id)?.length ?? 0) <= 1 && (out.get(n.id)?.length ?? 0) <= 1;
  const isRunStart = (id: string): boolean => {
    const parents = inn.get(id) ?? [];
    if (parents.length !== 1) return true;
    const p = byId.get(parents[0]);
    return !p || !collapsible(p) || !single(out, parents[0]);
  };
  const segments: CondenseSegment[] = [];
  for (const n of nodes) {
    if (!collapsible(n) || !isRunStart(n.id)) continue;
    const run: ThoughtNode[] = [n];
    let cur = n.id;
    while (single(out, cur)) {
      const next = byId.get(out.get(cur)![0]);
      if (!next || !collapsible(next) || (inn.get(next.id) ?? []).length !== 1) break;
      run.push(next);
      cur = next.id;
    }
    if (run.length < 3) continue;
    segments.push({
      nodeIds: run.map((x) => x.id),
      headQuestion: run[0].data.question.replace(/\s+/g, ' ').slice(0, 80),
      saving: run.reduce((s, x) => s + turnSaving(x), 0),
      totalTurns: run.length,
    });
  }
  // Early runs first: the older a refinement run, the safer and more
  // valuable its condensation; savings break ties.
  const headTime = (s: CondenseSegment) => {
    const n = byId.get(s.nodeIds[0]);
    return n?.data?.createdAt ?? '';
  };
  segments.sort((a, b) => headTime(a).localeCompare(headTime(b)) || b.saving - a.saving);
  return segments;
}

const DISTILL_PROMPT = {
  zh: `下面是一段连续对话的轮次列表（问题 + 收获句 + 认知动作标签），之前可能附有「前情提要」。写一份「蒸馏稿」：用 markdown 要点列出这段过程确立的、至今仍然有效的决策、结论与约束。不是流水账；被后续轮次推翻的内容不要列；前情提要里已确立的内容不要重复。只输出蒸馏稿正文。`,
  en: `Below is a consecutive run of conversation turns (question + takeaway + cognitive-move tag), possibly preceded by a brief of earlier runs. Write a "distillate": markdown bullets of the decisions, conclusions and constraints established in THIS run that are still in force. No play-by-play; drop anything overturned later; do not repeat what the brief already established. Output only the distillate body.`,
};

const TAG: Record<string, string> = { ruleout: 'RULEOUT', decision: 'DECISION', pivot: 'PIVOT', open: 'OPEN', insight: 'INSIGHT' };

/** One streamed call for one run. `prior` = what earlier runs established
    (keeps the copy-tree coherent, avoids repetition). Idle-based timeout;
    reasoning output counts as liveness. */
async function distillSegment(
  seg: CondenseSegment,
  lang: 'zh' | 'en',
  model?: string,
  onChunk?: (soFar: string) => void,
  prior?: string,
  signal?: AbortSignal,
): Promise<string> {
  const { nodes } = useStore.getState();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const lines = seg.nodeIds.map((id) => {
    const n = byId.get(id);
    if (!n) return null;
    const d = n.data;
    const ty = moveType(n);
    const s = activeSummary(d) ?? d.response.replace(/\s+/g, ' ').slice(0, 160);
    return `- Q: ${(d.question || '').replace(/\s+/g, ' ').slice(0, 90)}\n  ${ty && TAG[ty] ? `[${TAG[ty]}] ` : ''}${s}`;
  }).filter(Boolean).join('\n');
  const user = prior
    ? `[${lang === 'zh' ? '前情提要' : 'Brief of earlier runs'}]\n${prior}\n\n[${lang === 'zh' ? '本段轮次' : 'This run'}]\n${lines}`
    : lines;

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let rejectIdle: ((e: Error) => void) | undefined;
  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => rejectIdle?.(new Error(lang === 'zh' ? '蒸馏停滞（3 分钟无输出），换个更快的模型试试' : 'distill stalled (3 min without output) — try a faster model')), 180_000);
  };
  const idleGate = new Promise<never>((_, reject) => { rejectIdle = reject; });
  armIdle();
  try {
    const raw = await Promise.race([
      llmCallStream(
        [
          { role: 'system', content: DISTILL_PROMPT[lang] },
          { role: 'user', content: user },
        ],
        (_chunk, fullSoFar) => { armIdle(); onChunk?.(fullSoFar); },
        signal, undefined,
        // reasoning chunks count as liveness — thinking models are silent
        // on content for a long first stretch
        { onReasoning: () => armIdle() },
        undefined, model,
      ),
      idleGate,
    ]);
    if (!raw.trim()) throw new Error(t('node.emptyResponse'));
    return raw.trim().slice(0, 6000);
  } finally {
    clearTimeout(idleTimer);
  }
}

/** Commit a complete copy as one undoable change. While layout runs, only
 * the temporary job knows which canvas and input turns it belongs to. */
export async function buildCondensedCopy(
  segments: CondenseSegment[], answers: string[], lang: 'zh' | 'en', signal?: AbortSignal,
) {
  const { nodes, edges } = useStore.getState();
  if (answers.length !== segments.length || answers.some(answer => !answer.trim())) throw new Error(t('node.emptyResponse'));
  const runs = segments.map(({ nodeIds }, i) => ({ nodeIds, answer: answers[i] }));
  const copy = await planCondensedCopy(nodes, edges, runs, lang, readCanvasLayoutOptions([]));
  signal?.throwIfAborted();
  const state = useStore.getState();
  if (!copy || nodes.length !== state.nodes.length || nodes.some((n, i) => state.nodes[i].id !== n.id)
    || edges.length !== state.edges.length || edges.some((e, i) => e.id !== state.edges[i].id)) {
    throw new Error(t('condense.changed'));
  }
  if (copy.error) throw new Error(t(canvasLayoutErrorKey(copy.error)));
  state.pushHistory();
  useStore.setState({ nodes: [...state.nodes, ...copy.nodes], edges: [...state.edges, ...copy.edges] });
  useStore.getState().pushHistory();
  return copy.nodes.map(node => node.id);
}

// Closing the window hides progress. Explicit cancellation and switching
// canvases invalidate both streaming and pending layout results.
let active: AbortController | undefined;

export function cancelCondenseRun(): void {
  active?.abort();
  active = undefined;
  const ui = useUiStore.getState();
  ui.setCondenseHighlightIds([]);
  ui.setCondenseRun({ status: 'idle', current: 0, total: 0, streaming: '', error: undefined, originalIds: [], resultIds: [] });

}

export async function startCondenseRun(picked: CondenseSegment[], lang: 'zh' | 'en', model?: string): Promise<void> {
  if (!picked.length || active) return;
  const controller = new AbortController();
  active = controller;
  const { signal } = controller;
  const ui = useUiStore.getState();
  const originalIds = useStore.getState().nodes.map((n) => n.id);
  ui.setCondenseHighlightIds([]);
  ui.setCondenseRun({ status: 'building', current: 0, total: picked.length, streaming: '', error: undefined, originalIds, resultIds: [] });
  try {
    const [writer] = await backgroundModels([model]);
    if (signal.aborted) return;
    if (!writer) throw new Error(t('condense.noApiModel'));
    const distillates: string[] = [];
    let brief = '';
    for (let i = 0; i < picked.length; i++) {
      if (signal.aborted) return;
      useUiStore.getState().setCondenseRun({ current: i + 1, streaming: '' });
      const d = await distillSegment(picked[i], lang, writer,
        (soFar) => { if (!signal.aborted) useUiStore.getState().setCondenseRun({ streaming: soFar }); },
        brief || undefined, signal);
      if (signal.aborted) return;
      distillates.push(d);
      brief = `${brief}\n${d}`.slice(-1500);
    }
    const resultIds = await buildCondensedCopy(picked, distillates, lang, signal);
    if (signal.aborted) return;
    useUiStore.getState().setCondenseRun({ status: 'done', streaming: '', resultIds });
    toast('success', t('condense.copyReady'), 8000);
  } catch (err) {
    if (signal.aborted) return;
    useUiStore.getState().setCondenseRun({ status: 'error', streaming: '', originalIds: [], resultIds: [],
      error: err instanceof Error ? err.message : String(err) });
  } finally {
    if (active === controller) {
      controller.abort();
      active = undefined;
    }
  }
}
