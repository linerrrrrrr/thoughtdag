import type { Attachment, ThoughtData } from '../../types';
import { getNodeNameSource } from '../node-display-name';
import { markdownChapterMarks } from '../ruler-chapters';
import { structureRevision, type Section, type Structure } from './model';

/** A node's own text has no attachment ID. Keep the two Markdown parsers independent:
 * an unclosed fence in the prompt must never consume the answer's headings. */
export function hasNodeText(data: ThoughtData) {
  return (!data.stepKind || data.stepKind === 'markdown' || data.stepKind === 'link')
    && !!(data.question?.trim() || (!data.stepKind && data.response?.trim()));
}

const copies = new WeakMap<ThoughtData, Attachment>();
export function conversationFile(data: ThoughtData): Attachment {
  const cached = copies.get(data);
  if (cached) return cached;
  const question = data.question ?? '', answer = data.stepKind ? '' : data.response ?? '';
  const content = question + (question && answer ? '\n\n' : '') + answer;
  const file: Attachment = {
    id: '', name: getNodeNameSource(data, '') || answer.trim().split(/\r?\n/, 1)[0],
    type: 'text/markdown', content, size: content.length, nodeFileRevision: 'question:' + question.length,
  };
  const revision = structureRevision(file);
  const sections = data.conversationStructure?.[revision];
  if (Array.isArray(sections)) file.readingStructure = { version: 1, revision, body: content, sections };
  copies.set(data, file);
  return file;
}

export function structureSource(data: ThoughtData | undefined, fileId: string) {
  if (!data) return;
  if (fileId) return data.attachments?.find(item => item.id === fileId);
  return hasNodeText(data) ? conversationFile(data) : undefined;
}

export function conversationOffsets(file: Attachment) {
  const questionEnd = Number(file.nodeFileRevision?.slice('question:'.length)) || 0;
  return { questionEnd, answerStart: questionEnd && questionEnd < file.content.length ? questionEnd + 2 : questionEnd };
}

export function readConversation(file: Attachment): Structure {
  const body = file.content, { questionEnd, answerStart } = conversationOffsets(file);
  const sections: Section[] = [];
  for (const turn of ['question', 'response'] as const) {
    const start = turn === 'question' ? 0 : answerStart;
    const source = turn === 'question' ? body.slice(0, questionEnd) : body.slice(answerStart);
    for (const mark of markdownChapterMarks(source, turn)) {
      const chapter = mark.chapter!;
      // A parent in the question never owns the answer, even when its first heading is deeper.
      sections.push({ id: mark.id, source: 'file', title: mark.text, depth: chapter.depth,
        start: start + chapter.start, end: start + chapter.end });
    }
  }
  return { version: 1, revision: structureRevision(file), body, sections };
}

/** Apply boundaries to the exact revision used to build the index. Content and attachments are untouched. */
export function withConversationStructure(data: ThoughtData, index: Structure): ThoughtData {
  const file = conversationFile(data);
  if (structureRevision(file) !== index.revision || file.content !== index.body) return data;
  return { ...data, conversationStructure: { ...data.conversationStructure, [index.revision]: index.sections } };
}
