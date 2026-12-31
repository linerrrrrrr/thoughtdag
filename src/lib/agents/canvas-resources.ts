import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import { generateId } from '../../utils';
import { fileTreeChanged } from '../canvas-files';
import { hasCanvasFileHost, validCanvasPath } from '../canvas-file-layout';
import { canvasFiles } from '../managed-document-file';
import { createBlankOffice, fetchLinkIntoNode, spawnContentNode } from '../content';
import { isToolStep } from '../turn-insight';
import { pendingOfficeSessions } from '../office-document-session';
import { isPdfDocumentSaving } from '../pdf-document-cache';
import { fail, requireValue, page, ui, type Action, type Context } from './canvas-operations';

function saving(c: Context, nodeId: string, attachmentId: string) {
  return isPdfDocumentSaving(c.canvasId,nodeId,attachmentId) || pendingOfficeSessions().some(s =>
    s.projectId === c.canvasId && s.nodeId === nodeId && s.attachment.id === attachmentId);
}

async function files(c: Context, input: unknown) {
  const { mode, path = '', destination, name, offset } = actions.canvas_files.schema.parse(input);
  if (!hasCanvasFileHost()) fail('File service unavailable.');
  if ((path || !['list','mkdir'].includes(mode)) && !validCanvasPath(path)) fail('Use a relative canvas path.');
  if ((mode === 'mkdir' || mode === 'rename') !== !!name || name && (!validCanvasPath(name) || name.includes('/'))) fail('Check file name.');
  if ((mode === 'move' || mode === 'copy') !== (destination !== undefined) || destination && !validCanvasPath(destination)) fail('Check destination directory.');
  if (!c.permissions.has('files')) {
    await c.approve(ui('允许本轮助手查看当前画布文件夹的相对路径与文件信息。不会读取文件正文。','Allow this turn to list relative paths and metadata in this canvas folder. Excludes file contents.'));
    c.permissions.add('files');
  }
  const snapshot = await canvasFiles(c.canvasId,{ op: 'treeList', folders: path && mode === 'list' ? [path] : [] });
  c.checkCurrent();
  if (!('entries' in snapshot)) fail('File listing unavailable.');
  if (mode === 'list') {
    return page(snapshot.entries.filter(e => e.path.slice(0, Math.max(0,e.path.lastIndexOf('/'))) === path)
      .map(e => ({ path: e.path, folder: e.folder })),offset);
  }
  const info = mode === 'mkdir' ? undefined : await canvasFiles(c.canvasId,{ op: 'treeInfo', path, details: true });
  const linked = snapshot.bindings.filter(b => !b.missing && (b.path === path || b.path.startsWith(path + '/')));
  const importing = mode === 'import' ? (await import('../export')).importCanvasWorkspaceCopy : undefined;
  if (importing && !/\.(thoughtdag|paradigm)\.json$/i.test(path)) fail('Expected a native canvas or paradigm backup.');
  const review = (importing ? ui('把此工程副本导入为新画布。', 'Import this project copy as a new canvas.')
    : ui('修改画布文件夹。画布撤销无法恢复文件。关联数量 ', 'Change the canvas folder. Canvas undo does not restore files. Linked items ') + linked.length)
    + '\n' + mode + ' ' + JSON.stringify({ path, name, destination });
  return c.plan([], { mode, path, name, destination, linked: linked.length }, async () => {
    if (info) {
      const now = await canvasFiles(c.canvasId,{ op: 'treeInfo', path, details: true });
      c.checkCurrent();
      if (info.stamp !== now.stamp || info.identity !== now.identity || linked.some(b => saving(c,b.nodeId,b.attachmentId))) fail('File changed or in use.');
    }
    if (importing) {
      await importing(c.canvasId,path);
      return { requested: 'import' };
    }
    const result = await canvasFiles(c.canvasId,mode === 'mkdir' ? { op: 'treeMkdir', parent: path, name: name! }
      : mode === 'delete' ? { op: 'treeDelete', path, expectedStamp: info!.stamp }
      : mode === 'rename' ? { op: 'treeRename', path, name: name!, expectedIdentity: info!.identity }
      : { op: mode === 'copy' ? 'treeCopy' : 'treeMove', source: path, destination: destination!, expectedIdentity: info!.identity });
    fileTreeChanged();
    return { mode, path: 'path' in result ? result.path : path };
  }, { review, deletion: mode === 'delete', check: () => !linked.some(b => saving(c,b.nodeId,b.attachmentId)) });
}

function attachments(c: Context, input: unknown) {
  const { mode, index, nodeNumber, destination, offset } = actions.canvas_attachments.schema.parse(input);
  const node = c.resolve(nodeNumber), d = node.data;
  const items = [...(d.attachments ?? []).map(attachment => ({ attachment, sourceNodeId: node.id, excludedByAncestor: false })),
    ...c.state.getInheritedAttachments(node.id).filter(item => {
      const source = c.byId.get(item.sourceNodeId);
      return source && c.visible(source);
    })];
  const rows = items.map(({ attachment, sourceNodeId, excludedByAncestor },i) => {
    const source = c.byId.get(sourceNodeId)!;
    return { index: i + 1, source: c.ref(source), inherited: source !== node, kind: isToolStep(attachment) ? 'tool' : 'file',
      name: c.text.has(sourceNodeId) ? attachment.name.slice(0,120) : undefined, size: attachment.size,
      excluded: d.excludedAttachmentIds.includes(attachment.id) || (excludedByAncestor && !d.includedAttachmentIds.includes(attachment.id)),
      renderMode: attachment.renderMode ?? 'full' };
  });
  if (mode === 'list') return page(rows,offset);
  if (mode === 'forwardTools' || mode === 'hideTools') {
    if (!d.attachments?.some(isToolStep)) fail('No tool attachments.');
    return c.plan([node],{ mode }, live => live.setToolRecordForwarded(node.id,mode === 'forwardTools'),
      { review: ui('调整下游能否读取此节点全部工具记录。', 'Change downstream access to all tool records on this node.') + '\n' + mode });
  }
  const i = requireValue(index,'attachment index') - 1;
  const item = requireValue(items[i],'attachment');
  const { attachment: file, sourceNodeId, excludedByAncestor } = item;
  if (isToolStep(file)) fail('Use the tool record action.');
  const source = c.byId.get(sourceNodeId)!;
  if (source !== node && !['exclude','include'].includes(mode)) fail('Manage the file on the source node.');
  if (mode === 'remove' && d.stepKind === 'file') fail('Remove the file node instead of detaching its original.');
  if ((mode === 'copy') !== !!destination) fail('Only copy needs a destination node.');
  const dest = destination && c.resolve(destination);
  if (dest && (dest === node || dest.data.stepKind)) fail('Copy to another dialogue node.');
  const targets = [...new Set([node,source,...(dest ? [dest] : [])])];
  if ((mode === 'exclude' || mode === 'include') && rows[i].excluded === (mode === 'exclude')) return { changed: false };
  const review = ui('更改附件可能影响下游内容。','Attachment changes can affect downstream context.') + '\n' + mode + ' · ' + file.name
    + '\n#' + c.ref(source) + (dest ? ' → #' + c.ref(dest) : '');
  return c.plan(targets, { mode, index, destination }, live => {
    if (mode === 'copy' && dest) {
      const id = generateId();
      live.addAttachment(dest.id, { ...file, id, treePath: undefined, officeFileId: undefined, officeNodeId: undefined,
        nodeFileRevision: undefined, contentVaultId: file.contentInVault ? file.contentVaultId ?? file.id : undefined });
      if (!c.checkCurrent().nodes.find(n => n.id === dest.id)?.data.attachments?.some(a => a.id === id)) fail('File duplicate or unavailable.');
    } else if (mode === 'remove') live.removeAttachment(node.id,file.id);
    else if (mode === 'exclude' || mode === 'include') live.toggleExcludeAttachment(node.id,file.id,excludedByAncestor);
    else if (mode === 'full' || mode === 'text-only') {
      live.pushHistory();
      live.setAttachmentRenderMode(node.id,file.id,mode);
      live.pushHistory();
    }
  }, { review, deletion: mode === 'remove', check: () => !saving(c,source.id,file.id)
    && (source === node || c.checkCurrent().getInheritedAttachments(node.id).some(item =>
      item.sourceNodeId === source.id && item.attachment.id === file.id && item.excludedByAncestor === excludedByAncestor)) });
}

export async function resourceAction(name: Action, input: unknown, c: Context): Promise<object> {
  if (name === 'canvas_files') return files(c,input);
  if (name === 'canvas_attachments') return attachments(c,input);
  if (name !== 'canvas_material') fail('Unknown resource action.');
  const args = actions[name].schema.parse(input);
  const { kind, nodeNumber } = args;
  if ((kind === 'refresh') !== !!nodeNumber || (kind === 'link') !== !!args.url) fail('Check link arguments.');
  const target = nodeNumber ? c.resolve(nodeNumber) : undefined;
  if (target && target.data.stepKind !== 'link') fail('Expected a link node.');
  const url = target?.data.linkUrl ?? args.url;
  if (kind === 'link' || kind === 'refresh') {
    const parsed = new URL(requireValue(url,'URL'));
    if (!['http:','https:'].includes(parsed.protocol) || parsed.username || parsed.password) fail('Use a public HTTP(S) URL without credentials.');
  }
  const review = url ? ui('请求网页并保存快照。刷新会覆盖已有快照。','Fetch the webpage and save a snapshot. Refresh replaces the previous snapshot.') + '\n' + url
    : ui('新建空白文档 ', 'Create an empty file ') + kind;
  return c.plan(target ? [target] : [], { kind }, async live => {
    const origin = live.nodes.find(n => n.id === c.surfaceId)!.position;
    let id: string;
    if (kind === 'link' || kind === 'refresh') {
      id = target?.id ?? spawnContentNode('link',origin,{ linkUrl: url, findRoom: true });
      const store = c.currentCanvas().store;
      void fetchLinkIntoNode(id,url!,store);
    } else {
      id = requireValue(await createBlankOffice(origin,kind),'new file node');
    }
    const node = requireValue(c.checkCurrent().nodes.find(n => n.id === id),'created node');
    if (!target) c.created(node);
    return { nodeNumber: c.grant(node), ...(url && { fetch: 'requested' }) };
  }, { review });
}
