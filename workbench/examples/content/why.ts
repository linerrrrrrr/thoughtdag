import type { WhyBridge } from '../../../src/lib/why-bridge';

const at = '2025-06-01T10:00:00.000Z';
const question = '如何记录遮荫与停留时间？';
const answer = '在同一时段对两条路线各做一次步行观察。';
const hit: WhyFindHit = { kind: 'turn', runner: 'thoughtdag', session: 'walk-previous', title: '步行观察记录',
  cwd: '街区研究', file: '步行观察', turn: 1, at, where: 'A', snippet: answer, open: '' };
let topics: WhyTopic[] = [{ id: 'walking', name: '步行观察', description: '路线、遮荫与停留时间' }];
const label: WhyLabelStatus = { running: false, done: 1, total: 1, labeled: 1, errors: 0, startedAt: at, finishedAt: at, lastError: null, stopRequested: false };
const dossiers = new Map<string, WhyDossier>();
function dossier(id: string): WhyDossier {
  return dossiers.get(id) ?? { topicId: id, sections: { what: [{ text: answer, src: [] }], decisions: [], now: [], open: [] },
    sources: {}, covered: [], pending: [], changelog: [], builtAt: at, updatedAt: at };
}
dossiers.set('walking', dossier('walking'));

const bridge: WhyBridge = {
  find: async phrase => {
    const hits = (question + answer + hit.title).includes(phrase) ? [hit] : [];
    return { phrase, turns: hits.length, sessions: hits.length, hits };
  },
  turns: async ({ limit } = {}) => ({ total: 1, turns: limit === 0 ? [] : [{ ...hit, q: question, a: answer }] }),
  recall: async () => ({ ...hit, at, question, response: answer, tools: [] }),
  memories: async () => [{ id: 'field-memory', runner: 'thoughtdag', file: '步行观察.md', title: '步行观察', cwd: hit.cwd, entries: 1, mtime: Date.parse(at), headings: ['采样方法'] }],
  suggest: async term => ({ term, known: 1, suggestions: [{ term: '遮荫', count: 1, distance: 1 }] }),
  topics: async () => ({ topics: topics.map(topic => ({ ...topic, count: 1 })), turns: 1, labeled: 1, status: label }),
  setTopics: async updates => (topics = updates.map((topic, i) => ({ id: topic.id ?? 'topic-' + i, name: topic.name, description: topic.description ?? '' }))),
  labelStart: async () => label, labelStop: async () => label,
  byTopic: async ids => ({ hits: ids.includes('walking') ? [{ ...hit, topics: { walking: 1 } }] : [], total: ids.includes('walking') ? 1 : 0 }),
  sample: async () => [question],
  dossiers: async () => [...dossiers.values()].map(doc => ({ topicId: doc.topicId, name: topics.find(t => t.id === doc.topicId)?.name ?? doc.topicId,
    built: true, builtAt: doc.builtAt, updatedAt: doc.updatedAt, lead: doc.sections.what[0]?.text ?? '', sentences: 1,
    covered: doc.covered.length, pending: doc.pending.length, newTurns: 0, labeled: 1 })),
  dossier: async id => dossiers.get(id) ?? null,
  setDossier: async (id, patch) => { const next = { ...dossier(id), ...patch }; dossiers.set(id, next); return next; },
  deleteDossier: async id => { dossiers.delete(id); },
  dossierPending: async (id, item) => {
    const previous = dossier(id);
    const next = { ...previous, pending: [...previous.pending, { ...item, id: crypto.randomUUID(), at }] };
    dossiers.set(id, next); return next;
  },
  dossierNewTurns: async () => ({ hits: [], excerpts: [], total: 0 }),
};
export const whyBridge = (): WhyBridge => bridge;
export const hasWhy = () => true;
