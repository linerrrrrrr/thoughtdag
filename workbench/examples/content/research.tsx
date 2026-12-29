import { useLayoutEffect } from 'react';
import ResearchPanel from '../../../src/components/ResearchPanel';
import { showResearch, useResearch, type ResearchJob } from '../../../src/lib/research/session';
import { useStore } from '../../../src/store';
import { entry, nodeId, paragraph, question } from './fixtures';

const group = '导图探索';
const canvasId = 'walk-survey';

// Show a recorded local round without scheduling any model requests.
function ResearchExample({ recorded = false, paused = false }: { recorded?: boolean; paused?: boolean }) {
  const open = useResearch(state => !!state.panel);
  useLayoutEffect(() => {
    const run = 'example';
    useStore.setState(state => ({ nodes: state.nodes.map(node => node.id !== nodeId ? node : {
      ...node, data: { ...node.data, mindMap: { color: 'blue', body: paragraph,
        research: paused ? { run, round: 1, seat: 'B', verdict: 'hold' }
          : recorded ? { run, round: 1, seat: 'chair', verdict: 'summary' } : undefined } },
    }) }));
    const model = 'example-chat';
    const job: ResearchJob | undefined = recorded ? {
      canvasId, id: nodeId, run, status: paused ? 'paused' : 'stopped', round: paused ? 1 : 2, saved: 1, phase: 'review', pause: paused,
      ...(paused && { pausedIds: [nodeId], followUps: [{ id: nodeId, question: '如何检验绕行距离的影响？', by: 'agent' as const }] }),
      config: { goal: question, models: [model, model], chair: model, rounds: 2, search: false },
      events: [{ phase: 'propose', seat: 'A', done: true, proposal: {
        title: '沿路线记录树荫', claim: paragraph, test: '分时段复测同一条路线。', limitation: '天气会影响停留时间。', sources: [],
      } }],
    } : undefined;
    useResearch.setState({ job });
    showResearch(nodeId);
    return () => useResearch.setState({ panel: undefined, job: undefined });
  }, [recorded, paused]);
  return open ? <ResearchPanel canvasId={canvasId} />
    : <button type="button" data-button="quiet" onClick={() => showResearch(nodeId)}>重新打开</button>;
}

const recorded = () => <ResearchExample recorded />;
const checkpoint = () => <ResearchExample recorded paused />;
export const researchExamples = {
  ResearchPanel: entry('导图多窗口探索', group, '查看探索目标和参与窗口。', ResearchExample),
  ResearchCard: entry('探索卡片', group, '查看选中主题和探索设置。', ResearchExample),
  BranchMark: entry('分支标记', group, '查看分支优先级选项。', ResearchExample),
  ResearchSetup: entry('探索设置', group, '调整目标、窗口数量和轮数。', ResearchExample),
  ResearchProgress: entry('探索进度', group, '对照已保存的轮次和当前进度。', recorded),
  ResearchWindow: entry('探索窗口', group, '展开窗口 A 查看提案及验证方法。', recorded),
  ResearchFollowUp: entry('定向追问', group, '展开暂停的方向，对照已加入的问题与下一轮追问草稿。', checkpoint),
  ResearchRecord: entry('探索记录', group, '展开已保存的记录查看结论。', recorded),
};
