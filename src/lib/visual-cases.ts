import type { ThoughtNode } from '../types';
import type { ReplayCase } from './visual-replay';

// Only visible question/answer pairs and public action labels cross into the
// preview. Do not copy prompt context, command bodies, paths or thread IDs.
export function replayCases(nodes: ThoughtNode[]): ReplayCase[] {
  const cases: ReplayCase[] = [];
  for (const { data } of [...nodes].reverse()) {
    if (data.stepKind || data.archived || data.isLoading) continue;
    const question = data.question?.trim(), answer = data.response?.trim();
    if (!question || !answer || answer.length < 20) continue;
    const model = data.generatedBy?.[data.responseIndex] ?? '';
    const steps = (data.agentActivities?.[data.responseIndex] ?? data.agentActivity ?? [])
      .filter(item => item.kind === 'tool' || item.kind === 'command' || item.kind === 'file')
      .map(item => item.title).filter((title): title is string =>
        !!title && title.length <= 64 && !/[\\/\r\n]/.test(title));
    const source = model.startsWith('api-') ? 'api' : data.importSource ? 'app' :
      model.startsWith('codex/') || steps.length ? 'cli' : 'api';
    cases.push({ question, answer, source, steps: [...new Set(steps)].slice(0, 5) });
    if (cases.length === 24) break;
  }
  return cases;
}

export function fallbackCase(lang: string): ReplayCase {
  return lang === 'zh'
    ? { source: 'cli', question: '从北门到芦苇湾，清晨观鸟该怎么安排？',
        answer: '建议沿东岸慢行，在木桥和芦苇湾各留二十分钟。\n\n**07:00 北门水塘**\n\n先在树荫处停下，记录水面的野鸭。\n\n**07:30 东岸木桥**\n\n从桥边观察水鸟，不要靠近浅滩。\n\n**08:10 芦苇湾**\n\n观鸟台正对浅水区，适合用望远镜观察白鹭。' }
    : { source: 'cli', question: 'When should we stop to watch birds on the east bank?',
        answer: 'Start at the north gate at 7 a.m. and walk along the east bank.\n\n**The footbridge**\n\nStop for twenty minutes to watch ducks near the bank.\n\n**Reed Bay**\n\nUse the viewing platform to see egrets in the shallows without disturbing them.' };
}
