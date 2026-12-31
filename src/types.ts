import type { Node, Edge } from '@xyflow/react';

export interface PdfAnnotation {
  id: string;
  /** Native PDF annotations belong to a page. One comment may cover several. */
  commentGroupId?: string;
  /** The original /Annots entry is retained when the PDF is written. */
  native?: {
    index: number;
    ref?: string;
    name?: string;
    author?: string;
    opacity?: number;
    /** Non-axis-aligned quadrilaterals in normalized viewport coordinates. */
    quads?: number[][];
  };
  kind?: 'note' | 'highlight';
  page: number;
  rects: [number, number, number, number][];
  text?: string;
  /** The selection used the fitted text layer. Never reposition it on a later device. */
  textAligned?: true;
  comment?: string;
  color: string;
  createdAt: string;
}

export interface Attachment {
  id: string;
  /** Conversation used to resume a side card. This does not grant model context. */
  cardThreadId?: string;
  name: string;
  type: string; // MIME type
  size: number;
  /** Persisted reading mode for this node's document. Older attachments open normally. */
  documentFrozen?: boolean;
  /** Last synchronized content digest of the application-owned working file. */
  nodeFileRevision?: string;
  /** First attachment bound to this canvas file. Copies receive their own identity. */
  officeFileId?: string;
  officeNodeId?: string;
  /** Compact navigation index derived from the last saved workbook or presentation. */
  officeIndex?: import('./lib/office-index').OfficeOverview;
  /** Relative working path carried in portable canvas backups. */
  treePath?: string;
  opaqueFile?: boolean;
  /** Aligned speech in the original media timebase, in seconds. */
  transcript?: import('./lib/video').Cue[];
  mediaRevision?: string; // stable across vault moves and portable backups
  mediaDuration?: number; // seconds from the media container
  videoChunks?: string[]; // vault ids for large media
  videoParts?: string[]; // portable exports only
  /** Immutable PDF bytes; embedded copies are only used in portable backups. */
  pdfFileRevision?: string;
  pdfFileContent?: string;
  /** Canvas marks already present in the current PDF file. */
  pdfSavedAnnotations?: PdfAnnotation[];
  /** Old project snapshots predate native highlight indexing. */
  pdfHighlightsIndexed?: true;
  addedAt?: string; // ISO timestamp: when this material entered the canvas (thinking-timeline raw data)
  content: string; // base64 for images, raw text for text files; '' for vaulted PDFs
  /** Bulky payload lives in the attachment vault, not here —
      read through loadAttachmentContent(). Exports inline it back. */
  contentInVault?: boolean;
  contentVaultId?: string; // immutable original payload ID when distinct from this attachment ID
  thumbnailUrl?: string; // data URL for image preview
  extractedText?: string; // companion text (PDF extraction / image auto-understanding)
  editedText?: string; // saved Markdown working copy; never overwrites the original or extraction
  documentHtml?: string; // sanitized DOCX body, including embedded images; original bytes remain separate
  docxPaper?: import('./lib/docx-paper').DocxPaper;
  docxPreviewTables?: import('./lib/docx-preview-tables').DocxPreviewTable[];
  editedHtml?: string; // saved rich-text working copy; editedText is its model-readable projection
  /** Immutable Office revision. Keep the legacy field names for portable backups and undo. */
  editedDocxRevision?: string;
  /** Native revision bytes are inlined only for self-contained imports and exports. */
  editedDocxContent?: string;
  editedDocxSavedAt?: string;
  /** Archived pre-native working copy; never used as the current DOCX or model text. */
  legacyDocumentHtml?: string;
  legacyDocumentText?: string;
  pdfAnnotations?: PdfAnnotation[]; // local original-page marks; never included in model text implicitly
  /** Canvas-only reading marks, keyed by the Office package revision that produced the pages. */
  officeReadingMarks?: Record<string, PdfAnnotation[]>;
  /** Reading positions of explicit highlights in the saved document body. */
  documentHighlights?: DocumentHighlight[];
  /** Paragraph headings from the original or last committed DOCX main story. */
  docxChapters?: import('./lib/docx-chapters').DocxChapter[];
  /** Confirmed boundaries into the saved reading copy, independent of the original bytes. */
  readingStructure?: import('./lib/structure/model').Structure;
  extractedBy?: string; // which model produced extractedText (extraction provenance)
  pageImages?: string[]; // rendered page images as base64 PNG (PDF)
  /** a notebook's figures, in output order — the image channel of a .ipynb
      (its extractedText names them [figure N]) */
  figures?: { data: string; mimeType: string }[];
  numPages?: number; // PDF page count
  renderMode?: 'full' | 'text-only'; // PDF, image or notebook: include the pictures or text only
  isExtracting?: boolean; // PDF extraction in progress
  digest?: string; // reader's guided digest (markdown, with (p.N) anchors)
  digestBy?: string; // model that wrote the digest
  /** Footprint of an imported tool call: the files it touched and what it
      did to them — the why layer's join key (path → the turns that touched
      it). Set by the session adapters, never by hand. */
  paths?: string[];
  op?: ToolOp;
}

export interface DocumentHighlight {
  /** Adjacent paragraphs selected by one native highlighter gesture share one canvas endpoint. */
  strokeId?: string;
  /** Neighboring saved text disambiguates repeated highlights in a frozen projection. */
  prefix?: string;
  suffix?: string;
  /** Body paragraph and UTF-16 range for a native editing session. Older files use text and fraction. */
  anchor?: { blockId: string; start: number; end: number };
  id: string;
  text: string;
  color: string;
  fraction: number;
}

/** What a tool call DID, classified from its name across runners. */
export type ToolOp = 'read' | 'write' | 'edit' | 'run' | 'search' | 'fetch' | 'agent' | 'other';

/** One word of a ladder's abstract; `space` when the source had whitespace after it. */
export interface LadderToken { t: string; space?: boolean }
/** A ladder level item: an index into the abstract's tokens, or a free-text word (a written level, or a local ladder's), carrying its trailing space. */
export type LadderItem = number | string;
/** Nested summaries for one answer version: topic ⊂ takeaway ⊂ brief (written by the model, seeing the thread) ⊂ abstract (sentences of the answer, verbatim). */
export interface Ladder {
  tokens: LadderToken[];
  /** the abstract: whole sentences of the answer, verbatim, in order */
  abstract: string;
  /** which sentences of the answer (by index in lib/ladder sentencesOf) */
  sentences: number[];
  brief: LadderItem[];
  takeaway: LadderItem[];
  topic: LadderItem[];
  /** the model that selected */
  model?: string;
  /** what the selection could see: the compiled conversation, the thread's own ladders, or this answer alone */
  context?: 'full' | 'thread' | 'none';
  /** the epistemic move the writing model saw (a judge may still decide the plaque's type) */
  move?: 'insight' | 'ruleout' | 'decision' | 'pivot' | 'open';
  /** the answer was judged a revision of its parent's (most sentences shared) */
  revision?: boolean;
}

export interface Highlight {
  id: string;
  text: string;
  /** A selection wholly inside a preformatted block, separate from identical prose. */
  codeBlock?: boolean;
  /** Conversation marks without a source belong to the answer in older canvases. */
  source?: 'question';
  /** Queued record ID or activity-prefixed ID of an appended manual instruction. */
  guidanceId?: string;
  /** A passage marked in one attachment's reading view. Older marks are node-scoped. */
  attachmentId?: string;
  /** Original HTML may contain passages absent from the extracted copy. */
  htmlAnchor?: { page?: number; fraction: number; occurrence?: number };
  /** Rendered file previews can differ from the extracted text. Keep their place outside the file's annotations. */
  previewAnchor?: { revision: string; fraction: number; occurrence: number; page?: number; firstPageLength?: number };
  at?: string; // ISO timestamp: when the user marked it (thinking-timeline raw data)
}

/** A web source the model consulted while generating a response. */
/** The agent runtimes the desktop shell can run a turn on. */
export type AgentRuntime = 'pi' | 'codex' | 'claude-code' | 'copilot';

/** An agent runtime asking the person whether one action may proceed —
    shown on the node while the turn waits. */
export interface ApprovalRequest {
  id: string;
  /** what is being asked: a yes/no (the default), a pick, a line, a text, or
      a form of several questions answered together */
  kind?: 'confirm' | 'select' | 'input' | 'editor' | 'form';
  options?: string[];
  /** the form's questions (kind 'form') */
  questions?: FormQuestion[];
  placeholder?: string | null;
  prefill?: string | null;
  /** the tool the runtime is deciding about (its own name) */
  toolName: string;
  callId: string | null;
  /** the runtime's or a policy hook's human-readable reason */
  reason: string | null;
  /** the call as the canvas already shows it: tool name and its one-line query */
  name: string;
  query: string;
  /** the full arguments, serialized, when the runtime supplied them */
  arguments: string | null;
  askedAt: string;
  /** set the moment the person clicks, before the runtime confirms */
  answered?: ApprovalOutcome;
  /** where the answer goes: a desktop runtime's run, else the harness bridge */
  channel?: { runId: string };
  /** the paths outside the working directory this step reaches for */
  paths?: string[];
  /** a directory the person can allow from now on, instead of once */
  suggest?: string | null;
  /** what "allow for this conversation" would cover, as the runtime names it
      (opaque; a later turn with the same rule is allowed without asking).
      Absent when the runtime offers no standing allowance for this ask. */
  rule?: string | null;
  /** the runtime decided from a standing rule of this conversation; nobody was asked */
  auto?: boolean;
}

/** One question of an agent's form: options to pick (one, or several when
    `multiSelect`), each with an optional explanation, and a line of the
    person's own words where the runtime takes one. No options = text only. */
export interface FormQuestion {
  id: string;
  question: string;
  /** a short label above the question */
  header?: string;
  /** what the question is about at length, e.g. a plan under review */
  detail?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
  /** the runtime accepts an answer in the person's own words */
  custom?: boolean;
  /** the answer is a secret (masked while typed, kept out of the record) */
  secret?: boolean;
}

/** The person's answer to one form question: the picked labels, and/or their own words. */
export interface FormAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

/** How freely the agents a canvas starts may act: ask before risky steps,
    let the runtime's own review decide, or ask nothing. */
export type AgentPermissionMode = 'native' | 'ask' | 'auto' | 'allow';

/** One tool call of a running agent turn, as the node shows it live. */
/** One thing recall brought into a node's context: a turn of some agent's
    session or an entry of a memory file, quoted verbatim (clipped), with its
    price and source. Excluded items stay listed but leave the prompt. */
export interface RecallItem {
  /** a dossier item: the topic's maintained document, brought in whole */
  dossier?: { topicId: string; name: string; updatedAt: string; sourceSessions?: string[] };
  id: string;
  kind: 'turn' | 'memory';
  runner: string;
  session: string;
  turn: number;
  title: string;
  at?: string;
  cwd: string;
  file: string;
  open: string;
  /** the words of the question that found it */
  matched: string[];
  text: string;
  tokens: number;
  excluded?: boolean;
  /** the judge's probability that this bears on the question, when a judge ranked the pool */
  relevance?: number;
  /** the condensed card a cheap model wrote for this turn (cached); the model reads it instead of the text */
  card?: string;
  cardTokens?: number;
  /** the topics this item was reached by (names), when recall matched by topic */
  topics?: string[];
}

/** How one recall ran: what it corrected, who ranked, how wide it looked. */
export interface RecallMeta {
  corrections: { from: string; to: string; p?: number }[];
  judge?: { provider: string; model: string; calibrated: boolean };
  judgeError?: string;
  /** candidates considered, and hits the index reported in total */
  pool: number;
  total: number;
  /** candidates the judge held irrelevant (below the floor) */
  dropped?: number;
  /** candidates the judge found only somewhat relevant, not brought in; one click brings them */
  heldBack?: { session: string; turn: number; relevance: number; open: string }[];
  /** the token budget this recall worked within */
  budget?: number;
  /** the topics the judge held the question to be about, whose turns joined the pool */
  topics?: { id: string; name: string; p: number }[];
  /** the judge's probability that the question asks for a specific detail (excerpts fetched) rather than an overview (dossier only) */
  detail?: number;
  /** the dossiers brought in, by topic name */
  dossiers?: string[];
  /** how far the search reached: the pool the judge saw was the 40 best hits, 2,000 hits, or every turn */
  reach?: 'light' | 'deep' | 'full';
}

export interface AgentTraceEntry {
  id: string;
  name: string;
  query: string;
  status: 'running' | 'ok' | 'error';
  startedAt: string;
  endedAt?: string;
}

/** A missing or unsupported image retains its position in the activity. */
export interface ActivityImage {
  path?: string;
  dataUrl?: string;
}

/** A public runtime item snapshot. Only saved reasoning summaries can be opted into follow-ups. */
export interface AgentActivityEntry {
  requestId?: string;
  id: string;
  kind: 'user' | 'commentary' | 'reasoning' | 'message' | 'command' | 'tool' | 'plan' | 'file' | 'status' | 'unknown';
  status: 'running' | 'completed' | 'failed' | 'interrupted';
  title?: string;
  text?: string;
  output?: string;
  command?: string;
  cwd?: string;
  exitCode?: number | null;
  durationMs?: number | null;
  details?: unknown;
  images?: ActivityImage[];
  audio?: (string | null)[];
  startedAt: number;
  endedAt?: number;
  truncated?: boolean;
  sourceType?: string;
  phase?: string;
}

export type ApprovalOutcome = 'allowed-once' | 'allowed-session' | 'rejected' | 'cancelled' | 'unavailable' | 'answered';

/** A decided approval: part of the turn's record, like a tool footprint. */
export interface ApprovalRecord extends ApprovalRequest {
  outcome: ApprovalOutcome;
  decidedAt: string;
  /** the pick or the text, for select/input/editor; a form's answers in one line */
  value?: string;
}

export interface Reference {
  title: string;
  url?: string;
  media?: string;
  date?: string;
}

export type NodeDetailLevel = 'compact' | 'summary' | 'full';

export const RUNNABLE_KINDS = ['python', 'notebook-cell', 'cli'] as const;
export type RunnableKind = typeof RUNNABLE_KINDS[number];
export const isRunnableKind = (kind: unknown): kind is RunnableKind =>
  RUNNABLE_KINDS.some(candidate => candidate === kind);

/** Output is stored verbatim in response. Keep the executed source alongside
 * it so editing a program never attributes an old result to the new code. */
export type RunnableEnvironment =
  | { type: 'local'; pythonPath?: string }
  | { type: 'jupyter'; connectionId: string; kernelId: string; kernelName?: string; baseUrl?: string };

/** Persist only display data. Connection credentials belong to the local host. */
export interface RunOutput {
  output_type: 'stream' | 'error' | 'display_data' | 'execute_result';
  name?: string;
  text?: string | string[];
  data?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
  execution_count?: number | null;
}

export interface RunResult {
  reason?: 'auth' | 'expired' | 'offline' | 'missing' | 'busy' | 'not-ready' | 'language' | 'active';
  notebookError?: 'missing-components' | 'interpreter' | 'startup' | 'session-lost';
  source: string;
  exitCode: number | null;
  status: 'success' | 'error' | 'timeout' | 'truncated' | 'cancelled' | 'unknown';
  ranAt: string;
  createdAt?: string;
  observationDismissed?: boolean;
  outputTruncated?: boolean;
  outputIncomplete?: boolean;
  runId?: string;
  sourceHash?: string;
  startedAt?: string;
  finishedAt?: string;
  output?: string;
  outputs?: RunOutput[];
  environment?: RunnableEnvironment;
  kernelGeneration?: number;
  cwd?: string;
}

export interface AgentTurnOptions {
  /** Empty means explicitly restore the default; absent follows existing execution preferences. */
  effort?: string;
  fast?: boolean;
}

/** Passive resources for one converted answer. Never sent as prompt attachments. */
export interface AnswerAssets {
  figures: (string | null)[];
  linkBase?: string;
}

/** Independent image namespaces for a reply and its optional public reasoning. */
export interface ResponseMedia {
  figures?: AnswerAssets['figures'];
  reasoningFigures?: AnswerAssets['figures'];
}

/** A branch owns the text around its linked passage. Strings are standalone instructions from settings or older graphs. */
export type HighlightPromptText = { before: string; after: string };
export type HighlightPrompt = string | HighlightPromptText;
export type HighlightPromptSnapshot = string | Record<string, HighlightPrompt>;

export interface TopicFigure {
  src: string;
  width: number;
  height: number;
  percent: number;
}

export interface MindMapTopicData {
  color: string;
  /** Round membership, independent of the editable title, body and parent. */
  research?: {
    run: string;
    round: number;
    seat: import('./lib/research/round').Seat | 'chair';
    verdict: import('./lib/research/round').Verdict | 'summary';
    votes?: import('./lib/research/round').Votes;
  };
  researchMark?: import('./lib/research/round').Mark;
  body?: string;
  /** One editable package and its matching read-only projection. Both are base64. */
  bodyDocument?: { docx: string; pdf: string; aspect: number; width?: number };
  figures?: (TopicFigure | null)[];
  bodyFolded?: boolean;
  fixedWidth?: boolean;
  /** Manual viewport height in canvas units. Absent for continuous auto height. */
  canvasHeight?: number;
  folded?: boolean;
  side?: 'left' | 'right';
  layout?: 'left' | 'right' | 'both';
  spacing?: 'compact' | 'standard' | 'relaxed';
  size?: 'small' | 'standard' | 'large';
  shape?: 'rectangle' | 'rounded' | 'pill';
  filled?: boolean;
  paddingX?: number;
  paddingY?: number;
}

export interface ThoughtData extends Record<string, unknown> {
  /** Canvas topic metadata. Parentage lives solely on the directed branch wires. */
  mindMap?: MindMapTopicData;
  /** Explicit, turn-local whole-graph references. Only root IDs are valid. */
  graphReferenceIds?: string[];
  /** Each answer keeps the graph IDs selected for its own question. */
  graphReferenceVersions?: string[][];
  livePromptVersion?: string;
  /** Frozen dispatch information while a turn is running, including any model reroute. */
  liveGeneration?: { model: string; effort?: string };
  initialDraftText?: string;
  promptReservation?: string;
  promptVersions?: (string | null)[];
  /** Branch instructions follow the corresponding response version. */
  highlightPrompts?: (HighlightPromptSnapshot | null)[];
  liveHighlightPrompt?: HighlightPromptSnapshot;
  promptGuidance?: import('./lib/prompt-queue/canvas-data').PromptGuidance[];
  queuedGeneration?: import('./lib/prompt-queue/canvas-data').QueuedGeneration;
  promptLatestRun?: import('./lib/prompt-queue/types').RunObservation;
  /** Stable, human-readable reference within this canvas. Frames are spatial regions. */
  nodeNumber?: number;
  /** Locked presentation detail; absent follows the global canvas preference. */
  detailLevel?: NodeDetailLevel;
  rulerOptions?: import('./lib/structure/model').RulerOptions;
  /** Local chapter edits keyed by the active question/answer revision. Never copy the source text into this map. */
  conversationStructure?: Record<string, import('./lib/structure/model').Section[]>;
  /** Question's share of reading height, shared by the card and reading panel. */
  questionHeightRatio?: number;
  /** An explicit dock resize in canvas units. Absence follows the owner's width. */
  sideChatWidth?: number;
  /** A conversation turn with no canvas footprint while it lives in a side window. */
  sideChatMember?: true;
  /** An unsent side turn, ahead of the editable draft. Reload never starts it. */
  sideQueued?: true | 'guide' | { cardId: string | null };
  /** Saved cards belong to this surface, independently of its question or material files. */
  sideCards?: Attachment[];
  /** Scope of the adopted Q&A. Its original discussion remains a hidden branch. */
  sideDiscussion?: {
    focus?: string;
    focusNodeId?: string;
    materialIds?: string[];
    reviewedTurns?: { id: string; version: number; signature: string }[];
  };
  /** Explicit question-bubble view. Only this answer version may preview the session draft. */
  questionBubbleVersion?: number;
  /** Canvas-only preferences; never change the content carried by an edge. */
  layoutDirection?: 'vertical' | 'horizontal';
  edgeRouteDefault?: 'auto' | 'curve' | 'orthogonal';
  question: string;
  /** Optional canvas label. Presentation only: never replaces question, response, or model context. */
  displayName?: string;
  /** User-saved canvas summary. Empty explicitly hides the automatic preview; never changes model context. */
  displaySummary?: string;
  response: string;
  responses: string[];
  /** Per-version provenance for a completed pair inserted without a model run. */
  insertedAnswers?: ({ origin: 'material' | 'assistant'; assets?: AnswerAssets } | null | undefined)[];
  responseMedia?: (ResponseMedia | null | undefined)[];
  liveResponseMedia?: ResponseMedia;
  /** Whole-turn interruptions, in answer version order. Older canvases may omit this. */
  interruptedResponses?: boolean[];
  /** Question wording per version, parallel to `responses` — a version is a
      (question, answer) PAIR, so an edited question never orphans the
      answers written against the old wording. Absent = every version shares
      the current `question` (pre-migration canvases, never-edited nodes). */
  questions?: string[];
  responseIndex: number;
  isCollapsed: boolean;
  isEditing: boolean;
  isEditingResponse: boolean;
  /** The surface that opened an editor owns its draft and keyboard focus. */
  questionEditor?: 'canvas' | 'panel';
  responseEditor?: 'canvas' | 'panel';
  isLoading: boolean;
  generationFailed?: boolean; // set on LLM failure; cleared on retry/success (persisted so Retry survives refresh)
  references?: Reference[]; // web sources for the last generated response ([n] markers)
  /** Sources for preceding versions, indexed like responses up to the last entry. */
  priorReferences?: (Reference[] | null | undefined)[];
  model?: string; // per-node LLM override; undefined = follow the global picker
  /** Explicit execution lane. Absent on older canvases; infer from their model/session. */
  executionKind?: 'api' | 'codex';
  agentOptions?: AgentTurnOptions;
  /** Replayable native records aligned with answer versions, independent of display activity. */
  codexHistories?: (import('./lib/agents/codex-history').CodexNativeHistory | null | undefined)[];
  /** Original desktop chat per answer version, including imported and interrupted turns. */
  codexThreadIds?: (string | null)[];
  /** Acknowledged native thread for the in-flight run. */
  liveCodexThreadId?: string;
  /** Display-only HTML captured when each answer was received, in response version order. */
  codexVisuals?: (import('./lib/codex-visuals').CodexVisualSnapshot[] | null | undefined)[];
  webSearch?: boolean; // may this node's generation use web search? (snapshotted at ask time; undefined = legacy, follow global)
  scholarSearch?: boolean; // same for arXiv / Semantic Scholar tools
  /** Per-ask recall opt-out. Local memory settings always take precedence. */
  recall?: boolean;
  /** the reach and the amount this ask's recall ran with (snapshotted like the switch; undefined = the defaults at the time) */
  recallReach?: 'light' | 'deep' | 'full';
  recallScale?: 'lean' | 'standard' | 'generous';
  /** Saved recall results can be reused on a rerun only when recall is still allowed. */
  recallItems?: RecallItem[];
  /** Session IDs retained solely to exclude this node's earlier turns from automatic recall. */
  previousAgentSessions?: string[];
  recallMeta?: RecallMeta;
  /** while a wide recall is being judged: how many candidates the judge has seen */
  recallProgress?: { done: number; total: number } | null;
  /** Transient: a regeneration is streaming and data.response still holds
      the OLD text (cleared on the first new chunk) — display shows the live
      thinking, not the stale answer. */
  restreaming?: boolean;
  /** Transient pre-answer status reported by the tool or gateway. */
  toolProgress?: { name: string; query?: string };
  /** The runtime session this node's last agent turn ran in (desktop agent lanes). */
  agentSession?: {
    runtime: AgentRuntime; sessionId: string | null; sessionFile: string | null; cwd: string;
    /** Opaque local revision used to avoid resuming stale workspace permissions. */
    workspaceRevision?: string;
    /** Matches a text runtime's rule-prefixed prompt to its original canvas question. */
    canvasRulesPromptHash?: string;
    /** the effort level the turn actually ran at, in the runtime's own words, from its own record */
    effort?: string;
    /** the turn continued an existing session instead of opening a fresh one */
    continued?: boolean;
    /** The native runtime started a separate session at the selected history entry. */
    forked?: boolean;
    turnId?: string | null;
    nativeHistory?: import('./lib/agents/codex-history').CodexNativeHistory;
    /** what changed on disk during the turn, by the file system's account */
    changes?: { changed: string[]; added: string[]; removed: string[]; truncated?: boolean };
  };
  /** Transient: the tool calls of the agent turn running now, in order. */
  agentTrace?: AgentTraceEntry[];
  /** Public runtime items for the current run, ordered by first occurrence. */
  agentActivity?: AgentActivityEntry[];
  /** Completed activity records, aligned with responses. Display only. */
  agentActivities?: (AgentActivityEntry[] | undefined | null)[];
  /** The agent turn or memory entry cited by a Markdown node created from recall. */
  recallSource?: { kind: 'turn' | 'memory'; runner: string; session: string; turn: number; title: string; file: string; at?: string; open: string; cwd: string };
  /** Transient: an agent runtime is waiting for the person's decision on one action. */
  /** Transient: approvals the agent is waiting on, oldest first. A model can
      ask for several at once (parallel tool calls); each is answered on its
      own card and the turn resumes only when all are answered. */
  pendingApprovals?: ApprovalRequest[];
  /** Every approval decided during this turn's generations, oldest first. */
  approvals?: ApprovalRecord[];
  archived?: boolean; // pruned-but-kept: dimmed on canvas, EXCLUDED from every context walk
  archivedAt?: string; // ISO timestamp: when it was pruned (thinking-timeline raw data)
  /** Provenance seed for staleness tracking: fingerprint of the exact
      context this node's current response was generated from, plus when.
      A future staleness pass compares this against the CURRENT upstream
      fingerprint to flag "upstream changed since this was written". */
  lastContextHash?: string;
  /** per upstream node, at generation time: a hash of what it contributed and its opening text — so a later change can be judged, not only detected */
  lastContextParts?: Record<string, { h: string; head: string }>;
  lastGeneratedAt?: string;
  // ── thinking-timeline raw data (write-only for now: a future timeline /
  //    process-replay view needs these recorded from day one — they cannot
  //    be reconstructed later) ──
  createdAt?: string; // when the node entered the canvas
  askedAt?: string; // when its question was (last) committed
  generatedAts?: (string | undefined)[]; // per-version answer completion times, parallel to responses[]
  /** Measured generation time for each answer version, in milliseconds. Display only. */
  responseDurationsMs?: (number | null | undefined)[];
  editedAts?: (string | undefined)[]; // per-version manual-revision times (the human intervened) — generation stamps stay untouched
  // ── node kind (beyond the default Q&A node) ──
  // 'markdown' / 'file' / 'link' = CONTENT nodes (canvas material: Markdown
  // text, attachments, or a stamped web snapshot). They relay upstream
  // context without writing or generating. Legacy autoLayout leaves them in
  // place; explicit canvas layout includes selected material cards.
  // 'frame' = a labeled background region (spatial annotation) — no handles,
  // never in context; explicit canvas layout fits selected regions to their
  // arranged contents, while legacy autoLayout leaves them in place.
  stepKind?: 'markdown' | 'file' | 'folder' | 'link' | 'frame' | 'todo' | RunnableKind;
  /** A folder card stores only the host's root identifier. Paths and listings stay local to its view. */
  folderRootId?: string;
  /** A list owns its conversation and tasks. Its files use the ordinary attachment vault. */
  todo?: import('./lib/todo').TodoDocument;
  runResult?: RunResult;
  /** Older runs are bounded records, not alternate response versions. */
  runHistory?: RunResult[];
  /** Explicitly acknowledged unknown observations; never a promise of cancellation. */
  runnableDismissedObservations?: string[];
  runnableEnvironment?: RunnableEnvironment;
  /** Source/output allocation, shared by the card and its details. */
  runnableSourceRatio?: number;
  /** Provenance of a node imported from an external runner session (the
      continuity layer's read direction). Source sessions stay read-only;
      these ids let a future continuation point back at native items. */
  /** Provenance of an imported turn. `cwd` is the source session's working
      directory: relative paths the agent wrote ("./fig1.png") resolve
      against it. */
  importSource?: {
    runner: string; sessionId: string; itemIds: string[]; cwd?: string;
    /** Transcript predecessor of this Claude turn. Null is a recorded root, absent is unknown. */
    parentItemId?: string | null;
    /** a run the parent turn delegated (Pi's subagent tool, Claude Code's Agent, a Codex child
        thread): the agent's name in the runner's words, and the first item id of the turn that
        delegated — the node hangs off that turn as a branch */
    subagent?: { agent: string; of: string };
  };
  /** Frozen snapshot of the SOURCE projection at import time. The working
      question/response fields are free to iterate; this never changes, so
      "has this node diverged from its source?" is a field comparison, and
      the mirror outlives runner-side cleanup (sessions are short-lived
      upstream — the canvas is the archive). */
  source?: { question: string; response: string };
  linkUrl?: string; // link node: the source URL
  linkTitle?: string; // link node: page title (or a ⚠-prefixed fetch error)
  linkFetchedAt?: string; // link node: ISO timestamp of the snapshot (web content drifts)
  /** link node: the sanit-ready page HTML captured at fetch time. Serves the
      reader's original view only — context always reads the extracted copy
      in `question`. Absent on old snapshots and non-HTML fetches. */
  linkSnapshotHtml?: string;
  frameColor?: string; // frame node: fixed-palette color token (wayfinding, not decoration)
  frameCarry?: boolean; // frame node: dragging carries contained nodes (absent = true; new frames start false so they can be adjusted into place first)
  lockAspectRatio?: boolean; // preserve each card's ratio during numeric and handle resizing
  fitContentHeight?: boolean; // expand the full card to its rendered content
  /** Only the sizing fields displaced by fitting. An absent height means automatic sizing. */
  heightBeforeFit?: {
    height?: number;
    styleHeight?: string | number;
    lockAspectRatio?: boolean;
    keepOverviewHeight?: boolean;
    contentHeightIntent?: ThoughtData['contentHeightIntent'];
  };
  keepOverviewHeight?: boolean; // legacy full-card resize flag
  overviewResizeHeight?: number; // explicit canvas height for a reduced card; otherwise fit its content
  /** The initial height is independent of the answer (null). Manual heights belong to a content key. */
  contentHeightIntent?: { content: string | null; height: number };
  tokenCount: number;
  highlights: Highlight[];
  highlightMode: 'off' | 'tag' | 'filter'; // off=reading only, tag=mark important, filter=pass highlights only
  summary?: string; // legacy single display summary (pre-versioned nodes)
  /** Display-only summaries, aligned with `responses` by index. Never enter
      context or fingerprints — the map layer, not the transcript. */
  summaries?: (string | undefined | null)[];
  /** Which model produced each response version (id, vendor prefix and all).
      Recorded at generation time so switching the global model later never
      obscures where an old answer came from. */
  generatedBy?: (string | undefined | null)[];
  /** Per version: this answer used the model gateway's built-in web search
      (no tool pings from the proxy, so the stream flags it once instead). */
  gatewaySearches?: (boolean | undefined)[];
  /** Per version, the effort reported or explicitly sent for the answering model. */
  generatedEfforts?: (string | undefined | null)[];
  /** Epistemic move per version: insight (default, unmarked) | ruleout |
      decision | pivot | open. Auto-labeled by the takeaway judge; display
      layer only. */
  summaryTypes?: (string | undefined | null)[];
  /** the judge's probability for the type, parallel to summaryTypes; absent when a model's tag was taken as-is */
  summaryTypeConfidences?: (number | undefined | null)[];
  /** how settled the version's conclusion is (0 speculative … 3 verified), by the judge; parallel to summaries */
  summaryConclusiveness?: (number | undefined | null)[];
  /** Micro topic per version (≤6 CJK chars / ≤14 latin): the noun phrase the
      narrow surfaces show — timeline tooltips, unbadged plaques. Written by
      the same judge call as the summary; display layer only. Older canvases
      lack it — every consumer must fall back to the summary itself. */
  summaryTopics?: (string | undefined | null)[];
  /** The zoom ladder per version (see lib/ladder.ts): nested texts the map
      plaque morphs between as the zoom changes. Absent on older canvases and
      on short answers; the plaque then falls back to summary/topic. */
  summaryLadders?: (Ladder | undefined | null)[];
  /** Source page for excerpts and existing discussions. Rectangles are fractions
      of the original page box. Text-only sources may have no geometry. */
  anchor?: {
    page: number;
    rects?: PdfAnnotation['rects'];
    /** Exact native selection target. Only revisit against the captured revision. */
    officeTarget?: { fileId: string; revision: string; page?: number; sheet?: string; range?: string };
    /** The immutable Office revision whose projected pages supplied these rectangles. */
    docxRevision?: string;
    /** Further pages of the same selection, each in its own page coordinates. */
    additionalPages?: Pick<PdfAnnotation, 'page' | 'rects'>[];
    /** The attachment this anchor points into. Lets edge-less clip nodes
        (Markdown or images extracted from a document) keep their provenance —
        the reader shows their marks and the p.N chip finds its way back
        without wiring the heavy material into their context. */
    attId?: string;
  };
  /** Source attachment for digest nodes on older canvases. */
  digestOf?: string;
  /** Reasoning/thinking stream of the CURRENT generation (live buffer). */
  reasoning?: string;
  /** Saved, readable thinking by answer version. Missing text leaves a hole. */
  reasonings?: (string | undefined | null)[];
  /** Opt in separately for each answer. New and unmarked versions default to off. */
  reasoningForwarded?: boolean[];
  /** Per-version thinking usage. A token count alone is never a substitute for text. */
  reasoningTokens?: (number | undefined | null)[];
  attachments: Attachment[];
  excludedAttachmentIds: string[]; // upstream attachment IDs to exclude from context
  includedAttachmentIds: string[]; // override ancestor exclusions (re-include)
  /** Context Focus role, set ONLY by the render pipeline (displayNodes) —
      never persisted. target = the focused node, ctx = feeds its context,
      down = one structural step downstream (not in context). */
  focusRole?: 'target' | 'ctx' | 'down';
}

export type ThoughtNode = Node<ThoughtData, 'thought'>;

export interface ThoughtEdge extends Edge {
  data?: {
    /** A canvas conversation shown beside its owner. Keep its role when detached. */
    sideDock?: 'root' | 'turn';
    /** The thread was created without an explicit passage. */
    sidePlain?: boolean;
    sideOrigin?: { question: string; quote: string; ownerId?: string; handle?: string; plain?: boolean };
    sideDiscussionRoot?: true;
    sideRevised?: true;
    /** A parent-to-child mind map branch used for layout and folding. */
    mindMap?: boolean;
    /** Only a mind map's parent-child branch carries two-way context. */
    isBidirectional?: boolean;
    /** Independent input order at the stored source of a two-way connection. */
    reverseContextOrder?: number;
    /** Visual overrides. Absence follows the source node's canvas preference. */
    route?: 'auto' | 'curve' | 'orthogonal';
    label?: string;
    /** Override just this highlight connection. An absent value follows the local preference. */
    highlightPrompt?: HighlightPrompt;
    isCrossLink?: boolean;
    /** The heading range selected for context, independent of the rendered port. */
    chapterHandle?: string;
    /** A highlight selected for a material input, independent of the rendered port. */
    highlightHandle?: string;
    /** A visual relationship only. Overrides the underlying context behavior. */
    isAssociation?: boolean;
    /** Position of this edge's upstream BLOCK in the target's context when
        the target has several parents (set via the focus panel; creation
        order when absent). Lives on the edge — semantics drive rendering. */
    contextOrder?: number;
    /** ISO timestamp for edges wired INDEPENDENTLY of node birth (manual
        connect). Most edges are born with their target node — consumers
        should fall back to the target's createdAt. */
    createdAt?: string;
    /** Context Focus role, set ONLY by the render pipeline — never persisted.
        path = structural feed line, ref = reference into the context,
        down = one step downstream. */
    focusRole?: 'path' | 'ref' | 'down';
  };
}

export interface DAGState {
  nodes: ThoughtNode[];
  edges: ThoughtEdge[];
  history: { nodes: ThoughtNode[]; edges: ThoughtEdge[] }[];
  historyIndex: number;
}

/** Semantic operations recorded in the canvas event log (form 2 of the
    thinking timeline). View-level noise (drag, collapse, typing) is
    deliberately NOT here; ops record that something happened, never the
    content itself (the canvas carries the content). */
export type CanvasOp =
  | 'ask' | 'generate' | 'edit-question' | 'edit-response' | 'regenerate'
  | 'delete' | 'archive' | 'unarchive'
  | 'highlight-add' | 'highlight-remove'
  | 'connect' | 'disconnect'
  | 'merge' | 'weave' | 'explore'
  | 'material-add' | 'insert-qa' | 'insert-draft' | 'undo' | 'redo'
  /** a request left for a model: the hash of what was sent, and which
      nodes it was built from — the alignment fact, recorded at send time */
  | 'commit';

export interface CanvasEvent {
  t: string; // ISO timestamp
  op: CanvasOp;
  /** Primary object (node or edge id). */
  id?: string;
  /** Light metadata only — counts, model names, flags. NEVER text content. */
  d?: Record<string, string | number | boolean>;
}
