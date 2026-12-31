import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import { createProject, createProjectFolder, deleteProject, moveProjectToFolder, renameProject, renameProjectFolder,
  setProjectArchived, switchProject, useProjects } from '../../store/projects';
import { getCanvasStore } from '../../store/canvas-sessions';
import { useUiStore } from '../ui-store';
import { draftExecutionModels, ensureAgentsFresh, getCachedModels, getModelsOnce } from '../use-models';
import { showProjectLibrary } from './canvas-view';
import { fail, requireValue, page, ui, type Action, type Context } from './canvas-operations';

async function projects(c: Context, input: unknown) {
  const { mode, name, folder, project, offset } = actions.canvas_projects.schema.parse(input);
  const key = (id: string, kind: 'p' | 'd') => {
    const existing = [...c.library].find(([ref, value]) => ref.startsWith(kind) && value === id);
    if (existing) return existing[0];
    const ref = kind + (c.library.size + 1);
    c.library.set(ref,id);
    return ref;
  };
  if (mode === 'list') {
    if (!c.permissions.has('projects')) {
      await c.approve(ui('允许本轮助手查看项目和文件夹的名称、归属和归档状态。不会打开项目内容。',
        'Allow this turn to list project and folder names, organization and archive status. No project contents.'));
      c.permissions.add('projects');
    }
    const { projects, folders } = useProjects.getState();
    return page([...folders.map(d => ({ folder: key(d.id,'d'), name: d.name.slice(0,128) })),
      ...projects.map(p => ({ project: key(p.id,'p'), name: p.name.slice(0,128), current: p.id === c.canvasId,
        folder: p.folderId ? key(p.folderId,'d') : undefined, archived: !!p.archived }))],offset);
  }
  const index = useProjects.getState();
  const id = project ? requireValue(project.startsWith('p') && c.library.get(project) || undefined,'project ref') : c.canvasId;
  const target = requireValue(index.projects.find(p => p.id === id),'project');
  const parent = folder ? requireValue(index.folders.find(d => folder.startsWith('d') && d.id === c.library.get(folder)),'folder ref') : undefined;
  if (['rename','create','newFolder','renameFolder'].includes(mode) !== !!name) fail('Check name argument.');
  if (mode === 'renameFolder' && !parent) fail('Supply a folder ref.');
  if (mode === 'delete' && id === c.canvasId) fail('Cannot delete the project hosting this turn.');
  if (mode === 'switch' && (id === c.canvasId || target.archived)) fail('Select a different, unarchived project.');
  const destructive = mode === 'delete';
  const labels = {
    create: ui('新建画布','Create canvas'), duplicate: ui('复制画布及内容','Duplicate canvas with contents'),
    switch: ui('切换画布，本轮操作权限将失效。','Switch canvas and end access to this canvas.'),
    rename: ui('重命名画布','Rename canvas'), archive: ui('归档画布','Archive canvas'), unarchive: ui('取消归档','Unarchive canvas'),
    delete: ui('永久删除画布及托管文件，无法撤销。','Permanently delete the canvas and managed files. Cannot be undone.'),
    newFolder: ui('新建文件夹','Create folder'), renameFolder: ui('重命名文件夹','Rename folder'), move: ui('移动画布','Move canvas'),
  };
  const review = [labels[mode], ...(['create','newFolder','renameFolder'].includes(mode) ? [] : [target.name]),
    parent?.name, name, destructive ? id : undefined].filter(Boolean).join('\n');
  const duplicate = mode === 'duplicate' ? (await import('../canvas-library-files')).duplicateLibraryCanvas : undefined;
  return c.plan([], { mode, name, folder, project }, async () => {
    switch (mode) {
      case 'create': return { project: key(await createProject(name!,{ folderId: parent?.id, activate: false }),'p') };
      case 'duplicate': await duplicate!(id); break;
      case 'newFolder': return { folder: key(await createProjectFolder(name!),'d') };
      case 'renameFolder': await renameProjectFolder(parent!.id,name!); break;
      case 'rename': await renameProject(id,name!); break;
      case 'move': await moveProjectToFolder(id,parent?.id ?? null); break;
      case 'switch': await switchProject(id); break;
      case 'archive': case 'unarchive': await setProjectArchived(id,mode === 'archive'); break;
      case 'delete': await deleteProject(id); break;
    }
    return { mode, switched: useProjects.getState().activeId !== c.canvasId };
  }, { review, deletion: destructive, wholeGraph: mode === 'duplicate' && id === c.canvasId, check: () => {
    const live = useProjects.getState();
    const p = live.projects.find(item => item.id === id);
    return !!p && p.name === target.name && p.folderId === target.folderId && p.archived === target.archived
      && (!parent || live.folders.some(d => d.id === parent.id && d.name === parent.name))
      && (!destructive || (!getCanvasStore(id) && p.updatedAt === target.updatedAt));
  } });
}

async function settings(c: Context, input: unknown) {
  const { key, value } = actions.canvas_settings.schema.parse(input);
  const current = useUiStore.getState()[key];
  if (value === undefined) return { key, value: current };
  if (key === 'selectedModel') {
    if (typeof value !== 'string') fail('Supply an exact model ID.');
    await Promise.all([ensureAgentsFresh(),getModelsOnce()]);
    if (!draftExecutionModels(getCachedModels()).some(m => m.id === value)) fail('Unavailable model.');
  } else if (key === 'canvasDetail') {
    if (!['auto','compact','summary','full'].includes(String(value))) fail('Invalid detail level.');
  } else if (typeof value !== 'boolean') fail('Supply a boolean.');
  const review = ui('修改全局偏好，后续提问也可能受影响。', 'Change global preferences. This may affect later turns.') + '\n'
    + key + '\n' + String(current) + ' → ' + String(value);
  return c.plan([], { key, before: current, after: value }, () => {
    const s = useUiStore.getState();
    if (key === 'selectedModel') s.setSelectedModel(String(value));
    else if (key === 'canvasDetail') s.setCanvasDetail(value as typeof s.canvasDetail);
    else {
      const set = { wheelPans: s.setWheelPans, webSearchEnabled: s.setWebSearchEnabled, scholarSearchEnabled: s.setScholarSearchEnabled,
        recallEnabled: s.setRecallEnabled, memoryEnabled: s.setMemoryEnabled, annotationsHidden: s.setAnnotationsHidden,
        explicitContextOnly: s.setExplicitContextOnly };
      set[key](value === true);
    }
    return { key, value: useUiStore.getState()[key] };
  }, { review, check: () => useUiStore.getState()[key] === current });
}

async function exportAction(c: Context, input: unknown) {
  const { format, nodeNumbers } = actions.canvas_export.schema.parse(input);
  if ((format === 'markdown') !== !!nodeNumbers) fail('Only markdown requires nodeNumbers.');
  const chosen = nodeNumbers ? c.many(nodeNumbers) : [];
  const out = await import('../export');
  const backup = format === 'backup' ? (await import('../local-backup')).backupActiveProject : undefined;
  const review = (chosen.length ? ui('导出所选节点的文字。','Export text of the selected nodes.')
    : ui('导出当前画布，可能包含历史、附件和本地信息。备份可能覆盖之前的副本。','Export this canvas. It may contain history, attachments and local information. Backups can overwrite a prior copy.')) + '\n' + format;
  return c.plan(chosen, { format }, async () => {
    switch (format) {
      case 'markdown': out.downloadMarkdown(out.selectionMarkdown(chosen.map(n => n.id))); break;
      case 'json': await out.exportActiveProjectJson(); break;
      case 'html': await out.exportActiveProjectHtml(); break;
      case 'events':
        if (!c.state.events.length) fail('No events.');
        out.exportEventLogCsv(); break;
      case 'workspace': return { saved: !!await out.writeCanvasWorkspaceCopy(c.canvasId) };
      case 'backup': return { saved: !!await backup!() };
    }
    return { requested: format, saved: 'unverified' };
  }, { review, allowOwner: true, allowBusy: true });
}

export async function workspaceAction(name: Action, input: unknown, c: Context): Promise<object> {
  switch (name) {
    case 'canvas_projects': return projects(c,input);
    case 'canvas_settings': return settings(c,input);
    case 'canvas_export': return exportAction(c,input);
    case 'canvas_open': {
      const { panel, nodeNumber } = actions[name].schema.parse(input);
      if ((panel === 'reader') !== !!nodeNumber) fail('Only the reader requires nodeNumber.');
      const targets = nodeNumber ? [c.resolve(nodeNumber)] : [];
      if (panel === 'backup' && !(await import('../local-backup')).backupCapable()) fail('Local backup unavailable.');
      const filePanel = panel === 'files' ? (await import('../canvas-files')).showFilePanel : undefined;
      return c.plan(targets, { panel }, () => {
        const s = useUiStore.getState();
        switch (panel) {
          case 'reader': s.setReaderNodeId(targets[0].id); break;
          case 'import': showProjectLibrary(); break;
          case 'files': filePanel!(); break;
          case 'backup': s.setBackupDialogOpen(true); break;
          case 'share': s.setShareDialogOpen(true); break;
          case 'memory': s.setMemoryManagerOpen(true); break;
          case 'condense': s.setCondenseDialogOpen(true); break;
          default: s.setApiKeyModalOpen(true,panel);
        }
        return { opened: panel, userActionRequired: true };
      });
    }
    default: return (await import('./canvas-resources')).resourceAction(name,input,c);
  }
}
