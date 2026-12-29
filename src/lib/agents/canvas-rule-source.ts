import type { ProjectMeta } from '../../store/projects';
import type { ThoughtData, ThoughtNode } from '../../types';
import type { ContextMessage } from '../api';

/** A matching name alone never activates a copy, import or replacement file. */
export function isRulesNode(project: ProjectMeta | undefined, id: string, data: ThoughtData) {
  if (project?.agentRulesNodeId !== id || data.archived || data.mindMap) return false;
  if (data.stepKind === 'markdown') return !project.agentRulesAttachmentId;
  const file = data.attachments?.[0];
  return data.stepKind === 'file' && !!file && !file.op && !file.opaqueFile
    && file.id === project.agentRulesAttachmentId && /\.md$/i.test(file.name)
    && (!file.treePath || /\.md$/i.test(file.treePath));
}

export function rulesNode(project: ProjectMeta | undefined, nodes: ThoughtNode[]) {
  if (project?.agentRulesNodeId) return nodes.find(n => isRulesNode(project, n.id, n.data));
}

export function rulesBody(project: ProjectMeta | undefined, nodes: ThoughtNode[]) {
  const node = rulesNode(project, nodes);
  return node?.data.stepKind === 'file' ? node.data.attachments[0].content : node?.data.question;
}

/** A wire may already have included the rules as material. Replace just that
 * part, leaving explicit references, other attachments and user text intact. */
export function withCanvasRules(messages: ContextMessage[], rules: string, project?: ProjectMeta): ContextMessage[] {
  if (!rules) return messages;
  const rest = messages.filter(({ canvasSource: source }) => {
    if (source?.layer !== 'material' || source.nodeId !== project?.agentRulesNodeId) return true;
    return project?.agentRulesAttachmentId
      ? source.part !== 'attachment' || source.attachmentId !== project.agentRulesAttachmentId
      : source.part !== 'question';
  });
  return [{ role: 'system', content: rules }, ...rest];
}
