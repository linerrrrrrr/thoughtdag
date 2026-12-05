import { appSettings } from '../../src/lib/disk-storage';
import { nodeDraftKey } from '../../src/lib/node-draft-key';
import { scenarioQuestions } from './scenario-questions';
import { galleryProjectId } from './scenario-projects';

const questions = [{ nodeId: 'agent-ready', prompt: '请申请读取示例访谈笔记，再整理关键发现。' }, ...scenarioQuestions];
const keyFor = (id: string) => nodeDraftKey('question-edit', galleryProjectId, id);
export const scenarioDrafts: Record<string, string> = Object.fromEntries(questions.map(({ nodeId, prompt }) => [keyFor(nodeId), prompt]));

export function restoreScenarioDrafts(): Record<string,string> {
  const saved = appSettings.getItem('workbench.scenarioDrafts');
  const drafts: Record<string,string> = saved ? JSON.parse(saved) : {};
  const seeded = appSettings.getItem('workbench.seededQuestionDrafts');
  const known = new Set<string>(seeded ? JSON.parse(seeded) : saved ? ['question-edit:agent-ready'] : []);
  for (const { nodeId, prompt } of questions) {
    const key = keyFor(nodeId);
    const old = `question-edit:${nodeId}`;
    if (old in drafts) {
      drafts[key] ??= drafts[old];
      delete drafts[old];
    }
    if (!known.has(key) && !known.has(old) && !(key in drafts)) drafts[key] = prompt;
  }
  appSettings.setItem('workbench.seededQuestionDrafts',JSON.stringify(Object.keys(scenarioDrafts)));
  appSettings.setItem('workbench.scenarioDrafts',JSON.stringify(drafts));
  return drafts;
}
