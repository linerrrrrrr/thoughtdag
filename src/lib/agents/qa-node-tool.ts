import type { StoreState } from '../../store/types';
import type { AnswerAssets, Attachment, ThoughtNode } from '../../types';
import { insertAnsweredNode } from '../answered-node';
import { isHtmlFile } from '../html-file';
import { managedDocumentFile, readHtmlImages } from '../managed-document-file';
import { nodeDraftKey } from '../node-draft-key';
import { useUiStore } from '../ui-store';

type Current = () => { state: StoreState; owner: ThoughtNode };
type Material = {
  id: string; revision: string; text: string; displayName?: string;
  file?: { attachmentId: string; path: string };
  manualText?: string;
};
type Answer = {
  answer: string; assets?: AnswerAssets; sourceNumber?: number;
  sourceFormat?: 'markdown' | 'html' | 'edited-text';
  localLinks?: number; omittedImages?: number; omittedLinks?: number;
  check?: () => void;
};

const unavailable = () => new Error('Read an available Markdown material or HTML file with canvas_read_node and supply its current nodeNumber and revision.');
const manualText = (file: Attachment) => file.extractedBy === 'manual' ? file.extractedText ?? '' : undefined;

/** The only sources for a verbatim copy are successful material reads in
 * this turn. Neither text inside a document nor a tool argument grants access. */
export function qaNodeTool(canvasId: string) {
  const reads = new Map<number, Material>();
  const created = new Map<string, { question: string; answer: string; displayName: string; revision: string }>();

  function remember(node: ThoughtNode, revision: string) {
    const { data } = node;
    if (!data.nodeNumber) return;
    const file = data.attachments?.[0];
    if (data.stepKind === 'markdown') {
      reads.set(data.nodeNumber, { id: node.id, revision, text: data.question, displayName: data.displayName ?? '' });
    } else if (data.stepKind === 'file' && file && data.attachments.length === 1 && isHtmlFile(file)
      && file.treePath && file.nodeFileRevision === revision && !file.contentInVault) {
      reads.set(data.nodeNumber, { id: node.id, revision, text: file.content, manualText: manualText(file),
        file: { attachmentId: file.id, path: file.treePath } });
    }
  }

  function source(number: number, revision: string, current: Current) {
    const material = reads.get(number);
    if (!material || revision !== material.revision) throw unavailable();
    const { state, owner } = current();
    const node = state.nodes.find(n => n.id === material.id && n.data.nodeNumber === number);
    if (!node || node.id === owner.id) throw unavailable();
    const { data } = node;
    if (material.file) {
      const file = data.attachments?.[0];
      if (data.stepKind !== 'file' || !file || data.attachments.length !== 1 || !isHtmlFile(file) || file.contentInVault
        || file.id !== material.file.attachmentId || file.treePath !== material.file.path
        || file.nodeFileRevision !== revision || file.content !== material.text || file.isExtracting
        || manualText(file) !== material.manualText) throw unavailable();
      if (useUiStore.getState().drafts[nodeDraftKey('extraction', canvasId, node.id, file.id)] !== undefined) {
        throw new Error('The source has an open text edit. Resolve the draft first.');
      }
    } else {
      if (data.stepKind !== 'markdown' || data.question !== material.text || (data.displayName ?? '') !== material.displayName) throw unavailable();
      if (data.isEditing || useUiStore.getState().drafts[nodeDraftKey('markdown', canvasId, node.id)] !== undefined) {
        throw new Error('The Markdown source has an open edit. Resolve the draft first.');
      }
    }
    return material;
  }

  async function fromMaterial(ref: unknown, current: Current): Promise<Answer> {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref) || Object.keys(ref).length !== 2) throw unavailable();
    const { nodeNumber, revision } = ref as Record<string, unknown>;
    if (typeof nodeNumber !== 'number' || !Number.isSafeInteger(nodeNumber) || typeof revision !== 'string') throw unavailable();
    const material = source(nodeNumber, revision, current);
    const { file, text, id } = material;
    const check = () => {
      if (source(nodeNumber, revision, current) !== material) throw unavailable();
    };
    if (!file) return { answer: text, sourceNumber: nodeNumber, sourceFormat: 'markdown', check };
    // A person may have removed information from the text the agent can
    // see. Never restore those passages from the original, even for a copy.
    const convert = async () => {
      const { extractHtmlAnswer } = await import('../html-material');
      check();
      return extractHtmlAnswer(text, paths => {
        check();
        return readHtmlImages(canvasId, { op: 'treeHtmlImages', nodeId: id, ...file, revision, paths });
      });
    };
    const result = material.manualText === undefined ? await convert() : undefined;
    check();
    // A disk edit can precede the file watcher's next update.
    const live = await managedDocumentFile({ canvasId, nodeId: id, attachmentId: file.attachmentId,
      name: file.path.split('/').at(-1)!, treePath: file.path }, { op: 'read', knownRevision: revision });
    if (!live || live.revision !== revision || live.relativePath !== file.path) throw unavailable();
    if (!result) return { answer: material.manualText ?? '', sourceNumber: nodeNumber, sourceFormat: 'edited-text', check };
    const linkBase = result.localLinks ? live.path.replace(/[\\/][^\\/]+$/, '') : undefined;
    return { answer: result.markdown, sourceNumber: nodeNumber, sourceFormat: 'html', check, localLinks: result.localLinks, omittedImages: result.omittedImages,
      omittedLinks: result.omittedLinks, assets: result.figures.length || linkBase ? { figures: result.figures, linkBase } : undefined };
  }

  /** Read back only our own original pair. A later human edit or generation
   * never becomes a new read grant, even when the node number is unchanged. */
  function read(node: ThoughtNode) {
    const pair = created.get(node.id);
    const data = node.data;
    if (!pair || data.stepKind || data.isLoading || data.question !== pair.question || data.response !== pair.answer
      || data.responses.length !== 1 || data.responseIndex !== 0 || (data.displayName ?? '') !== pair.displayName) return;
    return { nodeNumber: data.nodeNumber, kind: 'qa' as const, ...pair };
  }

  async function insert(args: Record<string, unknown>, current: Current) {
    const { question, answer, answerFrom, displayName } = args;
    if (Object.keys(args).some(key => !['kind', 'question', 'answer', 'answerFrom', 'displayName'].includes(key))
      || typeof question !== 'string' || !question.trim() || question.length > 16384
      || (answer === undefined) === (answerFrom === undefined) || (answer !== undefined && typeof answer !== 'string')) {
      throw new Error('For kind=qa supply question (1–16384 characters) and exactly one of answer or answerFrom. Only displayName is optional.');
    }
    const body: Answer = typeof answer === 'string' ? { answer } : await fromMaterial(answerFrom, current);
    if (!body.answer.trim() || body.answer.length > 262144) throw new Error('The Q&A answer must contain 1–262144 characters. Nothing was inserted.');
    const name = typeof displayName === 'string' ? displayName.replace(/\s+/g, ' ').trim() : '';
    // Validate even after the final await. No draft or source change can
    // slip between this check and the synchronous history operation.
    body.check?.();
    const { state, owner } = current();
    const id = insertAnsweredNode(state, owner.position, { question, answer: body.answer, displayName: name,
      assets: body.assets, sourceNumber: body.sourceNumber });
    const node = current().state.nodes.find(n => n.id === id)!;
    const revision = 'qa-' + node.data.nodeNumber;
    created.set(id, { question, answer: body.answer, displayName: name, revision });
    return { kind: 'qa' as const, nodeNumber: node.data.nodeNumber, revision, displayName: name, question,
      answerLength: body.answer.length, sourceNumber: body.sourceNumber, sourceFormat: body.sourceFormat,
      images: body.assets?.figures.length ?? 0,
      localLinks: body.localLinks ?? 0, omittedImages: body.omittedImages ?? 0, omittedLinks: body.omittedLinks ?? 0 };
  }

  return { remember, read, insert };
}
