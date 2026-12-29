import type { AgentActivityEntry, Attachment } from '../../types';
import { getCanvasStore, useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { resolveNodeNumberReferences } from '../node-numbers';
import { hasNativeOfficeSource } from '../office-formats';
import { isNotebook } from '../notebook';
import { isHtmlFile } from '../html-file';
import { fileEditPreview } from '../document-edit-preview';
import { isFileMaterial, openNodeFile, ownsNodeFileEdits, releaseNodeFileEdits } from '../node-files';
import { managedDocumentFile, MissingManagedFileError } from '../managed-document-file';
import { toast } from '../ui-store';

type Target = {
  label: string; canvasId: string; nodeId: string; attachmentId: string; name: string;
  inheritedImage: boolean;
  path: string; pathFromCwd?: string; previewPath: string; revision: string; supportsPreview: boolean;
};
export interface AgentFileContext { note: string; targets: Target[]; office?: boolean }

// An inherited image already supplied inline remains usable if its working
// copy was moved. An explicit file request still requires the actual file.
async function openAgentFile(canvasId: string, nodeId: string, att: Attachment, inheritedImage: boolean) {
  try {
    return await openNodeFile(canvasId, nodeId, att);
  } catch (error) {
    if (!(error instanceof MissingManagedFileError)) throw error;
    const message = (att.treePath || att.name) + ' · ' + error.message;
    if (!inheritedImage) throw new Error(message, { cause: error });
    toast('info', message);
    return undefined;
  }
}

/** References are resolved from the person's current question, never from
 * quoted materials, an agent's output, or an earlier canvas's file paths. */
export async function agentFileContext(nodeId: string | undefined, question: string, attachmentIds: ReadonlySet<string>, includeOwn: boolean, cwd?: string,
  canvasId = useProjects.getState().activeId, inlineImages?: ReadonlySet<string>): Promise<AgentFileContext> {
  const targets: Target[] = [];
  const htmlFiles: string[] = [];
  let office = false;
  if (!nodeId) return { targets, note: '' };
  const store = canvasId && getCanvasStore(canvasId);
  if (!canvasId || !store) throw new DOMException('Canvas unavailable', 'AbortError');
  const { nodes, edges } = store.getState();
  const refs = resolveNodeNumberReferences(question, nodes, edges);
  const explicit = new Set(refs.nodes.map(n => n.id));
  const canvasFolder = cwd?.replaceAll('\\', '/').match(/^(.+)\/\.thoughtdag\/work\/?$/)?.[1];
  const notes = refs.missing.map(n => nodes.some(node => node.data.nodeNumber === n && node.data.mindMap)
    ? `Canvas node #${n} cannot be referenced separately. Only a graph root can be referenced.`
    : `There is no canvas node #${n}. Do not guess a canvas file for this number.`);
  for (const n of nodes) {
    if (n.data.mindMap) continue;
    const attachments = (n.data.attachments ?? []).filter(isFileMaterial);
    if (explicit.has(n.id) && !attachments.length) notes.push(`Canvas node #${n.data.nodeNumber} has no file attachment. Node text: ${JSON.stringify(n.data.question)}`);
    for (const [index, att] of attachments.entries()) {
      if (!explicit.has(n.id) && !attachmentIds.has(att.id) && !(includeOwn && n.id === nodeId && !n.data.excludedAttachmentIds?.includes(att.id))) continue;
      if (hasNativeOfficeSource(att)) {
        office = true;
        notes.push(`Office document #${n.data.nodeNumber} ${JSON.stringify(att.name)}. Inspect with canvas_read_office and submit edits only through canvas_propose_office for user review. If these tools are unavailable, do not write the file.`);
        continue;
      }
      const inheritedImage = n.id !== nodeId && !explicit.has(n.id) && !!inlineImages?.has(att.id) && att.type.startsWith('image/');
      const file = await openAgentFile(canvasId, n.id, att, inheritedImage);
      if (file === undefined) continue;
      if (!file) throw new Error('This local agent host cannot open the canvas file. Update or reconnect the local host.');
      const pathFromCwd = canvasFolder && file.relativePath && file.path.replaceAll('\\', '/') === canvasFolder + '/' + file.relativePath
        ? '../../' + file.relativePath : undefined;
      const label = '#' + n.data.nodeNumber + (attachments.length > 1 ? '/' + (index + 1) : '');
      const html = isHtmlFile(att);
      if (html) {
        htmlFiles.push(label);
        const live = store.getState().nodes.find(node => node.id === n.id)?.data.attachments?.find(item => item.id === att.id);
        if (live?.content?.includes('\uFFFD')) {
          notes.push(`HTML ${label} contains U+FFFD in its decoded source. Check the original bytes and any matching source document before reconstructing damaged text.`);
        }
      }
      targets.push({ label, canvasId, pathFromCwd, inheritedImage,
        nodeId: n.id, attachmentId: att.id, name: att.name, path: file.path, previewPath: file.previewPath, revision: file.revision,
        supportsPreview: !att.opaqueFile && !html && !isNotebook(att) && !att.type.startsWith('image/') && att.type !== 'application/pdf' });
    }
  }
  if (targets.length) notes.push(
    'Canvas file addresses for this turn. Relative paths start from the turn working directory. Save edits at the path for the requested node.',
    ...targets.map(f => `${f.label} ${JSON.stringify(f.name)} → ${JSON.stringify(f.pathFromCwd ?? f.path)}${f.supportsPreview ? ` (previewPath ${JSON.stringify(f.previewPath)}, baseRevision ${f.revision})` : ''}`),
  );
  if (htmlFiles.length) notes.push(
    `HTML ${htmlFiles.join(', ')}: the supplied text is extracted Markdown. Check the native file and, when available, canvas_read_node.htmlPreview for display issues. The original view disables scripts and supports embedded styles, native MathML and local PNG/JPEG/GIF/WebP images beside or below the HTML file. Preserve working relative paths. The text view uses table headers and TeX annotations from MathML.`,
  );
  if (targets.some(t => t.supportsPreview)) notes.push(
    'When rewriting a paragraph in a file with a previewPath, stream its preview before saving: start a separate commentary message with TD-PREVIEW, a space, the exact node label above, a space, and the JSON-quoted original paragraph or unique sentence on the first line. From the next line stream only the replacement text, without a code fence. One message per replacement. Then edit the actual file with your normal tools.',
    'Tools without commentary can optionally write UTF-8 JSON {baseRevision,before,after} at previewPath as text is produced. Preview is transient. The native file save commits all edits including formatting and tables.',
  );
  return { targets, office, note: notes.join('\n') };
}

/** Project only an explicitly addressed editing event and match it to the
 * version handed to this run. Ordinary commentary never becomes document text. */
export function showAgentFilePreview(item: AgentActivityEntry, files: AgentFileContext): boolean {
  // Some native transports announce the commentary phase only at item
  // completion. Its explicit edit header can identify earlier text deltas.
  if ((item.kind !== 'commentary' && item.kind !== 'message') || !item.text?.startsWith('TD-PREVIEW ')) return false;
  const match = /^TD-PREVIEW (#[0-9]+(?:\/[0-9]+)?) ([^\n]+)\r?\n([\s\S]*)$/.exec(item.text);
  if (!match) return true;
  const file = files.targets.find(t => t.supportsPreview && t.label === match[1]);
  if (!file || !ownsNodeFileEdits(file, files) || useProjects.getState().switching || (useProjects.getState().activeId ?? 'default') !== file.canvasId) return true;
  const live = useStore.getState().nodes.find(n => n.id === file.nodeId)?.data.attachments?.find(a => a.id === file.attachmentId);
  if (live?.nodeFileRevision !== file.revision) return true;
  try {
    const before: unknown = JSON.parse(match[2]);
    if (typeof before === 'string' && before) fileEditPreview(file.canvasId, file.nodeId, file.attachmentId, { before, after: match[3] });
  } catch { /* an incomplete header has no corresponding range yet */ }
  return true;
}

export async function finishAgentFileEdits(files: AgentFileContext) {
  const results = await Promise.allSettled(files.targets.map(async f => {
    if (f.supportsPreview && ownsNodeFileEdits(f, files)) {
      fileEditPreview(f.canvasId, f.nodeId, f.attachmentId, null);
      const { canvasId, nodeId, attachmentId } = f;
      const name = f.path.split(/[\\/]/).at(-1)!;
      await managedDocumentFile({ canvasId, nodeId, attachmentId, name }, { op: 'clearPreview', expectedRevision: f.revision });
    }
    const live = getCanvasStore(f.canvasId)?.getState().nodes.find(n => n.id === f.nodeId)?.data.attachments?.find(a => a.id === f.attachmentId);
    if (live) await openAgentFile(f.canvasId, f.nodeId, live, f.inheritedImage);
  }));
  releaseNodeFileEdits(files.targets, files);
  return results.find(r => r.status === 'rejected');
}
