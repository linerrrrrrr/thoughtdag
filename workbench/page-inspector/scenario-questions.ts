import type { ApprovalRequest } from '../../src/types';

// The draft, local agent bridge and canvas node use this same question.
export const scenarioQuestions = [
  {nodeId:'approval-confirm',kind:'confirm',title:'确认是否读取',prompt:'请申请读取示例访谈笔记，确认后整理关键发现。'},
  {nodeId:'approval-select',kind:'select',title:'选择观察路线',prompt:'请让我选择一条观察路线，再列出要记录的路段。'},
  {nodeId:'approval-input',kind:'input',title:'输入观察时段',prompt:'请先询问我的观察时段，再安排一次步行采样。'},
  {nodeId:'approval-editor',kind:'editor',title:'补写现场记录',prompt:'请让我补写一段现场记录，再整理成笔记。'},
  {nodeId:'approval-form',kind:'form',title:'填写采样表单',prompt:'请让我填写采样表单，确认路线和天气后汇总计划。'},
] as const satisfies readonly {nodeId:string;kind:NonNullable<ApprovalRequest['kind']>;title:string;prompt:string}[];
