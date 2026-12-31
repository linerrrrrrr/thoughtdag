// The desktop shell's preload bridge (desktop/preload.js). Absent on the
// web app — presence of window.desktop IS the "running in the shell" test.
// Methods beyond checkForUpdates are optional: an older shell may pair with
// a newer page during dev; the page degrades to the shell's own dialogs.
interface DesktopUpdateEvent {
  kind: 'available' | 'downloading' | 'ready' | 'latest' | 'check-failed' | 'download-failed' | 'dev';
  version?: string;
  percent?: number;
}

interface WaitingNotice {
  token: string;
  request: import('./types').ApprovalRequest;
  draft: import('./components/ui/ApprovalPrompt').ApprovalDraft;
  count: number;
  lang: import('./i18n').Lang;
  theme: 'light' | 'dark';
}

type WaitingAction = { token: string } & (
  | { type: 'dismiss' | 'open' }
  | { type: 'draft'; draft: WaitingNotice['draft'] }
  | { type: 'answer'; answer: import('./lib/api').QuestionAnswer; allowDir?: string }
);

interface DesktopBridge {
  offlineEvaluation?: boolean;
  initializeDocxView?: (id: string, origin: string) => Promise<void>;
  startupLighting?: 'light' | 'dark' | 'system';
  onStartupStage?: (callback: (stage: 'check' | 'build' | 'server' | 'load') => void) => void;
  setStartupLighting?: (lighting: 'light' | 'dark' | 'system') => Promise<void>;
  pageZoom?: { factor: () => number; step: (direction: -1 | 0 | 1) => void };
  closeWindow?: () => Promise<void>;
  waitForCloseIntent?: () => Promise<'close' | 'restart' | null>;
  showWindow?: () => void;
  setWaiting?: (notice: WaitingNotice | null) => void;
  onWaitingAction?: (cb: (action: WaitingAction) => void) => () => void;
  getPathForFile?: (file: File) => string;
  fileClipboard?: (paste?: boolean) => Promise<boolean>;
  checkForUpdates: () => Promise<void>;
  downloadUpdate?: () => Promise<void>;
  installUpdate?: () => Promise<void>;
  onUpdateEvent?: (cb: (e: DesktopUpdateEvent) => void) => void;
  /** Windows and Linux shells only: whether closing the window keeps the app in the tray; `on` sets it, `labels` name the tray menu. */
  tray?: (req?: { on?: boolean; labels?: { open: string; quit: string } }) => Promise<{ closeToTray: boolean }>;
}

// Fenced read-only access to runtime records used by agent nodes.
interface SessionRoot {
  key: string;
  path: string;
  builtin: boolean;
  exists: boolean;
}

interface DesktopSessionsBridge {
  roots: () => Promise<SessionRoot[]>;
  list: (rootKey: string) => Promise<{ rel: string; size: number; mtime: number }[]>;
  read: (rootKey: string, rel: string) => Promise<string>;
  openInCli: (runner: string, cwd: string | null, sessionId: string, mode: 'terminal') => Promise<{ opened: boolean; via: 'app' | 'terminal' | ''; command: string }>;
  codexThreadRead?: (threadId: string) => Promise<unknown | null>;
  openCodexThread?: (threadId: string) => Promise<boolean>;
}

interface DesktopNavigationBridge {
  onOpen(cb: (url: string) => void): void;
  pending(): Promise<string | null>;
}

interface LocalFileResult {
  ok: boolean;
  kind?: 'dir' | 'file';
  /** The request was handed to the system; this does not attest window visibility. */
  opened?: 'viewer' | 'finder';
  reason?: string;
  message?: string;
  text?: string;
  truncated?: boolean;
}

/** Local paths a response mentions, opened on this machine. */
interface DesktopLocalBridge {
  codexVisual?(request: { path: string; threadId: string }): Promise<string | null>;
  open(path: string): Promise<LocalFileResult>;
  reveal?(path: string): Promise<LocalFileResult>;
  read?(path: string, format?: 'html'): Promise<LocalFileResult>;
  /** data URL for an image file (images only, bounded), null otherwise */
  image(path: string): Promise<string | null>;
}

/** The canvas's own source record for the why layer, kept by the shell
 *  under <thoughtdag home>/canvases/. */
interface DesktopCanvasBridge {
  write(projectId: string, json: string): Promise<{ ok: boolean; file?: string; reason?: string }>;
  remove(projectId: string): Promise<{ ok: boolean }>;
}

/** An agent runtime the shell can hand a turn to (Pi today): its models,
 *  a run on a working directory, the run's events, an abort. */
interface DesktopAgentModel {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
  vision: boolean;
  /** the effort levels the runtime accepts for this model, in its own words (read from the CLI); empty = none */
  efforts?: string[];
  /** the runtime's own default among them, when it says */
  defaultEffort?: string | null;
  supportsFast?: boolean;
  defaultFast?: boolean;
  authKind?: 'account' | 'api';
}

interface AgentConnectionStatus {
  kind: 'account' | 'api' | 'signedOut';
  service?: string;
  plan?: string;
  email?: string;
}

interface DesktopAgentRunRequest {
  /** Passed directly to the trusted local host. Never included in node/session data. */
  apiConnection?: import('./lib/agents/api-connection').AgentApiBinding;
  /** Chat has no agent workspace. The host supplies a fresh, restricted thread. */
  codexChat?: { messages: { role: 'user' | 'assistant' | 'system'; content: string }[]; explicitContextOnly: boolean; effort?: string };
  queueRun?: import('./lib/prompt-queue/types').RunIdentity;
  /** Inherit the installed runtime's permissions unless the canvas selects an override. */
  nativePermissions?: boolean;
  /** The explicit mode for this runtime, independent of other runtimes sharing the same cwd. */
  permissionMode?: import('./types').AgentPermissionMode;
  /** User-selected directories in addition to the host-managed canvas workspace. */
  additionalDirectories?: string[];
  /** Canvas Codex runs pass their permission mode directly, leaving their external folder unmanaged. */
  codexWorkspace?: { permissionMode: import('./types').AgentPermissionMode; explicitContextOnly?: boolean };
  /** This run has a live canvas that can handle native node tool calls. */
  canvasTools?: boolean;
  canvasFiles?: boolean;
  reviewOffice?: boolean;
  /** Per-attachment directories; the host validates them under its own managed storage root. */
  managedFileDirs?: string[];
  canvasFileScope?: { canvasId: string; namespace: string; nodeNumber?: number };
  /** which runtime runs the turn (default: pi) */
  runtime?: 'pi' | 'codex' | 'claude-code' | 'copilot';
  /** absolute working directory the agent runs in */
  cwd: string;
  prompt: string;
  /** Structured model-visible history, never concatenated into prompt. */
  codexHistory?: import('./lib/agents/codex-history').CodexHistoryRequest;
  instructions?: string;
  images?: { type: 'image'; data: string; mimeType: string }[];
  /** continue this session file (absolute path) instead of opening a fresh one */
  sessionPath?: string;
  /** branch the current session at this entry (with sessionPath) */
  forkEntryId?: string;
  /** Resume in place only while the transcript still ends at this entry. */
  expectedTailEntryId?: string;
  model?: { provider: string; id: string };
  /** an effort level in the runtime's own words (one it listed for the model); absent or unknown = the runtime's default */
  effort?: string;
  /** Per-turn speed override for a model that advertises Fast. */
  fast?: boolean;
  thinkingLevel?: string;
  /** rules this conversation already allowed for good (the `rule` of earlier approvals): a matching ask is allowed without asking, on the record */
  allowRules?: string[];
}

interface DesktopAgentsBridge {
  /** Whether the host can pick and receive additional folders. */
  capabilities?: { nativePicker: boolean; additionalDirectories?: boolean; copilot?: boolean };
  /** where the runtime's binary is, or null when not installed */
  available(): Promise<Record<string, string | null>>;
  codexUsage?(): Promise<import('./lib/agents/codex-usage').CodexUsage | null>;
  models(runtime?: 'pi' | 'codex' | 'claude-code' | 'copilot'): Promise<{ installed: boolean; models: DesktopAgentModel[]; default: string | null; localChat?: boolean; bundled?: boolean; connection?: AgentConnectionStatus; apiConnections?: boolean; thinkingLevel?: string | null; /** where the host looked, when the CLI was not found (PATH, the login shell's PATH, the usual homes) */ searched?: string[]; error?: string }>;
  /** resolves with the run id at once; events follow through onEvent */
  run(request: DesktopAgentRunRequest): Promise<string>;
  abort(runId: string): Promise<boolean>;
  steer?(runId: string, prompt: string): Promise<boolean>;
  guidanceCapabilities?(): Promise<{ version: number; managedAttachments: boolean }>;
  guidanceSend?(request: import('./lib/prompt-queue/types').GuidanceRequest): Promise<import('./lib/prompt-queue/types').GuidanceReceipt>;
  guidanceReceipt?(request: import('./lib/prompt-queue/types').GuidanceLookup): Promise<import('./lib/prompt-queue/types').GuidanceReceipt>;
  /** the shell-managed working directory of a canvas, created on demand */
  workspace(canvasId: string): Promise<string>;
  canvasWorkspace?(canvasId: string, namespace: string, canvasName?: string, purpose?: 'agent' | 'rename'): Promise<string>;
  /** A person's answer or the owning canvas's native tool result. */
  answer(runId: string, requestId: string, response: { confirmed: boolean; scope?: 'session' } | { value: string } | { answers: { id: string; selected: string[]; custom?: string }[] } | { cancelled: true } | { success: boolean; text: string }): Promise<boolean>;
  /** a folder picked in the system dialog, or null */
  pickCwd(): Promise<string | null>;
  /** the boundary guard's tuning for a working directory */
  guardWrite(cwd: string, config: { mode: 'ask' | 'auto' | 'allow'; allow: string[] }): Promise<boolean>;
  /** the canvas's materials written under <cwd>/.thoughtdag/materials */
  writeMaterials(cwd: string, files: { name: string; content: string; encoding?: 'utf8' | 'base64' }[]): Promise<{ dir: string | null; written: string[] }>;
  managedDocument?: (request: import('./lib/managed-document-file').HostDocumentRequest) => Promise<import('./lib/managed-document-file').HostDocumentResponse>;
  /** the local backup, written by the HOST instead of the browser.
   *
   *  The File System Access API is a browser capability: it needs a handle,
   *  which only lives in the page that asked for it. Chromium's directory
   *  picker never returns inside the harness's Windows frame (#66), so the
   *  canvas cannot hold a handle there. When the host offers this call, the
   *  backup stores a plain PATH string instead and the host writes the file
   *  — no handle, no permission prompt at boot.
   *
   *  Absent on every host that cannot write files (the plain web app), which
   *  is exactly the signal to stay on the handle path. */
  backupJson?(dir: string, name: string, json: string): Promise<{ file: string }>;
  onEvent(cb: (payload: { runId: string; event: Record<string, unknown> & { type: string } }) => void): void;
}

// ── the why layer: what was asked, answered and remembered across the local agents ──
/** One hit of find: a turn of a session, or an entry of a memory file. */
interface WhyFindHit {
  kind: 'turn' | 'memory';
  session: string;
  runner: 'claude-code' | 'codex' | 'dsh' | 'pi' | 'thoughtdag';
  title: string;
  /** the project the hit is about: the session's cwd, or a memory entry's own */
  cwd: string;
  file: string;
  turn: number;
  at: string | null;
  where: 'Q' | 'A' | 'M';
  snippet: string;
  open: string;
}
interface WhyFindResult { phrase: string; turns: number; sessions: number; hits: WhyFindHit[] }
/** One turn as a full-reach recall sees it: the head of its question and answer, no phrase needed. */
interface WhyTurnHead { kind: 'turn' | 'memory'; session: string; runner: WhyFindHit['runner']; title: string; cwd: string; file: string; turn: number; at: string | null; q: string; a: string; open: string }
/** One turn (or memory entry) in full. */
interface WhyRecalledTurn {
  kind: 'turn' | 'memory';
  runner: WhyFindHit['runner'];
  session: string;
  title: string;
  turn: number;
  at?: string;
  file: string;
  cwd: string;
  question: string;
  response: string;
  tools: { name: string; op?: string; paths?: string[]; call?: string }[];
}
interface WhyMemoryFile { id: string; runner: WhyFindHit['runner']; file: string; title: string; cwd: string; entries: number; mtime: number; headings: string[] }
interface DesktopWhyBridge {
  status(): Promise<{ available: boolean; home?: string; error?: string }>;
  find(phrase: string, opts?: { scope?: 'q' | 'a' | 'm' | 'all'; limit?: number; cwd?: string }): Promise<WhyFindResult>;
  /** every turn the index knows, newest first (limit 0 = the count alone) */
  turns(opts?: { offset?: number; limit?: number; head?: number }): Promise<{ total: number; turns: WhyTurnHead[]; /** a count asked of a stale index: the rebuild runs in the background, ask again later */ refreshing?: boolean }>;
  recall(session: string, turn: number): Promise<WhyRecalledTurn>;
  memories(): Promise<WhyMemoryFile[]>;
  /** near words from the indexed text for a mistyped term */
  suggest(term: string, k?: number): Promise<WhySuggestions>;
  /** the topic table, its counts, and the labelling job's state */
  topics(): Promise<WhyTopics>;
  setTopics(topics: { id?: string; name: string; description?: string }[]): Promise<WhyTopic[]>;
  /** label every unlabelled turn with the judge, in the background; the judge's key rides in `call` and is not kept */
  labelStart(call: WhyJudgeCall, opts?: { batch?: number; max?: number }): Promise<WhyLabelStatus>;
  labelStop(): Promise<WhyLabelStatus>;
  /** turns labelled with any of these topics */
  byTopic(ids: string[], opts?: { minP?: number; limit?: number }): Promise<{ hits: (WhyFindHit & { topics: Record<string, number> })[]; total: number }>;
  /** a spread of past questions, for proposing topics */
  sample(n?: number): Promise<string[]>;
  /** every topic's document state */
  dossiers(): Promise<WhyDossierSummary[]>;
  dossier(topicId: string): Promise<WhyDossier | null>;
  /** `consumePending` names the inbox facts an update read; they leave, later filings stay */
  setDossier(topicId: string, d: Partial<WhyDossier> & { consumePending?: string[] }): Promise<WhyDossier>;
  deleteDossier(topicId: string): Promise<void>;
  /** file a fact for a later merge */
  dossierPending(topicId: string, item: { text: string; from?: string }): Promise<WhyDossier>;
  /** the topic's labelled turns the document has not read, with excerpts */
  dossierNewTurns(topicId: string, opts?: { limit?: number }): Promise<{ hits: (WhyFindHit & { topics: Record<string, number> })[]; excerpts: { key: string; q: string; a: string }[]; total: number }>;
}
interface WhyDossierSentence { text: string; src: string[] }
interface WhyDossierSource { session: string; turn: number; runner: string; title: string; at: string | null; open: string; kind: 'turn' | 'memory' }
interface WhyDossier {
  topicId: string;
  sections: { what: WhyDossierSentence[]; decisions: WhyDossierSentence[]; now: WhyDossierSentence[]; open: WhyDossierSentence[] };
  sources: Record<string, WhyDossierSource>;
  covered: string[];
  pending: { id: string; text: string; at: string; from?: string }[];
  changelog: { at: string; note: string }[];
  builtAt: string | null;
  updatedAt: string;
}
interface WhyDossierSummary { topicId: string; name: string; built: boolean; builtAt: string | null; updatedAt: string; lead: string; sentences: number; covered: number; pending: number; newTurns: number; labeled: number }
interface WhyTopic { id: string; name: string; description: string }
interface WhyLabelStatus { running: boolean; done: number; total: number; labeled: number; errors: number; startedAt: string | null; finishedAt: string | null; lastError: string | null; stopRequested: boolean }
interface WhyTopics { topics: (WhyTopic & { count: number })[]; labeled: number; turns: number; runners?: WhyFindHit['runner'][]; status: WhyLabelStatus }
interface WhyJudgeCall { url: string; headers: Record<string, string>; model?: string; wrap?: 'cloudflare' }
interface WhySuggestions { term: string; known: number; suggestions: { term: string; count: number; distance: number }[] }

interface Window {
  /** Only the independent notification window receives this restricted bridge. */
  waitingPopup?: {
    onRequest(cb: (notice: WaitingNotice) => void): () => void;
    resize(token: string, height: number): void;
    act(action: WaitingAction): void;
  };
  desktop?: DesktopBridge;
  desktopWhy?: DesktopWhyBridge;
  desktopSessions?: DesktopSessionsBridge;
  desktopNavigation?: DesktopNavigationBridge;
  desktopLocal?: DesktopLocalBridge;
  desktopCanvas?: DesktopCanvasBridge;
  desktopAgents?: DesktopAgentsBridge;
}
