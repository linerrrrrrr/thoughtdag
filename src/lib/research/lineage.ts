import type { ThoughtNode, ThoughtEdge } from '../../types.ts';
import { mindMapBranchIds, mindMapIndex } from '../mind-map-layout.ts';
import type { Assignment, Direction, RoundResult, Votes } from './round.ts';

type Graph = { nodes: ThoughtNode[]; edges: ThoughtEdge[] };
export interface Frontier { id: string; question?: string; background?: string; followUp?: string }
export interface Plan {
  assignments: Assignment[];
  priority: string[];
  subjects: string[];
  waiting: Frontier[];
}

function excerpt(node: ThoughtNode) {
  const topic = node.data.mindMap;
  let text = topic?.body;
  // Attribution stays visible in the saved report. Do not put the
  // previous connection name back into a fresh participant's input.
  if (text && topic?.research) {
    const { seat, round } = topic.research;
    const start = text.lastIndexOf('\n\n');
    const footer = text.slice(start + 2);
    if (start >= 0 && Object.values(words).some(w => {
      const label = seat === 'chair' ? w.summary : seat;
      return footer.startsWith(w.round.replace('@', String(round)) + ' · ' + label + ' · ');
    })) text = text.slice(0, start);
  }
  if (!text || text.length <= 6000) return text || undefined;
  return text.slice(0, 4500) + '\n[…]\n' + text.slice(-1400);
}

/** The seed grants access only to its own saved text. Marked descendants
 * are delegated individually, never sent as a dump of the surrounding map. */
export function researchPlan(graph: Graph, seedId: string, count: number, frontier?: Frontier[], branchLimit = 0): Plan {
  const { children } = mindMapIndex(graph.edges);
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const scheduled = new Map(frontier?.map(item => [item.id, item]));
  const available = new Set<string>();
  const priority: string[] = [];
  const queue = new Set([seedId]);
  for (const id of queue) {
    const node = byId.get(id);
    const topic = node?.data.mindMap;
    if (!topic || node?.data.archived || topic.researchMark === 'park') continue;
    available.add(id);
    if ((topic.researchMark || scheduled.get(id)?.followUp) && (!frontier || scheduled.has(id))) priority.push(id);
    for (const child of children.get(id) ?? []) queue.add(child);
  }

  // Use existing branches only by explicit choice. Queue those visible in
  // the approved plan before automated follow-ups. Never add a new sibling
  // from outside that set to an ongoing discussion.
  const branches = branchLimit ? (children.get(seedId) ?? []).filter(id => available.has(id)
    && byId.get(id)?.data.mindMap?.research?.seat !== 'chair').slice(0, branchLimit) : [];
  const candidates: Frontier[] = frontier?.filter(item => available.has(item.id))
    ?? (branches.length ? branches : available.has(seedId) ? [seedId] : []).map(id => ({ id }));
  const subjects = priority.length ? priority : candidates.map(item => item.id);
  const assignments: Assignment[] = [];
  for (let i = 0; subjects.length && i < count; i++) {
    const id = subjects[i % subjects.length];
    const node = byId.get(id)!;
    const item = scheduled.get(id);
    assignments.push({ parentId: id, topic: node.data.question, question: item?.followUp ?? item?.question,
      background: item?.background ?? excerpt(node),
      verify: node.data.mindMap?.researchMark === 'verify' });
  }
  const used = new Set(assignments.map(item => item.parentId));
  const waiting = !frontier && priority.length ? [] : candidates.filter(item => !used.has(item.id));
  return { assignments, subjects, priority, waiting };
}

/** Narrow revision for in-flight work. Panning, folding, formatting and
 * unrelated workspace edits must not cost an entire round of model calls. */
export function watchTopics(graph: Graph, ids: string[]) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const { parent } = mindMapIndex(graph.edges);
  const assigned = new Set(ids);
  const tree = new Set(ids);
  for (const id of tree) {
    const ancestor = parent.get(id);
    if (ancestor) tree.add(ancestor);
  }
  const snapshot = [...tree].map(id => {
    const node = byId.get(id);
    return { id, title: node?.data.question, parent: parent.get(id), body: node?.data.mindMap?.body };
  });
  return (live: Graph) => {
    const lookup = new Map(live.nodes.map(node => [node.id, node]));
    const { parent } = mindMapIndex(live.edges);
    return snapshot.every(item => {
      const node = lookup.get(item.id);
      return node?.data.mindMap && !node.data.archived && parent.get(item.id) === item.parent
        && (!assigned.has(item.id) || (node.data.question === item.title && node.data.mindMap.body === item.body));
    });
  };
}

export function nextFrontier(graph: Graph, seedId: string, directions: Direction[], ids: string[],
  questions?: ReadonlyMap<string, string>): Frontier[] {
  const members = mindMapBranchIds(graph.edges, seedId);
  const selected: Frontier[] = [], normal: Frontier[] = [];
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  directions.forEach((direction, i) => {
    const id = ids[i];
    const node = byId.get(id);
    const mark = node?.data.mindMap?.researchMark;
    if (!members.has(id) || !node?.data.mindMap || node.data.archived || mark === 'park') return;
    const item = { id, question: direction.response.next, followUp: questions?.get(id),
      background: JSON.stringify({ claim: direction.response.revision, reason: direction.decision.reason,
        limitation: direction.proposal.limitation, test: direction.proposal.test, sources: direction.proposal.sources }) };
    if (mark || item.followUp) selected.push(item);
    else if (direction.decision.verdict === 'advance') normal.push(item);
  });
  return selected.length ? selected : normal;
}

const words = {
  zh: {
    round: '第 @ 轮', goal: '研究问题', followUp: '定向追问', proposal: '提案', test: '如何检验', limitation: '局限', sources: '检索来源',
    none: '本次没有可核对的检索来源，结论仍需验证。', review: '交叉评议', reply: '作者回应',
    revision: '修订判断', next: '下一步', consensus: '共识', disagreement: '分歧与待验证问题',
    support: '赞同', challenge: '反驳', uncertain: '存疑', advance: '深入', hold: '待证', drop: '搁置', summary: '综合',
  },
  en: {
    round: 'Round @', goal: 'Research question', followUp: 'Follow-up', proposal: 'Proposal', test: 'Test', limitation: 'Limitation', sources: 'Search sources',
    none: 'No traceable search sources in this turn. The claim still needs testing.', review: 'Peer review', reply: 'Author reply',
    revision: 'Revised position', next: 'Next question', consensus: 'Common ground', disagreement: 'Disagreements and open questions',
    support: 'Support', challenge: 'Challenge', uncertain: 'Uncertain', advance: 'Pursue', hold: 'Open', drop: 'Park', summary: 'Synthesis',
  },
};

// Model prose is plain text. Only the trusted renderer introduces Markdown
// links, with previously validated search URLs as their destination.
export function literal(value: string) {
  return value.replace(/\s+/g, ' ').trim().replace(/[\\`*_{}[\]<>()#|~$!]/g, '\\$&')
    .replace(/\b(https?|file):\/\//gi, '$1\\://');
}

export function roundTopics(result: RoundResult, seedId: string, run: string, round: number, lang: 'zh' | 'en',
  goal?: string, questions?: ReadonlyMap<string, string>) {
  const w = words[lang];
  const stamp = w.round.replace('@', String(round));
  const heading = (label: string, text: string) => '**' + label + '**　' + literal(text);
  const notes = result.directions.map(({ seat, model, parentId, proposal, reviews, response, decision }) => {
    const sources = proposal.sources.map((source, i) => {
      const url = source.url!.replace(/\(/g, '%28').replace(/\)/g, '%29');
      return `${i + 1}. [${literal(source.title)}](<${url}>)`;
    });
    const question = questions?.get(parentId);
    const body = [
      ...(question ? [heading(w.followUp, question)] : []),
      heading(w.revision, response.revision), heading(w[decision.verdict], decision.reason),
      heading(w.next, response.next), '### ' + w.proposal, literal(proposal.claim),
      heading(w.test, proposal.test), heading(w.limitation, proposal.limitation),
      '### ' + w.review, ...reviews.map(entry => heading(entry.reviewer + ' · ' + w[entry.stance], entry.reason)),
      heading(w.reply, response.reply), '### ' + w.sources, sources.join('\n') || w.none,
      [stamp, seat, literal(model)].join(' · '),
    ].join('\n\n');
    const votes: Votes = {};
    for (const review of reviews) votes[review.reviewer] = review.stance;
    return { action: 'add' as const, parent: parentId, title: proposal.title, body,
      research: { run, round, seat, verdict: decision.verdict, votes } };
  });
  const { conclusion } = result;
  const summary = {
    action: 'add' as const, parent: seedId, title: conclusion.title,
    research: { run, round, seat: 'chair' as const, verdict: 'summary' as const },
    body: [...(goal ? [heading(w.goal, goal)] : []),
      heading(w.consensus, conclusion.consensus), heading(w.disagreement, conclusion.disagreement),
      ...result.directions.map(direction => heading(direction.seat + ' · ' + w[direction.decision.verdict],
        direction.proposal.title + ' — ' + direction.decision.reason)),
      [stamp, w.summary, literal(result.chair)].join(' · ')].join('\n\n'),
  };
  return [...notes, summary];
}

export function researchHistory(graph: Graph, id: string) {
  const members = mindMapBranchIds(graph.edges, id);
  return graph.nodes.filter(node => members.has(node.id) && node.data.mindMap?.research && !node.data.archived);
}

export type RoundCheckpoint = {
  directions: Direction[];
  ids: string[];
  waiting: Frontier[];
};
