// Source links and backups remain usable without a session map.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'td-source-backup-'));
try {
  const fixture = {
    'canvas-file-layout': 'export const portableCanvasFiles=async (id,nodes)=>({nodes});',
    'ui-store': `export const toast=(...args)=>globalThis.toasts.push(args);
      export const useUiStore={getState:()=>({
        setArrivalFocusNodeId:id=>globalThis.focus=id,
        setLastAutoBackupAt:time=>globalThis.lastBackup=time,setAutoBackupDir:name=>globalThis.backupDir=name
      })};`,
    i18n: `export const t=(key)=>key;`,
    'canvas-workspace': `export const ensureCanvasWorkspace=async id=>globalThis.folderAvailable ? 'D:/workspaces/'+id+'/external' : null;`,
    projects: `export const useProjects={getState:()=>globalThis.projects};
      export const bootProjects=async()=>{};
      export const prepareCanvasFolders=async()=>{};
      export const switchProject=async(id)=>{globalThis.projects.activeId=id};`,
    store: `export const useStore={getState:()=>globalThis.graph,subscribe:()=>{}};
      export const stripTransient=(nodes)=>nodes;`,
    'disk-storage': `export const appSettings={setItem:(k,v)=>globalThis.settings.set(k,v),
      removeItem:k=>globalThis.settings.delete(k),getItem:k=>globalThis.settings.get(k)??null};
      export const diskStorageNamespace=()=>'browser';
      export const get=async()=>globalThis.storedHandle,set=async()=>{},del=async()=>{};`,
    constants: 'export const API_BASE="";',
    'harness-bridge': 'export const installDshSessionsBridge=()=>{};',
    viewer: `export const isViewerMode=false;`,
    'attachment-vault': `export const inlineVaultedContent=async(nodes)=>nodes, inlineVaultedAttachment=async(file)=>file;`,
    'normalize-graph': `export const normalizeConversationGraph=(graph)=>graph;`,
  };
  const plugin = { name: 'state-fixtures', setup(b) {
    b.onResolve({ filter: /^\./ }, (args) => {
      if (!/(source-navigation|local-backup|canvas-export-metadata|[/\\]agents[/\\]host)\.ts$/.test(args.importer)) return;
      const key = args.path.split('/').pop();
      if (key in fixture) return { path: key, namespace: 'fixture' };
    });
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: fixture[path], loader: 'js' }));
  } };
  const navigationFile = join(temp, 'navigation.mjs');
  const backupFile = join(temp, 'backup.mjs');
  const threadFile = join(temp, 'thread.mjs');
  for (const [entry, outfile] of [['source-navigation', navigationFile], ['local-backup', backupFile], ['codex-thread-link', threadFile]]) {
    const input = entry === 'local-backup'
      ? { stdin: { contents: "export * from './local-backup'; export { ensureAgentHost } from './agents/host';", resolveDir: join(root, 'src/lib') } }
      : { entryPoints: [join(root, `src/lib/${entry}.ts`)] };
    await build({ ...input, outfile, define: { 'import.meta.env.VITE_DSH_BRIDGE': 'globalThis.harnessApi' },
      bundle: true, platform: 'node', format: 'esm', logLevel: 'silent', plugins: [plugin] });
  }

  const id1 = '11111111-0000-4000-8000-000000000001';
  const id2 = '11111111-0000-4000-8000-000000000002';
  globalThis.projects = { activeId: id1, projects: [{ id: id1, name: 'Same' }, { id: id2, name: 'Same' }] };
  globalThis.graph = { nodes: [{ id: 'node-1', data: { question: 'kept' } }], edges: [], events: [],
    queueEntries: {}, queueResources: {} };
  globalThis.toasts = [];
  globalThis.settings = new Map();
  globalThis.folderAvailable = true;
  const opens = [];
  const writes = [];
  globalThis.window = {
    addEventListener() {},
    desktopSessions: { openInCli: async (...args) => {
      opens.push(args);
      return { opened: args[3] === 'terminal' };
    } },
    desktopAgents: { pickCwd: async () => 'D:/backups', backupJson: async (...args) => { writes.push(args); return { file: args[1] }; } },
  };

  const { openWhyLink, openOriginalCodexThread } = await import(pathToFileURL(navigationFile).href);
  const { displayedCodexThreadId } = await import(pathToFileURL(threadFile).href);
  const node = { responses: ['old', 'new'], responseIndex: 0, question: 'q',
    agentSession: { runtime: 'codex', sessionId: id2 },
    source: { question: 'q', response: 'old' }, importSource: { runner: 'codex', sessionId: id1 } };
  assert.equal(displayedCodexThreadId(node), id1);
  assert.equal(displayedCodexThreadId({ ...node, responseIndex: 1 }), null);
  assert.equal(displayedCodexThreadId({ ...node, codexHistories: [{ threadId: id2 }] }), id2);
  assert.equal(displayedCodexThreadId({ ...node, codexThreadIds: [null, id2] }), null);
  assert.equal(displayedCodexThreadId({ ...node, generatedBy: ['some-api'] }), null);
  assert.equal(displayedCodexThreadId({ ...node, isLoading: true }), null);
  assert.equal(displayedCodexThreadId({ ...node, isLoading: true, liveCodexThreadId: id2 }), id2);
  const desktopCalls = [], protocolCalls = [];
  window.desktopSessions.openCodexThread = async id => { desktopCalls.push(id); return true; };
  window.location = { assign: url => protocolCalls.push(url) };
  await openOriginalCodexThread(id1);
  await openOriginalCodexThread(id1 + '\n');
  await openOriginalCodexThread('codex://settings');
  assert.deepEqual(desktopCalls, [id1]);
  delete window.desktopSessions.openCodexThread;
  await openOriginalCodexThread(id2);
  await openOriginalCodexThread('../new?prompt=x');
  assert.deepEqual(protocolCalls, [`codex://threads/${id2}`]);
  assert.equal(await openWhyLink(`thoughtdag://open?canvas=${id2}&node=node-1`), true);
  assert.equal(projects.activeId, id2);
  assert.equal(globalThis.focus, 'node-1');
  assert.equal(await openWhyLink('thoughtdag://open?session=session-1&runner=codex&cwd=D%3A%2Fwork'), true);
  assert.deepEqual(opens, [['codex', `D:/workspaces/${id2}/external`, 'session-1', 'terminal']]);
  globalThis.folderAvailable = false;
  assert.equal(await openWhyLink('thoughtdag://open?session=session-1&runner=codex&cwd=D%3A%2Fwork'), false);
  assert.equal(opens.length, 1);
  assert.equal(await openWhyLink('thoughtdag://open?session=session-2&runner=pi&cwd=D%3A%2Fwork'), true);
  assert.deepEqual(opens[1], ['pi', 'D:/work', 'session-2', 'terminal']);
  assert.equal(await openWhyLink('thoughtdag://open?canvas=missing'), false);
  const terminal = createRequire(import.meta.url)('../runtime/terminal.cjs');
  assert.equal(terminal.PROGRAMS.codex('session-1'), 'codex resume --cd . session-1');
  assert.equal((await terminal.openInTerminal('codex', null, 'session-1')).opened, false);
  assert.throws(() => terminal.PROGRAMS.codex('bad;id'));
  assert.equal((await terminal.openInTerminal('codex', null, 'bad;id')).opened, false);

  const { enableAutoBackup, backupActiveProject } = await import(pathToFileURL(backupFile).href);
  assert.equal(await enableAutoBackup(), true);
  projects.activeId = id1;
  await backupActiveProject();
  assert.deepEqual(writes.map((w) => w[1]), [`Same-${id2}.thoughtdag.json`, `Same-${id1}.thoughtdag.json`]);
  assert.equal(JSON.parse(writes[1][2]).nodes[0].data.question, 'kept');

  // Restart with the saved settings and a fresh bridge, as the app entry does.
  const pathKey = 'thoughtdag.backupDirPath';
  const loadBackup = async (page, harness) => {
    globalThis.harnessApi = harness ? '/thoughtdag/api' : undefined;
    globalThis.backupDir = null;
    globalThis.lastBackup = null;
    globalThis.window = Object.assign(new EventTarget(), {
      parent: {}, location: { origin: 'http://localhost', hostname: 'localhost', hash: '' },
      showDirectoryPicker() { throw new Error('unexpected browser picker'); },
    });
    return import(pathToFileURL(backupFile).href + '?' + page);
  };
  const restart = await loadBackup('restart', true);
  const hostWrites = [];
  let hostOnline = false;
  let connect;
  let refusal = null;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/agents/available')) {
      await connect;
      return Response.json({ codex: null }, { status: hostOnline ? 200 : 503 });
    }
    if (url.endsWith('/agents/document')) return Response.json({});
    if (url.endsWith('/backup')) {
      if (refusal) return Response.json({ error: refusal }, { status: 413 });
      hostWrites.push(JSON.parse(options.body));
      return Response.json({ file: hostWrites.at(-1).name });
    }
    throw new Error('Unexpected fixture URL: ' + url);
  };
  await restart.bootAutoBackup();
  assert.equal(await restart.ensureAgentHost(), false);
  assert.equal(await restart.enableAutoBackup(), false);
  assert.equal(toasts.at(-1)[1], 'backup.hostUnavailable');
  assert.equal(backupDir, null);
  hostOnline = true;
  let finishProbe;
  connect = new Promise(resolve => { finishProbe = resolve; });
  const pending = restart.ensureAgentHost(true);
  assert.equal(backupDir, null);
  finishProbe();
  assert.equal(await pending, true);
  assert.equal(backupDir, 'backups');
  assert.equal(await restart.backupActiveProject(), 'Same');
  assert.equal(hostWrites[0].dir, 'D:/backups');

  // Advance only the debounce scheduled by this edit.
  const realTimeout = globalThis.setTimeout;
  let flushEdit;
  try {
    globalThis.setTimeout = (fn, delay) => { assert.equal(delay, 60_000); flushEdit = fn; };
    window.dispatchEvent(new Event('thoughtdag:canvas-files-changed'));
  } finally { globalThis.setTimeout = realTimeout; }
  flushEdit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(hostWrites.length, 2);
  assert.equal(hostWrites[1].dir, 'D:/backups');
  const stamp = settings.get('thoughtdag.lastBackupAt');
  refusal = 'Canvas backup exceeds the 128 MiB request limit.';
  await assert.rejects(restart.backupActiveProject(), { message: refusal });
  assert.equal(settings.get('thoughtdag.lastBackupAt'), stamp);
  window.desktopAgents.pickCwd = async () => 'D:/unwritable';
  assert.equal(await restart.enableAutoBackup(), false);
  assert.deepEqual(toasts.at(-1), ['error', refusal]);

  settings.set(pathKey, 'D:/old-backup');
  const cancelled = await loadBackup('disabled-before-connect', true);
  await cancelled.bootAutoBackup();
  await cancelled.disableAutoBackup();
  assert.equal(await cancelled.ensureAgentHost(), true);
  assert.equal(backupDir, null);
  assert.equal(await cancelled.backupActiveProject(), null);

  // An older local server could leave a path setting behind. The browser
  // still restores its own granted handle even after its agent bridge loads.
  const browser = await loadBackup('browser', false);
  const browserWrites = [];
  globalThis.storedHandle = {
    name: 'browser-backups', queryPermission: async () => 'granted',
    getFileHandle: async () => ({ createWritable: async () => ({
      write: async data => browserWrites.push(data), close: async () => {},
    }) }),
  };
  settings.set(pathKey, 'D:/stale');
  assert.equal(await browser.ensureAgentHost(), true);
  assert.equal(window.desktopAgents.backupJson, undefined);
  await browser.bootAutoBackup();
  assert.equal(backupDir, 'browser-backups');
  await browser.backupActiveProject();
  assert.equal(JSON.parse(browserWrites[0]).projectId, id1);
  console.log('PASS: Harness backup restore, host errors, disable during startup, and ordinary browser handles.');
  console.log('PASS: source links and collision-safe canvas backups remain available without the session map.');
} finally {
  if (dirname(resolve(temp)) !== resolve(tmpdir()) || !basename(temp).startsWith('td-source-backup-')) throw new Error('Unexpected test cleanup path');
  rmSync(temp, { recursive: true, force: true });
}
