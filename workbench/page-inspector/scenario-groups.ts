import { scenarioQuestions } from './scenario-questions';

function group(id: string, title: string, nodeIds: string[]) {
  return { id, title, frameId: 'scenario-frame-' + id, anchorId: nodeIds[0], nodeIds };
}

// IDs point to editable product objects. This lightweight index is also used
// by the outer inspector, which never loads the product or its document assets.
export const scenarioGroups = [
  group('conversation', '对话分支与汇合', ['survey-question', 'branch-river', 'branch-market', 'merge-routes']),
  group('material', 'Markdown 节点、网页与素材入口', ['note-field', 'link-snapshot', 'material-consumer', 'note-empty', 'link-failed', 'file-empty']),
  group('documents', '文档阅读与摘录', ['file-pdf', 'pdf-anchor', 'digest-notes', 'file-docx', 'file-notebook', 'clip-quote', 'file-image', 'file-html', 'file-text']),
  group('lifecycle', '提问、版本与恢复', ['question-blank', 'question-failed', 'answer-versions', 'question-reasoning', 'answer-archived', 'question-api']),
  group('agent', 'Agent 会话与工具记录', ['agent-record', 'agent-retry', 'agent-import', 'agent-child', 'recall-quote', 'agent-ready']),
  group('presentation', '节点详略与结论', ['detail-summary', 'detail-compact', 'detail-full', 'detail-collapsed', 'detail-auto', 'detail-long']),
  group('workflow', '人工与机器步骤', ['operator-complete', 'step-compare', 'step-check', 'step-conclude']),
  group('provenance', '上下文、引用与修订', ['source-first', 'source-second', 'context-stale', 'context-reincluded', 'context-pruned', 'context-distilled']),
  group('approvals', 'Agent 提问与授权', [...scenarioQuestions.map(item => item.nodeId), 'approval-history']),
];
