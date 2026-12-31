// The one bridge between the web layer and the desktop shell. The page
// stays a normal web app (no node integration); anything the shell can do
// for it is declared here, explicitly, one method at a time.
const { contextBridge, ipcRenderer, webFrame, webUtils } = require('electron');

// A save veto registers during beforeunload. Other vetoes still need to
// reveal the retained window, including when quitting from the tray.
const showWindow = () => ipcRenderer.send('shell:show-window');
let pendingUnload;
ipcRenderer.on('shell:unload-blocked', (_event, intent) => {
  const resolve = pendingUnload;
  pendingUnload = undefined;
  if (resolve) resolve(intent);
  else showWindow();
});

contextBridge.exposeInMainWorld('desktop', {
  offlineEvaluation: process.argv.includes('--thoughtdag-offline-evaluation'),
  initializeDocxView: (id, origin) => ipcRenderer.invoke('office:initialize-docx-view', id, origin),
  startupLighting: ipcRenderer.sendSync('shell:get-startup-lighting'),
  onStartupStage: callback => {
    ipcRenderer.on('shell:startup-stage', (_event, stage) => callback(stage));
  },
  setStartupLighting: (lighting) => ipcRenderer.invoke('shell:set-startup-lighting', lighting),
  pageZoom: {
    factor: () => webFrame.getZoomFactor(),
    // Match the half-level steps of the native View menu accelerators.
    step: (direction) => {
      if (direction === 0) webFrame.setZoomLevel(0);
      else if (direction === -1 || direction === 1) webFrame.setZoomLevel(webFrame.getZoomLevel() + direction * 0.5);
    },
  },
  // Only File objects selected or dropped by the user can provide a path.
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
  fileClipboard: (paste = false) => {
    if (paste && (!navigator.userActivation.isActive ||
      !document.activeElement?.matches('.canvas-files-tree, .folder-list'))) return Promise.resolve(false);
    return ipcRenderer.invoke('shell:file-clipboard', paste === true);
  },
  // Update flow: the shell checks/downloads/installs, the PAGE renders every
  // prompt as in-app toasts (same look and language as the rest of the UI).
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  closeWindow: () => ipcRenderer.invoke('shell:close-window'),
  waitForCloseIntent: () => new Promise(resolve => { pendingUnload = resolve; }),
  showWindow,
  setWaiting: (request) => ipcRenderer.send('waiting:set', request),
  onWaitingAction: (callback) => {
    const listener = (_event, action) => callback(action);
    ipcRenderer.on('waiting:action', listener);
    return () => { ipcRenderer.removeListener('waiting:action', listener); };
  },
  onUpdateEvent: (cb) => { ipcRenderer.on('update:event', (_e, data) => cb(data)); },
  // Windows and Linux: keep running in the tray when the window closes
  // (#77). macOS hides on close by itself, so the page offers no switch there.
  ...(process.platform === 'darwin' ? {} : { tray: (req) => ipcRenderer.invoke('shell:tray', req) }),
});

// Read-only runtime records used to complete agent nodes.
contextBridge.exposeInMainWorld('desktopSessions', {
  roots: () => ipcRenderer.invoke('sessions:roots'),
  list: (rootKey) => ipcRenderer.invoke('sessions:list', rootKey),
  read: (rootKey, rel) => ipcRenderer.invoke('sessions:read', rootKey, rel),
  openInCli: (runner, cwd, sessionId, mode) => ipcRenderer.invoke('sessions:open-in-cli', runner, cwd, sessionId, mode),
  codexThreadRead: (threadId) => ipcRenderer.invoke('codex:thread-read', threadId),
  openCodexThread: (threadId) => ipcRenderer.invoke('codex:thread-open', threadId),
});

contextBridge.exposeInMainWorld('desktopNavigation', {
  onOpen: (cb) => { ipcRenderer.on('navigation:open', (_e, url) => cb(url)); },
  pending: () => ipcRenderer.invoke('navigation:pending'),
});

// In an IndexedDB profile the isolated preload owns the catalog lookup.
// Read the same idb-keyval record as the canvas, never a folder list from
// the bridge caller. Abort opening an absent store instead of creating one.
async function managedDocument(request) {
  if (request?.op !== 'treeRoots' && request?.rootId === undefined) {
    return ipcRenderer.invoke('agents:document', request);
  }
  const denied = { treeError: 'denied' };
  if (!request.namespace || request.namespace !== localStorage.getItem('thoughtdag:managed-document-namespace')) return denied;
  const project = await new Promise(resolve => {
    const open = indexedDB.open('keyval-store');
    open.onupgradeneeded = () => open.transaction.abort();
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const read = db.transaction('keyval', 'readonly').objectStore('keyval').get('thoughtdag:projects');
        read.onerror = () => resolve(null);
        read.onsuccess = () => {
          const projects = read.result?.projects;
          resolve(Array.isArray(projects) && projects.find(p => p?.id === request.canvasId));
        };
      } catch { resolve(null); }
      finally { db.close(); }
    };
  });
  if (!project) return denied;
  return ipcRenderer.invoke('agents:document', { ...request, canvasName: project.name }, project.agentDirectories);
}

// Local paths mentioned in responses: open here, on this machine (folder
// or file in Finder, image/PDF in its viewer), and images inline as data
// URLs. Nothing executable is ever launched.
// Agent runtimes the shell can hand a turn to (Pi today). `run` resolves
// with a run id at once; the run's events arrive through onEvent tagged
// with that id, ending with `run_end`.
contextBridge.exposeInMainWorld('desktopAgents', {
  capabilities: { nativePicker: true, copilot: true },
  available: () => ipcRenderer.invoke('agents:available'),
  models: (runtime) => ipcRenderer.invoke('agents:models', runtime),
  codexUsage: () => ipcRenderer.invoke('agents:codex-usage'),
  run: (request) => ipcRenderer.invoke('agents:run', request),
  abort: (runId) => ipcRenderer.invoke('agents:abort', runId),
  steer: (runId, prompt) => ipcRenderer.invoke('agents:steer', runId, prompt),
  guidanceCapabilities: () => ipcRenderer.invoke('agents:guidance-capabilities'),
  guidanceReceipt: (request) => ipcRenderer.invoke('agents:guidance-receipt', request),
  guidanceSend: (request) => ipcRenderer.invoke('agents:guidance-send', request),
  workspace: (canvasId) => ipcRenderer.invoke('agents:workspace', canvasId),
  canvasWorkspace: (canvasId, namespace, canvasName, purpose) => ipcRenderer.invoke('agents:canvas-workspace', canvasId, namespace, canvasName, purpose),
  answer: (runId, requestId, response) => ipcRenderer.invoke('agents:answer', runId, requestId, response),
  guardWrite: (cwd, config) => ipcRenderer.invoke('agents:guard-write', cwd, config),
  pickCwd: () => ipcRenderer.invoke('agents:pick-cwd'),
  writeMaterials: (cwd, files) => ipcRenderer.invoke('agents:write-materials', cwd, files),
  managedDocument,
  onEvent: (cb) => { ipcRenderer.on('agents:event', (_e, payload) => cb(payload)); },
});

// The why layer: search across every local agent's sessions and the
// memories Claude Code and Codex keep, recall one turn or entry in full.
contextBridge.exposeInMainWorld('desktopWhy', {
  status: () => ipcRenderer.invoke('why:status'),
  find: (phrase, opts) => ipcRenderer.invoke('why:find', phrase, opts),
  turns: (opts) => ipcRenderer.invoke('why:turns', opts),
  recall: (session, turn) => ipcRenderer.invoke('why:recall', session, turn),
  memories: () => ipcRenderer.invoke('why:memories'),
  suggest: (term, k) => ipcRenderer.invoke('why:suggest', term, k),
  topics: () => ipcRenderer.invoke('why:topics'),
  setTopics: (topics) => ipcRenderer.invoke('why:set-topics', topics),
  labelStart: (call, opts) => ipcRenderer.invoke('why:label-start', call, opts),
  labelStop: () => ipcRenderer.invoke('why:label-stop'),
  byTopic: (ids, opts) => ipcRenderer.invoke('why:by-topic', ids, opts),
  sample: (n) => ipcRenderer.invoke('why:sample', n),
  dossiers: () => ipcRenderer.invoke('why:dossiers'),
  dossier: (id) => ipcRenderer.invoke('why:dossier', id),
  setDossier: (id, d) => ipcRenderer.invoke('why:set-dossier', id, d),
  deleteDossier: (id) => ipcRenderer.invoke('why:delete-dossier', id),
  dossierPending: (id, item) => ipcRenderer.invoke('why:dossier-pending', id, item),
  dossierNewTurns: (id, opts) => ipcRenderer.invoke('why:dossier-new', id, opts),
});

contextBridge.exposeInMainWorld('desktopLocal', {
  codexVisual: (request) => ipcRenderer.invoke('local:codex-visual', request),
  open: (p) => ipcRenderer.invoke('local:open', p),
  reveal: (p) => ipcRenderer.invoke('local:reveal', p),
  read: (p, format) => ipcRenderer.invoke('local:read', p, format),
  image: (p) => ipcRenderer.invoke('local:image', p),
});

// The canvas's own source record for the why layer (see main.js): the page
// hands over a project id and its slim JSON; the shell decides where it lives.
contextBridge.exposeInMainWorld('desktopCanvas', {
  write: (projectId, json) => ipcRenderer.invoke('canvas:record-write', projectId, json),
  remove: (projectId) => ipcRenderer.invoke('canvas:record-remove', projectId),
});
