import { appSettings } from './disk-storage';
import { loadPanelWidth } from './constants';
import { READER_DEFAULT_WIDTH } from './reader-dock';
import { isViewerMode } from './viewer-mode';
import { inVisualFrame } from './visual-frame';
import { create } from 'zustand';
import { t } from '../i18n';
import { browserRenderStore } from './browser-render-store';
import { cancelContextJobs, usesRecall } from './context-policy';
import type { AgentRuntime, Attachment, NodeDetailLevel } from '../types';
import { readAgentEffortDefaults, withAgentEffortDefault, type AgentEffortDefaults } from './agent-effort';
import { modelExecutionKind, type QuestionExecutionSelection } from './node-execution';
import type { OverviewRulerMark } from './overview-ruler';
import type { JudgeSettings } from './judge';
import type { NodeShadow, SelectionShadow } from './appearance';

export interface StructureTarget {
  id: string;
  project: string | null;
  nodeId: string;
  fileId: string;
  trigger: import('react').RefObject<HTMLButtonElement | null>;
}

interface OfficeSettingsOrigin {
  projectId: string;
  nodeId: string;
  attachment: Attachment;
  reader: boolean;
  host: HTMLElement | null;
}

interface ReaderJump {
  videoTime?: number;
  passageText?: string;
  passageStart?: number;
  officeTarget?: NonNullable<import('../types').ThoughtData['anchor']>['officeTarget'];
  editDocument?: boolean;
  page?: number;
  threadId?: string;
  attachmentId?: string;
  rulerMark?: OverviewRulerMark;
  conversationTurn?: 'question' | 'response';
}

// Transient UI state (toasts, confirm dialog) — deliberately separate from
// the main store: no persistence, no undo history, and the imperative API
// below works from non-React modules (e.g. store/streaming.ts).

export interface ToastItem {
  id: string;
  kind: 'error' | 'success' | 'info';
  message: string;
  /** Optional one-shot action button (e.g. "make full" on a fresh reference). */
  action?: { label: string; run: () => void };
}

interface ConfirmRequest {
  title?: string;
  /** Scroll long user content separately from the consequences of the action. */
  excerpt?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  initialFocus?: 'cancel' | 'confirm';
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

const WEB_SEARCH_KEY = 'thoughtdag.webSearch';
const SCHOLAR_SEARCH_KEY = 'thoughtdag.scholarSearch';
const RECALL_KEY = 'thoughtdag.recall';
const EXPLICIT_CONTEXT_KEY = 'thoughtdag.explicitContextOnly';
const JUDGE_KEY = 'thoughtdag.judge';
// Only non-secret preferences belong in browser or disk-backed settings.
function judgePreferences({ enabled, provider, prevProvider, cloudflareAccount, customUrl, customModel }: JudgeSettings) {
  return JSON.stringify({ enabled, provider, prevProvider, cloudflareAccount, customUrl, customModel });
}
const MODEL_KEY = 'thoughtdag.model';
export type AnswerLane = 'chat' | 'agent';
export interface AnswerDefaults { chat: string | null; agent: string | null; mode: AnswerLane }
export interface ConnectionEntry {
  from: 'landing' | 'node' | 'toolbar';
  lane: AnswerLane;
  canvasFolders?: boolean;
  model?: string;
  detail?: boolean;
}
const LANE_KEY = 'thoughtdag.answerModels';
function loadAnswerDefaults(): AnswerDefaults {
  const selected = appSettings.getItem(MODEL_KEY) || null;
  const mode = modelExecutionKind(selected) === 'api' ? 'chat' : 'agent';
  const defaults: AnswerDefaults = { mode, chat: null, agent: null };
  try {
    const lanes = JSON.parse(appSettings.getItem(LANE_KEY) || '{}');
    if (typeof lanes.chat === 'string' && modelExecutionKind(lanes.chat) === 'api') defaults.chat = lanes.chat;
    if (typeof lanes.agent === 'string' && modelExecutionKind(lanes.agent) !== 'api') defaults.agent = lanes.agent;
  } catch { /* A legacy selection remains valid on its own. */ }
  defaults[mode] = selected;
  return defaults;
}
const initialModels = loadAnswerDefaults();
function saveAnswerDefaults(answerDefaults: AnswerDefaults) {
  const selectedModel = answerDefaults[answerDefaults.mode];
  appSettings.setItem(LANE_KEY, JSON.stringify(answerDefaults));
  if (selectedModel) appSettings.setItem(MODEL_KEY, selectedModel);
  else appSettings.removeItem(MODEL_KEY);
  return { answerDefaults, selectedModel };
}
const EFFORT_DEFAULTS_KEY = 'thoughtdag.agentEffortDefaults';
function saveAgentEffortDefaults(agentEffortDefaults: AgentEffortDefaults) {
  appSettings.setItem(EFFORT_DEFAULTS_KEY, JSON.stringify(agentEffortDefaults));
  return { agentEffortDefaults };
}
export type SettingsSection = 'general' | 'visual' | 'demoCanvas' | 'nodes' | 'edges' | 'highlights' | 'office' | 'code' | 'accounts' | 'apis' | 'providers' | 'agents' | 'judge' | 'tools';
export type VisualPreview =
  | { section: 'visual'; nodeShadow?: NodeShadow; selectionShadow?: SelectionShadow }
  | { section: 'nodes'; rulerPreset?: import('./ruler-design').OverviewRulerStyle }
  | { section: 'general' | 'edges' };
const MCP_KEY = 'thoughtdag.mcpTools';
try { appSettings.removeItem('thoughtdag.autoRefreshPaused'); } catch { /* Retired preference has no runtime effect. */ }
const HIDE_ANNOTATIONS_KEY = 'thoughtdag.hideAnnotations';
/** Pan by default; preserve an explicitly saved opt-out. */
const WHEEL_PANS_KEY = 'thoughtdag.wheelPans';
const ASK_IN_TOOLBAR_KEY = 'thoughtdag.askInToolbar';
const ASK_ON_SELECTION_KEY = 'thoughtdag.askOnSelection';
const CANVAS_DETAIL_KEY = 'thoughtdag.canvasDetail';

export interface LadderJob { total: number; done: number; failed: number; skipped: number; model: string; running: boolean; cancelled: boolean; finishedAt?: number; /** the last transport error, shown when something did not succeed */ lastError?: string }

interface UiState {
  toasts: ToastItem[];
  confirmRequest: ConfirmRequest | null;
  tutorialOpen: boolean;
  /** Global switches: expose tool groups to the model (it still decides when to use them). */
  webSearchEnabled: boolean;
  explicitContextOnly: boolean;
  setExplicitContextOnly: (enabled: boolean) => void;
  /** Global permission. Individual nodes can opt out. */
  recallEnabled: boolean;
  /** the model that selects zoom ladders: 'answering' = the model that wrote the answer (agents fall back to the default), or a model id */
  ladderModel: string;
  setLadderModel: (id: string) => void;
  /** the summary update running now (selection toolbar / right-click), for the bottom-right card */
  ladderJob: LadderJob | null;
  setLadderJob: (job: LadderJob | null | ((j: LadderJob | null) => LadderJob | null)) => void;
  /** how much recall may bring in: a share of the answering model's window (input tokens), lean / standard / generous */
  recallScale: 'lean' | 'standard' | 'generous';
  setRecallScale: (s: 'lean' | 'standard' | 'generous') => void;
  /** how far a judged recall reaches: 40 hits read in full, 2,000 hits by their heads, or every turn */
  recallReach: 'light' | 'deep' | 'full';
  setRecallReach: (r: 'light' | 'deep' | 'full') => void;
  /** the composer's recall menu: what the next ask uses instead of the defaults; the ask spends it */
  recallOverride: { enabled?: boolean; reach?: 'light' | 'deep' | 'full'; scale?: 'lean' | 'standard' | 'generous' } | null;
  setRecallOverride: (o: { enabled?: boolean; reach?: 'light' | 'deep' | 'full'; scale?: 'lean' | 'standard' | 'generous' } | null) => void;
  /** how many items one recall brings in, and the token budget they share */
  /** the judge (a System One decision endpoint) recall and other judgements may ask */
  judge: import('./judge').JudgeSettings;
  scholarSearchEnabled: boolean;
  mcpEnabled: boolean;
  /** View mode: hide frames + unlinked content nodes (annotation layer off). */
  annotationsHidden: boolean;
  /** Canvas wheel: true (default) pans; modified wheel always zooms at the viewport center. */
  wheelPans: boolean;
  askInToolbar: boolean;
  setAskInToolbar: (enabled: boolean) => void;
  askOnSelection: boolean;
  setAskOnSelection: (enabled: boolean) => void;
  canvasDetail: 'auto' | NodeDetailLevel;
  setCanvasDetail: (detail: 'auto' | NodeDetailLevel) => void;
  /** Reading target is independent of the canvas selection. */
  attachmentTarget: import('./attachment-open-target').AttachmentOpenTarget | null;
  structureTarget: StructureTarget | null;
  panelOpen: boolean;
  panelNodeId: string | null;
  panelApprovalId?: string;
  /** Half-typed inputs keyed by surface (e.g. follow:<nodeId>) — survive
      node/panel switches within the session, cleared on submit. */
  drafts: Record<string, string>;
  questionExecutionDrafts: Record<string, QuestionExecutionSelection | undefined>;
  setQuestionExecutionDraft: (key: string, selection: QuestionExecutionSelection | undefined) => void;
  /** Live overlay-panel width: the toolbar offsets itself by it so nothing
      hides underneath the panel. */
  panelWidth: number;
  /** Material node currently open in the reading overlay (session only). */
  readerNodeId: string | null;
  readerAttachmentId: string | null;
  /** One-shot landing spot for the reader: scroll to this page and open this
      thread on mount (set by canvas p.N chips, consumed by the overlay). */
  readerJump: ReaderJump | null;
  readerConversationTurn: ReaderJump['conversationTurn'];
  /** How the reader shows: docked as a column on the canvas's left, the
      canvas and the node panel staying live beside it, or the full-screen
      overlay. Persisted; the dock falls back to the overlay in narrow windows. */
  readerMode: 'dock' | 'full';
  /** The docked reader's column width (persisted on drag end). */
  readerWidth: number;
  answerDefaults: AnswerDefaults;
  setAnswerDefaults: (defaults: AnswerDefaults) => void;
  /** Selected LLM id, mirrored for existing callers. */
  selectedModel: string | null;
  agentEffortDefaults: AgentEffortDefaults;
  dismissToast: (id: string) => void;
  resolveConfirm: (ok: boolean) => void;
  setTutorialOpen: (open: boolean) => void;
  setWebSearchEnabled: (enabled: boolean) => void;
  setRecallEnabled: (enabled: boolean) => void;
  setJudge: (patch: Partial<import('./judge').JudgeSettings>) => void;
  setScholarSearchEnabled: (enabled: boolean) => void;
  setMcpEnabled: (enabled: boolean) => void;
  setAnnotationsHidden: (hidden: boolean) => void;
  setWheelPans: (pans: boolean) => void;
  setDraft: (key: string, text: string, keepEmpty?: boolean) => void;
  setPanelWidth: (w: number) => void;
  /** Image reading / Recognize model: 'auto' = strongest first (persisted). */
  visionModelPref: string;
  setVisionModelPref: (id: string) => void;
  /** Web search engine: 'server' = follow the proxy's .env default. */
  searchEnginePref: string;
  setSearchEnginePref: (id: string) => void;
  /** Optional AnySearch key: lifts the anonymous per-IP quota locally and
      is REQUIRED for the engine on the hosted app. Stateless like model keys. */
  anysearchKey: string;
  setAnysearchKey: (key: string) => void;
  /** Read and update the profile unless explicit-only mode overrides this preference. */
  memoryEnabled: boolean;
  setMemoryEnabled: (on: boolean) => void;
  memories: import('./memory').MemoryEntry[];
  setMemories: (entries: import('./memory').MemoryEntry[]) => void;
  /** the person's memory as two documents (preferences, identity); the fragment list above only survives until it is folded in */
  profile: import('./profile').Profile;
  setProfile: (p: import('./profile').Profile) => void;
  /** project facts no topic claimed, waiting to be filed */
  memoryInbox: import('./profile').InboxItem[];
  setMemoryInbox: (items: import('./profile').InboxItem[]) => void;
  memoryManagerOpen: boolean;
  releaseNotesOpen: boolean;
  setReleaseNotesOpen: (open: boolean) => void;
  /** inside the harness: a newer plugin on the registry than the one running */
  pluginUpdate: { current: string; latest: string } | null;
  setPluginUpdate: (u: { current: string; latest: string } | null) => void;
  /** inside the harness: whether the host shows its title band over the map (its own 对话|思维图 switch), and whether it is the desktop app */
  harnessHost: { bar: boolean; desktop: boolean; panel?: boolean } | null;
  setHarnessHost: (h: { bar: boolean; desktop: boolean; panel?: boolean } | null) => void;
  highlightsOverviewOpen: boolean;
  setHighlightsOverviewOpen: (open: boolean) => void;
  materialsOverviewOpen: boolean;
  setMaterialsOverviewOpen: (open: boolean) => void;
  timelineOverviewOpen: boolean;
  setTimelineOverviewOpen: (open: boolean) => void;
  setMemoryManagerOpen: (open: boolean) => void;
  /** Workspace preferences and connection setup share one tool card. */
  apiKeyModalOpen: boolean;
  apiKeyModalSection: SettingsSection;
  connectionEntry?: ConnectionEntry;
  officeSettingsOrigin?: OfficeSettingsOrigin;
  openOfficeSettings: (origin: OfficeSettingsOrigin) => void;
  setApiKeyModalOpen: (open: boolean, section?: SettingsSection, entry?: ConnectionEntry) => void;
  visualPreview: VisualPreview | null;
  setVisualPreview: (value: VisualPreview | null) => void;
  /** Monotonic signal: each bump asks the global model picker to drop open
      (the "look, your models are here" moment after a connect succeeds). */
  modelPickerPing: number;
  pingModelPicker: () => void;
  /** Canvas search filter: the hit set while a search is live (null = no
      active search). Nodes NOT in the set dim out — the searchlight. */
  searchHitIds: Set<string> | null;
  setSearchHitIds: (ids: Set<string> | null) => void;
  /** Auto-backup folder name (null = off) — display only, handle lives in idb. */
  autoBackupDir: string | null;
  setAutoBackupDir: (name: string | null) => void;
  lastAutoBackupAt: number | null;
  setLastAutoBackupAt: (t: number | null) => void;
  backupDialogOpen: boolean;
  setBackupDialogOpen: (v: boolean) => void;
  /** One-shot arrival viewport: after an import lands, the canvas centers
      on this node (the working tail) instead of fitting 200 turns into one
      unreadable column. Consumed by the canvas on init. */
  arrivalFocusNodeId: string | null;
  setArrivalFocusNodeId: (id: string | null) => void;
  condenseDialogOpen: boolean;
  setCondenseDialogOpen: (v: boolean) => void;
  condenseHighlightIds: string[];
  setCondenseHighlightIds: (ids: string[]) => void;
  /** The background condense build: survives closing the window. Editing
      actions hold still while it runs (guards in the store slices). */
  condenseRun: {
    status: 'idle' | 'building' | 'done' | 'error';
    current: number; total: number; streaming: string;
    error?: string;
    originalIds: string[];
    resultIds: string[];
  };
  setCondenseRun: (patch: Partial<UiState['condenseRun']>) => void;
  /** Preset to show on the answer-model settings page (landing quick-connect). */
  apiKeyPresetHint: string | null;
  setApiKeyPresetHint: (id: string | null) => void;
  /** A freshly OAuth-minted OpenRouter key awaiting the user's model
      confirmation on the answer-model settings page (consumed on pickup, never stored). */
  oauthMintedKey: string | null;
  setOauthMintedKey: (key: string | null) => void;
  /** Node pulsing a beacon ripple (hovering "continue last thread"). */
  beaconNodeId: string | null;
  setBeaconNodeId: (id: string | null) => void;
  /** File-sharing options for the active canvas. */
  shareDialogOpen: boolean;
  setShareDialogOpen: (open: boolean) => void;
  /** Viewer boot failed to decode the #view= hash (truncated link). */
  viewerLoadError: boolean;
  setViewerLoadError: (v: boolean) => void;
  setReaderNodeId: (id: string | null, jump?: ReaderJump) => void;
  setReaderMode: (mode: 'dock' | 'full') => void;
  setReaderWidth: (w: number) => void;
  setPanelOpen: (open: boolean, nodeId?: string) => void;
  setSelectedModel: (model: string | null) => void;
  setAgentEffortDefault: (runtime: AgentRuntime, level: string, provider?: string) => void;
  resetAgentEffortDefaults: (runtimes: readonly AgentRuntime[]) => void;
}

export const useUiStore = browserRenderStore(create<UiState>((set, get) => ({
  toasts: [],
  confirmRequest: null,
  tutorialOpen: false,
  // the three per-ask permissions (web, scholar, recall) start off: an ask sends nothing anywhere but the model until the person opens a door
  webSearchEnabled: appSettings.getItem(WEB_SEARCH_KEY) === 'on',
  explicitContextOnly: appSettings.getItem(EXPLICIT_CONTEXT_KEY) === 'on',
  setExplicitContextOnly: (enabled) => {
    appSettings.setItem(EXPLICIT_CONTEXT_KEY, enabled ? 'on' : 'off');
    set({ explicitContextOnly: enabled, recallOverride: null });
    if (enabled) {
      cancelContextJobs('automatic');
      cancelContextJobs('memory');
      cancelContextJobs('recall');
    }
  },
  recallEnabled: appSettings.getItem(RECALL_KEY) === 'on',
  ladderModel: appSettings.getItem('thoughtdag.ladderModel') || 'answering',
  setLadderModel: (id) => { appSettings.setItem('thoughtdag.ladderModel', id); set({ ladderModel: id }); },
  ladderJob: null,
  setLadderJob: (job) => set((st) => ({ ladderJob: typeof job === 'function' ? job(st.ladderJob) : job })),
  recallScale: ((): 'lean' | 'standard' | 'generous' => { const v = appSettings.getItem('thoughtdag.recallScale'); return v === 'lean' || v === 'generous' ? v : 'standard'; })(),
  setRecallScale: (s) => { appSettings.setItem('thoughtdag.recallScale', s); set({ recallScale: s }); },
  recallReach: ((): 'light' | 'deep' | 'full' => { const v = appSettings.getItem('thoughtdag.recallReach'); return v === 'deep' || v === 'full' ? v : 'light'; })(),
  setRecallReach: (r) => { appSettings.setItem('thoughtdag.recallReach', r); set({ recallReach: r }); },
  recallOverride: null,
  setRecallOverride: (o) => set((s) => ({ recallOverride: o === null ? null : { ...(s.recallOverride ?? {}), ...o } })),
  judge: (() => {
    const base = { enabled: true, provider: 'none' as const, openrouterKey: '', typesafeKey: '', cloudflareAccount: '', cloudflareToken: '', customUrl: '', customKey: '', customModel: '' };
    if (isViewerMode) return { ...base, provider: 'off' as const, enabled: false };
    let j: JudgeSettings = base;
    try {
      const raw = appSettings.getItem(JUDGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        j = { ...base, ...saved };
        // Keep legacy credentials usable for this session only. Do not
        // re-serialize them when another setting changes or on next launch.
        if (['openrouterKey', 'typesafeKey', 'cloudflareToken', 'customKey'].some(key => Object.hasOwn(saved, key))) {
          appSettings.setItem(JUDGE_KEY, judgePreferences(j));
        }
      }
    } catch { /* the defaults */ }
    // the on/off switch became the provider dropdown's "off" entry: a judge switched off before stays off
    if (j.enabled === false) j = { ...j, enabled: true, provider: 'off' };
    return j;
  })(),
  scholarSearchEnabled: appSettings.getItem(SCHOLAR_SEARCH_KEY) === 'on',
  // MCP is parked until the personalization system is designed (external
  // knowledge needs its own provenance surface first) — hidden AND off.
  mcpEnabled: appSettings.getItem(MCP_KEY) === 'on',
  annotationsHidden: appSettings.getItem(HIDE_ANNOTATIONS_KEY) === 'yes',
  wheelPans: appSettings.getItem(WHEEL_PANS_KEY) !== 'off',
  askInToolbar: appSettings.getItem(ASK_IN_TOOLBAR_KEY) !== 'off',
  setAskInToolbar: (askInToolbar) => {
    try { appSettings.setItem(ASK_IN_TOOLBAR_KEY, askInToolbar ? 'on' : 'off'); } catch { /* Keep the choice for this session. */ }
    set({ askInToolbar });
  },
  askOnSelection: appSettings.getItem(ASK_ON_SELECTION_KEY) !== 'off',
  setAskOnSelection: (askOnSelection) => {
    try { appSettings.setItem(ASK_ON_SELECTION_KEY, askOnSelection ? 'on' : 'off'); } catch { /* Keep the choice for this session. */ }
    set({ askOnSelection });
  },
  canvasDetail: (() => {
    const saved = appSettings.getItem(CANVAS_DETAIL_KEY);
    return saved === 'compact' || saved === 'summary' || saved === 'full' ? saved : 'auto';
  })(),
  setCanvasDetail: (canvasDetail) => {
    try { appSettings.setItem(CANVAS_DETAIL_KEY, canvasDetail); } catch { /* Keep the choice for this session. */ }
    set({ canvasDetail });
  },
  attachmentTarget: null,
  structureTarget: null,
  panelOpen: false,
  panelNodeId: null,
  panelWidth: loadPanelWidth(),
  answerDefaults: initialModels,
  selectedModel: initialModels[initialModels.mode],
  setAnswerDefaults: defaults => set(saveAnswerDefaults(defaults)),
  agentEffortDefaults: readAgentEffortDefaults(appSettings.getItem(EFFORT_DEFAULTS_KEY), appSettings.getItem('thoughtdag.agentEffort')),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  resolveConfirm: (ok) => {
    get().confirmRequest?.resolve(ok);
    set({ confirmRequest: null });
  },
  setTutorialOpen: (open) => {
    if (!open) appSettings.setItem('thoughtdag.tutorialDone', '1');
    set({ tutorialOpen: open });
  },
  setJudge: (patch) => set((s) => {
    if (isViewerMode) return s;
    const judge = { ...s.judge, ...patch };
    const prefs = judgePreferences(judge);
    if (prefs !== judgePreferences(s.judge)) appSettings.setItem(JUDGE_KEY, prefs);
    return { judge };
  }),
  setRecallEnabled: (enabled) => {
    appSettings.setItem(RECALL_KEY, enabled ? 'on' : 'off');
    set({ recallEnabled: enabled, recallOverride: null });
    if (!enabled) cancelContextJobs('recall');
  },
  setWebSearchEnabled: (enabled) => {
    appSettings.setItem(WEB_SEARCH_KEY, enabled ? 'on' : 'off');
    set({ webSearchEnabled: enabled });
  },
  setScholarSearchEnabled: (enabled) => {
    appSettings.setItem(SCHOLAR_SEARCH_KEY, enabled ? 'on' : 'off');
    set({ scholarSearchEnabled: enabled });
  },
  setMcpEnabled: (enabled) => {
    appSettings.setItem(MCP_KEY, enabled ? 'on' : 'off');
    set({ mcpEnabled: enabled });
  },
  setPanelOpen: (open, nodeId) => set((state) => ({ attachmentTarget: null, panelOpen: open, panelNodeId: open ? nodeId ?? state.panelNodeId : null, panelApprovalId: undefined })),
  setPanelWidth: (w) => set({ panelWidth: w }),
  visionModelPref: appSettings.getItem('thoughtdag.visionModel') || 'auto',
  setVisionModelPref: (id) => {
    appSettings.setItem('thoughtdag.visionModel', id);
    set({ visionModelPref: id });
  },
  searchEnginePref: appSettings.getItem('thoughtdag.searchEngine') || 'server',
  setSearchEnginePref: (id) => {
    appSettings.setItem('thoughtdag.searchEngine', id);
    set({ searchEnginePref: id });
  },
  anysearchKey: isViewerMode ? '' : appSettings.getItem('thoughtdag.anysearchKey') || '',
  setAnysearchKey: (key) => {
    if (isViewerMode) return;
    if (key) appSettings.setItem('thoughtdag.anysearchKey', key);
    else appSettings.removeItem('thoughtdag.anysearchKey');
    set({ anysearchKey: key });
  },
  memoryEnabled: appSettings.getItem('thoughtdag.memoryEnabled') !== 'off',
  setMemoryEnabled: (on) => {
    appSettings.setItem('thoughtdag.memoryEnabled', on ? 'on' : 'off');
    set({ memoryEnabled: on });
    if (!on) cancelContextJobs('memory');
  },
  memories: (() => {
    try {
      const raw = appSettings.getItem('thoughtdag.memory');
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) return parsed;
    } catch { /* fresh start */ }
    return [];
  })(),
  setMemories: (entries) => {
    appSettings.setItem('thoughtdag.memory', JSON.stringify(entries));
    set({ memories: entries });
  },
  profile: (() => {
    const empty = { preferences: { text: '', updatedAt: null, changelog: [] }, identity: { text: '', updatedAt: null, changelog: [] } };
    try { const raw = appSettings.getItem('thoughtdag.profile'); const p = raw ? JSON.parse(raw) : null; return p && typeof p === 'object' ? { ...empty, ...p } : empty; } catch { return empty; }
  })(),
  setProfile: (p) => { appSettings.setItem('thoughtdag.profile', JSON.stringify(p)); set({ profile: p }); },
  memoryInbox: (() => { try { const raw = appSettings.getItem('thoughtdag.memoryInbox'); const v = raw ? JSON.parse(raw) : null; return Array.isArray(v) ? v : []; } catch { return []; } })(),
  setMemoryInbox: (items) => { appSettings.setItem('thoughtdag.memoryInbox', JSON.stringify(items)); set({ memoryInbox: items }); },
  memoryManagerOpen: false,
  highlightsOverviewOpen: false,
  setHighlightsOverviewOpen: (open) => set({ highlightsOverviewOpen: open }),
  materialsOverviewOpen: false,
  setMaterialsOverviewOpen: (open) => set({ materialsOverviewOpen: open }),
  timelineOverviewOpen: false,
  setTimelineOverviewOpen: (open) => set({ timelineOverviewOpen: open }),
  setMemoryManagerOpen: (open) => set({ memoryManagerOpen: open }),
  releaseNotesOpen: false,
  setReleaseNotesOpen: (open) => set({ releaseNotesOpen: open }),
  pluginUpdate: null,
  setPluginUpdate: (u) => set({ pluginUpdate: u }),
  harnessHost: null,
  setHarnessHost: (h) => set({ harnessHost: h }),
  apiKeyModalOpen: false,
  apiKeyModalSection: 'general',
  visualPreview: null,
  setVisualPreview: visualPreview => !window.frameElement?.hasAttribute('data-visual-frame') && set(visualPreview
    ? { visualPreview, apiKeyModalOpen: false, connectionEntry: undefined, officeSettingsOrigin: undefined }
    : { visualPreview: null }),
  openOfficeSettings: origin => !inVisualFrame() && set({
    apiKeyModalOpen: true, apiKeyModalSection: 'office', officeSettingsOrigin: origin, connectionEntry: undefined,
  }),
  setApiKeyModalOpen: (open, section, entry) => !inVisualFrame() && set(state => ({
    apiKeyModalOpen: open, apiKeyModalSection: open ? section ?? 'apis' : state.apiKeyModalSection,
    connectionEntry: open ? entry : undefined, officeSettingsOrigin: open && state.apiKeyModalOpen ? state.officeSettingsOrigin : undefined,
  })),
  modelPickerPing: 0,
  searchHitIds: null,
  setSearchHitIds: (ids) => set({ searchHitIds: ids }),
  pingModelPicker: () => set((s) => ({ modelPickerPing: s.modelPickerPing + 1 })),
  autoBackupDir: null,
  setAutoBackupDir: (name) => set({ autoBackupDir: name }),
  lastAutoBackupAt: null,
  setLastAutoBackupAt: (t) => set({ lastAutoBackupAt: t }),
  backupDialogOpen: false,
  arrivalFocusNodeId: null,
  setArrivalFocusNodeId: (id) => set({ arrivalFocusNodeId: id }),
  condenseDialogOpen: false,
  setCondenseDialogOpen: (v) => set({ condenseDialogOpen: v, ...(v ? {} : { condenseHighlightIds: [] }) }),
  condenseHighlightIds: [],
  setCondenseHighlightIds: (ids) => set({ condenseHighlightIds: ids }),
  condenseRun: { status: 'idle', current: 0, total: 0, streaming: '', originalIds: [], resultIds: [] },
  setCondenseRun: (patch) => set((s) => ({ condenseRun: { ...s.condenseRun, ...patch } })),
  apiKeyPresetHint: null,
  setApiKeyPresetHint: (id) => set({ apiKeyPresetHint: id }),
  oauthMintedKey: null,
  setOauthMintedKey: (key) => set({ oauthMintedKey: key }),
  beaconNodeId: null,
  setBeaconNodeId: (id) => set({ beaconNodeId: id }),
  setBackupDialogOpen: (v) => set({ backupDialogOpen: v }),
  shareDialogOpen: false,
  setShareDialogOpen: (open) => set({ shareDialogOpen: open }),
  viewerLoadError: false,
  setViewerLoadError: (v) => set({ viewerLoadError: v }),
  readerNodeId: null,
  readerAttachmentId: null,
  readerJump: null,
  readerConversationTurn: undefined,
  setReaderNodeId: (id, jump) => set(state => ({ ...(id && { attachmentTarget: null }), readerNodeId: id, readerJump: id ? (jump ?? null) : null,
    readerConversationTurn: id ? jump?.conversationTurn : undefined,
    // An explicitly addressed node-body mark must not inherit a previous file selection.
    readerAttachmentId: id && !jump?.conversationTurn ? (jump?.attachmentId ?? (jump?.rulerMark ? '' : id === state.readerNodeId ? state.readerAttachmentId : null)) : null })),
  readerMode: appSettings.getItem('thoughtdag.readerMode') === 'full' ? 'full' : 'dock',
  readerWidth: (() => { const raw = appSettings.getItem('thoughtdag.readerWidth'); const n = raw ? parseInt(raw, 10) : NaN; return Number.isFinite(n) ? n : READER_DEFAULT_WIDTH; })(),
  setReaderMode: (mode) => { appSettings.setItem('thoughtdag.readerMode', mode); set({ readerMode: mode }); },
  setReaderWidth: (w) => set({ readerWidth: w }),
  drafts: {},
  questionExecutionDrafts: {},
  setQuestionExecutionDraft: (key, selection) => set(state => {
    if (state.questionExecutionDrafts[key] === selection) return state;
    const drafts = { ...state.questionExecutionDrafts };
    if (selection) drafts[key] = selection;
    else delete drafts[key];
    return { questionExecutionDrafts: drafts };
  }),
  setDraft: (key, text, keepEmpty = false) => set((s) => {
    if (!text && !keepEmpty) {
      if (!(key in s.drafts)) return s;
      const next = { ...s.drafts };
      delete next[key];
      return { drafts: next };
    }
    return { drafts: { ...s.drafts, [key]: text } };
  }),
  setAnnotationsHidden: (hidden) => {
    appSettings.setItem(HIDE_ANNOTATIONS_KEY, hidden ? 'yes' : 'no');
    set({ annotationsHidden: hidden });
  },
  setWheelPans: (pans) => {
    try { appSettings.setItem(WHEEL_PANS_KEY, pans ? 'on' : 'off'); } catch { /* the choice still holds for this session */ }
    set({ wheelPans: pans });
  },
  setSelectedModel: model => {
    const mode = modelExecutionKind(model) === 'api' ? 'chat' : 'agent';
    set(saveAnswerDefaults({ ...get().answerDefaults, mode, [mode]: model }));
  },
  setAgentEffortDefault: (runtime, level, provider) => {
    set(saveAgentEffortDefaults(withAgentEffortDefault(get().agentEffortDefaults, runtime, level, provider)));
  },
  resetAgentEffortDefaults: (runtimes) => {
    const next = { ...get().agentEffortDefaults };
    for (const runtime of runtimes) delete next[runtime];
    set(saveAgentEffortDefaults(next));
  },
})));

// Debug: expose the UI store for screenshot/e2e scripts (DEV only)
if (import.meta.env.DEV && typeof window !== 'undefined') {
  Object.assign(window, { __ui: useUiStore });
}

let toastCounter = 0;

/** Show a toast and return its id for dismissal. A duration of 0 keeps it visible until dismissed. */
export function toast(kind: ToastItem['kind'], message: string, duration = 5000, action?: ToastItem['action']): string {
  const id = `toast-${++toastCounter}`;
  useUiStore.setState((s) => ({ toasts: [...s.toasts, { id, kind, message, action }] }));
  if (duration > 0) {
    setTimeout(() => useUiStore.getState().dismissToast(id), duration);
  }
  return id;
}

/** Promise-style in-app replacement for window.confirm(). */
export function confirmDialog(opts: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => {
    // A newer request supersedes an unresolved one.
    useUiStore.getState().confirmRequest?.resolve(false);
    useUiStore.setState({ confirmRequest: { ...opts, resolve } });
  });
}

export function confirmDeletion(opts: Pick<ConfirmRequest, 'title' | 'excerpt' | 'message' | 'confirmLabel'>): Promise<boolean> {
  return confirmDialog({ confirmLabel: t('common.delete'), ...opts, danger: true, initialFocus: 'confirm' });
}

// DEV hook for e2e: a bare-path dynamic import of this module forks a
// second instance once HMR has stamped the page's copy with ?t= —
// setPanelOpen on the orphan does nothing. Tests must use window.__ui.
if (import.meta.env.DEV) {
  Object.assign(window, { __ui: useUiStore });
}

/** The recall settings an ask starts with: the composer menu's one-ask override where set, else the
 *  defaults (the judge page's). The ask spends the override, so the next ask is back on the defaults. */
export function recallSnapshot(): { recall: boolean; recallReach: 'light' | 'deep' | 'full'; recallScale: 'lean' | 'standard' | 'generous' } {
  const s = useUiStore.getState();
  const o = s.recallOverride;
  if (o) useUiStore.setState({ recallOverride: null });
  return { recall: usesRecall(s, o?.enabled), recallReach: o?.reach ?? s.recallReach, recallScale: o?.scale ?? s.recallScale };
}
