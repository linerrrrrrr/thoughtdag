import { appSettings } from '../../src/lib/disk-storage';
import { scenarioQuestions } from './scenario-questions';

export const scenarioDrafts: Record<string,string> = {
  'question-edit:agent-ready':'请申请读取示例访谈笔记，再整理关键发现。',
  ...Object.fromEntries(scenarioQuestions.map(item=>['question-edit:' + item.nodeId,item.prompt])),
};

export function restoreScenarioDrafts(): Record<string,string> {
  const saved = appSettings.getItem('workbench.scenarioDrafts');
  const drafts: Record<string,string> = saved ? JSON.parse(saved) : {};
  const seeded = appSettings.getItem('workbench.seededQuestionDrafts');
  const known = new Set<string>(seeded ? JSON.parse(seeded) : saved ? ['question-edit:agent-ready'] : []);
  for (const [key,prompt] of Object.entries(scenarioDrafts)) {
    if (!known.has(key) && !(key in drafts)) drafts[key] = prompt;
  }
  appSettings.setItem('workbench.seededQuestionDrafts',JSON.stringify(Object.keys(scenarioDrafts)));
  appSettings.setItem('workbench.scenarioDrafts',JSON.stringify(drafts));
  return drafts;
}
