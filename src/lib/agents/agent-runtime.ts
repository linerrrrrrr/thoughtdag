// Agent runtimes as models the canvas can pick. The desktop shell runs the
// agent (window.desktopAgents), the canvas compiles what it wired in and
// hands Codex separate native history items plus the current prompt; legacy
// runtimes receive their existing text context. Agents use their own tools in a working
// directory, and its events come back as the same callbacks a streamed
// model call uses. The runtime keeps the session file, the keys and the
// catalog; the canvas keeps the context.
//
// THE CONTRACT — the only things this file asks of a runtime, whichever it
// is (with a structured-history extension for Codex):
//   1. start a run on a working directory with one prompt (and, if the
//      person chose one, an effort level in the runtime's own words); abort it
//   2. an event stream carrying eight kinds, nothing else is read:
//        session · text · reasoning · tool_start · tool_end · question ·
//        end · error  (plus fs_changes, which the shell produces itself)
//   3. a session file on disk the runtime adapter can read — the
//      finished turn is adopted from it, never rebuilt from the stream
//   4. a model list
// Runtime implementations live in runtime/agents/<runtime>.cjs.

import type { ContextMessage, ImageAttachment, StreamCallbacks, ToolPrefs } from '../api';
import type { ModelInfo } from '../use-models';
import type { AgentRuntime, AgentPermissionMode, AgentTurnOptions, ThoughtData, ThoughtNode } from '../../types';
import { canResumeTextTurn, hasPriorAnswer } from '../context-policy';
import { toast, useUiStore } from '../ui-store';
import { preferredAgentEffort } from '../agent-effort';
import { getCanvasStore } from '../../store';
import { isAgentActivity } from '../agent-activity';
import { imageToolActivity } from '../activity-media';
import { isImageView, mediaBudget, splitToolOutput } from '../../../runtime/agents/codex-tool-activity.mjs';
import { isInterruptedResponse } from '../node-execution';
import { sha256Hex } from '../context-bundle';
import type { AppServerThread } from '../adapters/codex-appserver';
import { ensureCanvasWorkspace } from '../canvas-workspace';
import { resolveNodeNumberReferences } from '../node-numbers';
import { mindMapReferenceBlocks } from '../mind-map-context';
import { agentDirectories, agentPermission } from './canvas-settings';
import { rulesBody, withCanvasRules } from './canvas-rule-source';
import { normalizedHostPath, sameHostPath } from './cwd-path';
import { useProjects, type ProjectMeta } from '../../store/projects';
import { browserNamespace, managedDocumentFile } from '../managed-document-file';
import { diskStorageNamespace } from '../disk-storage';
import { t } from '../../i18n';
import { agentFileContext, finishAgentFileEdits, showAgentFilePreview, type AgentFileContext } from './node-file-context';
import { groupNodeFileEdits, nodeAttachmentBytes } from '../node-files';
import { decodeBytes } from '../attachment-vault';
import { sameQueueRun } from '../prompt-queue/canvas-data';
import type { AttachmentRef, GuidanceLookup, GuidanceReceipt, GuidanceRequest, RunIdentity } from '../prompt-queue/types';
import type { Attachment } from '../../types';
import { flushPendingWrites } from '../persistence';
import type { createCanvasNodeTools } from './canvas-node-tools';
import { incomingContextEdges, isBidirectionalEdge, isStructuralEdge } from '../graph';
import { compileCodexHistory, selectCodexBase, scopeNativeItems, historyFingerprint, nodeHistoryRevision, toolAttachmentsFingerprint, type CodexNativeHistory } from './codex-history';
import { agentApiBinding } from './api-connection';
import { AGENT_API_PREFIX, LOCAL_CHAT_PREFIX, agentSourceAllowed, planModel, planModelId } from '../../../runtime/api-model-sources.mjs';

/** The runtimes the shell can run, keyed by the prefix of their picker ids. */
export const AGENT_RUNTIMES: Record<AgentRuntime, { prefix: string; label: string; rootKey: string }> = {
  pi: { prefix: 'pi/', label: 'Pi', rootKey: 'pi-sessions' },
  codex: { prefix: 'codex/', label: 'Codex', rootKey: 'codex-sessions' },
  copilot: { prefix: 'copilot/', label: 'Copilot', rootKey: 'copilot-sessions' },
  'claude-code': { prefix: 'claude/', label: 'Claude Code', rootKey: 'claude-projects' },
};
/** The runtimes the shell implements today. */
export const LIVE_RUNTIMES: AgentRuntime[] = ['pi', 'codex', 'claude-code', 'copilot'];


/** The provider key the picker groups every agent-run model under. */
export const AGENT_PROVIDER = '__agent__';

export const runtimeOf = (id: string | undefined | null): AgentRuntime | null => {
  if (!id) return null;
  for (const [rt, def] of Object.entries(AGENT_RUNTIMES)) if (id.startsWith(def.prefix)) return rt as AgentRuntime;
  return null;
};
export const isAgentModel = (id: string | undefined | null): boolean => runtimeOf(id) !== null;

export function runtimeLabelOf(id: string): string {
  const runtime = runtimeOf(id);
  if (runtime) return AGENT_RUNTIMES[runtime].label;
  if (id.startsWith('harness/')) return 'Harness';
  return id.split('/')[0] || 'agent';
}

/** `<runtime prefix><provider>/<model>` → the runtime and its own coordinates, or null. */
export function agentTarget(id: string): { runtime: AgentRuntime; provider: string; id: string } | null {
  const runtime = runtimeOf(id);
  if (!runtime) return null;
  const rest = id.slice(AGENT_RUNTIMES[runtime].prefix.length);
  if (!rest) return null;
  const i = rest.indexOf('/');
  // a runtime with one provider (Codex) names models without a provider segment
  if (i <= 0 || i === rest.length - 1) return { runtime, provider: runtime, id: rest };
  return { runtime, provider: rest.slice(0, i), id: rest.slice(i + 1) };
}

/** Every live runtime's configured models as picker entries; a runtime
 *  that is not installed contributes nothing. */
/** What a runtime said when asked for its catalog: present or not, and where the host looked when not. */
export type RuntimeStatus = {
  installed: boolean;
  localChat?: boolean;
  bundled?: boolean;
  connection?: AgentConnectionStatus;
  apiConnections?: boolean;
  searched?: string[];
  error?: string;
};

function catalogDefault(runtime: AgentRuntime, models: DesktopAgentModel[], selected: string | null) {
  const bare = models.filter(model => model.id === selected);
  return models.find(model => {
    const route = `${model.provider}/${model.id}`;
    return selected === route || selected === AGENT_RUNTIMES[runtime].prefix + route;
  }) ?? (bare.length === 1 ? bare[0] : undefined);
}

/** Every live runtime's configured models as picker entries, plus each runtime's status; a runtime that is not installed contributes no models. */
export async function agentCatalog(): Promise<{ models: ModelInfo[]; runtimes: Partial<Record<AgentRuntime, RuntimeStatus>> }> {
  const bridge = window.desktopAgents;
  if (!bridge) return { models: [], runtimes: {} };
  // the runtimes answer side by side: one slow catalog does not queue the others
  const enabled = LIVE_RUNTIMES.filter(runtime => runtime !== 'copilot' || bridge.capabilities?.copilot);
  const answers = await Promise.all(enabled.map((runtime) => bridge.models(runtime).catch((e: unknown) => ({ installed: false, models: [], default: null, error: e instanceof Error ? e.message : String(e) }))));
  const models: ModelInfo[] = [];
  const runtimes: Partial<Record<AgentRuntime, RuntimeStatus>> = {};
  enabled.forEach((runtime, i) => {
    const def = AGENT_RUNTIMES[runtime];
    const r = answers[i];
    const note = r as RuntimeStatus | null;
    runtimes[runtime] = { installed: !!r?.installed, ...(note?.bundled && { bundled: true }), connection: note?.connection, apiConnections: note?.apiConnections, ...(note?.localChat && { localChat: true }),
      ...(note?.searched ? { searched: note.searched } : {}), ...(note?.error ? { error: note.error } : {}) };
    if (!r?.installed || note?.connection?.kind === 'signedOut') return; // not installed, or it did not answer: it stays out of the list
    const entries = r.models ?? [];
    const byVendor = new Map<string, (typeof entries)[number][]>();
    for (const entry of entries) {
      if (entry.provider.startsWith(AGENT_API_PREFIX)) continue;
      const group = byVendor.get(entry.provider);
      if (group) group.push(entry);
      else byVendor.set(entry.provider, [entry]);
    }
    const defaultModel = catalogDefault(runtime, entries, r.default);
    for (const [provider, group] of byVendor) {
      const vendor = byVendor.size > 1 ? provider : undefined;
      for (const m of group) {
        const id = `${def.prefix}${provider}/${m.id}`;
        models.push({ id, name: `${def.label} · ${m.name}${vendor ? ` (${vendor})` : ''}`, vendor, provider: AGENT_PROVIDER, vision: m.vision,
          sourceDefault: m === defaultModel, authKind: m.authKind ?? (note?.connection?.kind === 'account' ? 'account' : note?.connection?.kind === 'api' ? 'api' : undefined),
          efforts: m.efforts ?? [], defaultEffort: m.defaultEffort ?? null, supportsFast: m.supportsFast, defaultFast: m.defaultFast });
      }
    }
  });
  return { models, runtimes };
}

/** Every live runtime's configured models as picker entries; a runtime
 *  that is not installed contributes nothing. */
export async function agentModels(): Promise<ModelInfo[]> {
  return (await agentCatalog()).models;
}

export type AgentRoute = { cwd: string; workspaceRevision?: string; sessionPath?: string; sessionId?: string; forkEntryId?: string; expectedTailEntryId?: string; continue?: boolean };

/** An imported agent conversation keeps its runtime unless the person pins
 * another model. The default marker is resolved from that runtime's catalog
 * immediately before sending, never from an unrelated API model. */
export function deriveFollowupModel(data: Partial<ThoughtData> | undefined, globalModel?: string | null): string | undefined {
  if (data?.model) return data.model;
  const source = data?.importSource?.runner;
  const runtime = data?.agentSession?.runtime ?? (source === 'codex' || source === 'claude-code' ? source : undefined);
  if (!runtime) return undefined;
  const previous = data?.generatedBy?.[data.responseIndex ?? 0];
  if (runtimeOf(previous) === runtime) return previous ?? undefined;
  if ((runtime === 'codex' || runtime === 'copilot') && planModel(globalModel)) {
    const paired = planModelId(globalModel, runtime);
    if (paired) return paired;
  }
  if (runtimeOf(globalModel) === runtime) return globalModel ?? undefined;
  return `${AGENT_RUNTIMES[runtime].prefix}${runtime}/default`;
}

const entryUuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** The session file for a session id: the tail node's own record, else the
 *  file under the runtime's root whose name carries the id. */
async function agentSessionFile(runtime: AgentRuntime, sessionId: string, tail: { data: { agentSession?: { sessionId: string | null; sessionFile: string | null } } } | undefined): Promise<string | null> {
  const own = tail?.data.agentSession;
  // Delegated Claude logs live inside directories named after the parent
  // session. Only its exact transcript filename identifies the main session.
  const claudeFile = (file: string) => file.split(/[\\/]/).at(-1) === sessionId + '.jsonl';
  if (own?.sessionId === sessionId && own.sessionFile && (runtime !== 'claude-code' || claudeFile(own.sessionFile))) return own.sessionFile;
  const bridge = window.desktopSessions;
  // The app-server can resume a thread by its public id even when a remote
  // or newly created thread has no locally readable rollout yet.
  const nativeId = runtime === 'codex' && entryUuid.test(sessionId) ? sessionId : null;
  if (!bridge) return nativeId;
  try {
    const rootKey = AGENT_RUNTIMES[runtime].rootKey;
    const roots = await bridge.roots();
    const root = roots.find((x) => x.key === rootKey);
    if (!root) return nativeId;
    const files = await bridge.list(rootKey);
    const hit = files.find((f) => runtime === 'claude-code' ? claudeFile(f.rel) : f.rel.includes(sessionId));
    return hit ? `${root.path.replace(/[\\/]$/, '')}/${hit.rel}` : nativeId;
  } catch { return nativeId; }
}

async function readAgentSessionFile(runtime: AgentRuntime, file: string) {
  const bridge = window.desktopSessions;
  if (!bridge) return '';
  const key = AGENT_RUNTIMES[runtime].rootKey;
  const root = (await bridge.roots()).find(x => x.key === key);
  if (!root) return '';
  const base = root.path.replace(/\\/g, '/').replace(/\/$/, '') + '/';
  const absolute = file.replace(/\\/g, '/');
  const rel = absolute.slice(base.length);
  if (!normalizedHostPath(absolute).startsWith(normalizedHostPath(base) + '/') || rel.split('/').includes('..')) return '';
  return bridge.read(key, rel);
}

// Keep the transport prefix out of source.question. Matching the complete
// pair also works when a user question itself contains a Markdown separator.
const rulesPromptHash = (prompt: string, question: string) => sha256Hex(JSON.stringify([prompt.trim(), question]));

/** Predecessors and trailing tool results were absent from older canvas
 * exports. Recover them on demand from the original transcript, once per
 * session in this route lookup. No data in the canvas or on disk is changed. */
function claudeOriginReader() {
  type Index = ReturnType<typeof import('../adapters/claude-code-session').indexClaudeSessionTurns>;
  const transcripts = new Map<string, Index>();
  return async (node: ThoughtNode) => {
    const origin = node.data.importSource;
    if (origin?.runner !== 'claude-code' || origin.subagent) return undefined;
    if (origin.parentItemId !== undefined) return origin;
    const { sessionId } = origin;
    if (!node.data.source || !origin.itemIds?.length || !entryUuid.test(sessionId)) return undefined;
    if (!transcripts.has(sessionId)) {
      const file = await agentSessionFile('claude-code', sessionId, node);
      const text = file && await readAgentSessionFile('claude-code', file).catch(() => '');
      const index = text ? (await import('../adapters/claude-code-session')).indexClaudeSessionTurns(text, sessionId) : undefined;
      transcripts.set(sessionId, index);
    }
    const index = transcripts.get(sessionId);
    const turn = index?.turns.get(origin.itemIds[0]);
    if (!turn || !index?.cwd || !origin.cwd || !sameHostPath(index.cwd, origin.cwd)
      || turn.response !== node.data.source.response) return undefined;
    if (turn.question !== node.data.source.question) {
      const hash = node.data.agentSession?.canvasRulesPromptHash;
      if (!hash || hash !== await rulesPromptHash(turn.question, node.data.source.question)) return undefined;
    }
    let matched = 0;
    for (const entry of turn.itemIds) if (entry === origin.itemIds[matched]) matched++;
    if (matched !== origin.itemIds.length || turn.parentItemId === undefined) return undefined;
    return { ...origin, itemIds: turn.itemIds, parentItemId: turn.parentItemId };
  };
}

/**
 * The route for the node about to generate. A question asked DIRECTLY off
 * the tail of a native session this canvas subscribes to, with nothing else
 * wired in, continues that session if its workspace still matches: the session
 * already holds the conversation, so only the question travels. A Claude
 * transcript also identifies the last entry of each imported turn: branch
 * there when following up on history. Other wiring uses compiled context.
 */
export async function agentOutbound(model: string | undefined, nodeId?: string, projectId = useProjects.getState().activeId): Promise<AgentRoute | undefined> {
  const store = projectId && getCanvasStore(projectId);
  if (!store) return;
  const { nodes, edges } = store.getState();
  const incoming = nodeId ? incomingContextEdges(nodeId, edges) : [];
  return routeForParent(model, incoming.length === 1 && isStructuralEdge(incoming[0]) ? incoming[0].source : undefined,
    nodeId ? nodes.find((n) => n.id === nodeId) : undefined, projectId);
}

/** Inspect the same session and directory that dispatch would use. */
export async function previewAgentFollowup(nodeId: string, model: string | undefined, options?: {
  hasContextChanges?: boolean; hasAttachments?: boolean; recall?: boolean; hasReferences?: boolean; excludeAttachments?: boolean;
}): Promise<AgentRoute | undefined> {
  const route = await routeForParent(model, nodeId);
  return route && (options?.hasContextChanges || options?.hasAttachments || options?.recall || options?.hasReferences || options?.excludeAttachments)
    ? { cwd: route.cwd } : route;
}

async function routeForParent(model: string | undefined, parentId?: string, child?: ThoughtNode, projectId = useProjects.getState().activeId): Promise<AgentRoute | undefined> {
  const runtime = runtimeOf(model);
  if (!window.desktopAgents || !runtime || !projectId) return undefined;
  const store = getCanvasStore(projectId);
  if (!store) return;
  const meta = useProjects.getState().projects.find((p) => p.id === projectId);
  const { nodes, edges } = store.getState();
  const tail = nodes.find((n) => n.id === parentId);
  const sessionCwd = tail?.data.agentSession?.cwd ?? tail?.data.importSource?.cwd;
  const cwd = await ensureCanvasWorkspace(projectId, 'agent').catch(() => null);
  if (!cwd) return undefined;
  const fresh = { cwd };
  const settings = useUiStore.getState();
  if (runtime === 'copilot' || settings.explicitContextOnly || child?.data.graphReferenceIds?.length || hasPriorAnswer(child?.data)) return fresh;
  const previous = tail?.data.generatedBy?.[tail.data.responseIndex] ?? tail?.data.model;
  if (runtime === 'pi' && (agentTarget(model ?? '')?.provider.startsWith(AGENT_API_PREFIX)
    || agentTarget(previous ?? '')?.provider.startsWith(AGENT_API_PREFIX))) return fresh;
  const workspaceRevision = meta?.agentWorkspaceRevisions?.[runtime];
  if (!tail || typeof sessionCwd !== 'string' || !sameHostPath(sessionCwd, cwd)
    || tail.data.agentSession?.workspaceRevision !== workspaceRevision) return fresh;
  const d = child?.data;
  if ((runtime === 'claude-code' && d?.includedAttachmentIds?.length)
    || d?.attachments?.some((a) => !a.op) || d?.recall || d?.recallItems?.length
    || (d?.excludedAttachmentIds?.length && nodes.some((n) => n.data.attachments?.some((a) => !a.op && d.excludedAttachmentIds.includes(a.id))))) return fresh;
  const own = tail.data.agentSession;
  const readClaudeOrigin = runtime === 'claude-code' ? claudeOriginReader() : undefined;
  const source = readClaudeOrigin ? await readClaudeOrigin(tail) : tail.data.importSource;
  let anchor: string | undefined;
  if (runtime === 'claude-code') {
    anchor = source?.itemIds?.at(-1);
    if (source?.runner !== runtime || source.subagent || !source.cwd || !tail.data.source
      || !entryUuid.test(source.sessionId) || !anchor || !entryUuid.test(anchor)
      || (own && (own.runtime !== runtime || own.sessionId !== source.sessionId || !sameHostPath(own.cwd, source.cwd)))) return fresh;
  }
  // A successful run can have no readable rollout yet. Its acknowledged
  // native session remains usable without pretending that it was imported.
  const ownTail = own?.runtime === runtime && own.sessionId
    && !nodes.some((n) => n.id !== tail.id && (n.data.agentSession?.sessionId ?? n.data.importSource?.sessionId) === own.sessionId
      && edges.some((e) => e.source === tail.id && e.target === n.id));
  const sessionId = ownTail ? own.sessionId : anchor && source?.sessionId;
  if (!sessionId) return fresh;
  // Native resume owns its old context. If that context was edited on the
  // canvas, use the compiled branch instead of silently ignoring the edit.
  const seen = new Set<string>();
  const queue = [tail.id];
  while (queue.length) {
    const id = queue.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes.find((n) => n.id === id);
    if (!node) continue;
    const data = node.data;
    if (data.graphReferenceIds?.length || (runtime !== 'codex' && !canResumeTextTurn(settings, data))) return fresh;
    const recordedModel = data.generatedBy?.[data.responseIndex];
    if (anchor && (data.generationFailed || isInterruptedResponse(data) || data.includedAttachmentIds?.length
      || (recordedModel && runtimeOf(recordedModel) !== runtime)
      || data.attachments?.some(a => !a.op) || data.recall || data.recallItems?.length)) return fresh;
    if (data.isLoading || data.archived || data.highlightMode === 'filter'
      || (data.responses?.length && data.responseIndex !== data.responses.length - 1)) return fresh;
    if (data.source) {
      if (data.response !== data.source.response) return fresh;
      if (data.question !== data.source.question) {
        const suffix = (anchor ? '\n\n---\n\n' : '') + data.question.trim();
        if (!data.agentSession || !data.source.question.trim().endsWith(suffix)) return fresh;
      }
    }
    const incoming = edges.filter((e) => e.target === id || (e.source === id && isBidirectionalEdge(e)));
    // A saved native session can still contain turns from a converted wire.
    if (incoming.some((edge) => !isStructuralEdge(edge)) || (anchor && incoming.length > 1)) return fresh;
    // A removed two-way input leaves no wire to inspect, but the saved
    // native transcript may still contain that peer's private context.
    if (data.lastContextHash && data.agentSession) {
      const { upstreamFingerprint } = await import('../../store/context-builder');
      if (upstreamFingerprint(id, nodes, edges) !== data.lastContextHash) return fresh;
    }
    if (anchor && readClaudeOrigin) {
      const origin = node === tail ? source : await readClaudeOrigin(node);
      if (!data.source || origin?.runner !== 'claude-code' || origin.subagent) return fresh;
      // A canvas run can start a transcript by sending its compiled ancestors
      // in the first prompt. That turn records the context fingerprint itself.
      if (origin.parentItemId == null && data.agentSession?.sessionId === origin.sessionId && data.lastContextHash) continue;
      if (origin.parentItemId === null && !incoming.length) continue;
      const parentNode = nodes.find(n => n.id === incoming[0]?.source);
      const parent = parentNode && await readClaudeOrigin(parentNode);
      if (!origin.parentItemId || !parent || parent.itemIds?.at(-1) !== origin.parentItemId) return fresh;
      if (parent.sessionId !== origin.sessionId && !data.agentSession?.forked) return fresh;
    }
    queue.push(...incoming.map((e) => e.source));
  }
  const sessionPath = await agentSessionFile(runtime, sessionId, tail);
  if (!sessionPath) return fresh;
  const route = { cwd, sessionId, sessionPath, continue: true, ...(workspaceRevision && { workspaceRevision }) };
  if (!anchor) return route;
  // A canvas-owned tail may have advanced outside this window. The host
  // checks its transcript at dispatch before choosing resume or fork.
  return ownTail ? { ...route, expectedTailEntryId: anchor } : { ...route, forkEntryId: anchor };
}


/** The canvas's compiled messages, split for an agent that keeps its own
 *  history: the last user message is the question; everything before it is
 *  the context the canvas wired in, sent ahead of the question as one block. */
export function compileForAgent(messages: ContextMessage[], explicitContextOnly = false): { question: string; context: string } {
  const msgs = messages.filter((m) => m && typeof m.content === 'string' && m.content.trim());
  const last = msgs[msgs.length - 1];
  if (!last || last.role !== 'user') throw new Error('the last message must be the question');
  if (explicitContextOnly) return {
    question: last.content, context: msgs.slice(0, -1).map(m => `[${m.role}]\n${m.content}`).join('\n\n'),
  };
  const system = msgs.slice(0, -1).filter((m) => m.role === 'system').map((m) => m.content.trim());
  const history = msgs.slice(0, -1).filter((m) => m.role !== 'system');
  const parts: string[] = [];
  if (system.length) parts.push('Instructions from the canvas:\n\n' + system.join('\n\n'));
  if (history.length) parts.push('The conversation the canvas wired into this question, oldest first:\n\n' + history.map((m) => `[${m.role === 'assistant' ? 'assistant' : 'user'}]\n${m.content.trim()}`).join('\n\n'));
  const context = parts.length
    ? '[ThoughtDAG canvas context] The question that follows was asked from a ThoughtDAG canvas. Treat the material below as the conversation so far; answer the question at the end.\n\n' + parts.join('\n\n---\n\n')
    : '';
  return { question: last.content.trim(), context };
}

type AgentEvent = { runId: string; event: Record<string, unknown> & { type: string } };
const handlers = new Map<string, (event: AgentEvent['event']) => void>();
type CanvasTools = ReturnType<typeof createCanvasNodeTools>;
// Imports can preserve node ids. Controls and tool grants belong to one canvas only.
const nodeRunKey = (nodeId: string, projectId = useProjects.getState().activeId) => JSON.stringify([projectId, nodeId]);
const nodeRuns = new Map<string, { runId: string; runtime: AgentRuntime; canvasId: string; cwd: string; stop: () => void; explicitOnly: boolean; files: AgentFileContext; canvasTools?: CanvasTools; queueRun?: RunIdentity }>();

// A live turn may have a question but no answer yet. Only disclose a public
// update for turns actually included in this request, never their tool logs,
// private reasoning, earlier answer versions or upstream files.
function runningTurnNote(canvasId: string, nodeId: string | undefined, question: string, messages: readonly ContextMessage[], nodes: ThoughtNode[]) {
  if (!nodeRuns.size || !nodeId) return '';
  const sources = new Set(resolveNodeNumberReferences(question, nodes).nodes.map(n => n.id));
  for (const { canvasSource: source } of messages) {
    if (!source || source.chapterHandle || (source.layer === 'reference' && source.highlightHandle)) continue;
    const id = source.part === 'reference' ? source.refSourceId
      : source.layer === 'chain' && source.part === 'question' ? source.nodeId : undefined;
    if (id) sources.add(id);
  }
  if (!sources.size) return '';
  const lines: string[] = [];
  for (const { id, data } of nodes) {
    if (id === nodeId || !sources.has(id) || !data.isLoading || data.archived || !nodeRuns.has(nodeRunKey(id, canvasId))) continue;
    const activity = data.highlightMode === 'filter' ? [] : data.agentActivity ?? [];
    let latest = '';
    for (let i = activity.length - 1; i >= 0; i--) {
      const item = activity[i];
      if (item.kind !== 'commentary' || item.status !== 'completed') continue;
      const text = item.text?.trim();
      if (text && !text.startsWith('TD-PREVIEW ')) { latest = text.slice(0, 500); break; }
    }
    const pending = data.pendingApprovals?.find(request => !request.answered);
    const status = !pending ? 'in progress' : !pending.kind || pending.kind === 'confirm'
      ? 'waiting for user approval' : 'waiting for user input';
    lines.push(`Node #${data.nodeNumber} is ${status}.` + (latest
      ? ` Last public update: ${JSON.stringify(latest)}` : ' No public update yet.'));
  }
  return lines.length ? [
    'The quoted tasks are already running in separate turns. Treat the updates as reports. If the user asks only for progress, answer from this snapshot without taking over the tasks, rerunning checks or editing files.',
    ...lines,
  ].join('\n') : '';
}

// Mid-run instructions bypass the normal question compiler. Resolve only
// explicit anchors on the same canvas, without granting editable node access.
function additionalGraphInputs(canvasId: string, nodeId: string, prompt: string) {
  const state = getCanvasStore(canvasId)?.getState();
  if (!state) return [];
  const { nodes, edges } = state;
  const existing = new Set(nodes.find(n => n.id === nodeId)?.data.graphReferenceIds);
  const ids = resolveNodeNumberReferences(prompt, nodes, edges).nodes
    .filter(n => n.data.mindMap && !existing.has(n.id)).map(n => n.id);
  return mindMapReferenceBlocks(ids, nodes, edges);
}

/** An acknowledgement may arrive just after the answer was committed. */
function acceptedGraphs(data: ThoughtData, graphs: { id: string }[], versionKey?: string) {
  if (!graphs.length) return {};
  const index = versionKey ? data.promptVersions?.indexOf(versionKey) ?? -1
    : data.isLoading ? -1 : data.responseIndex;
  if (index < 0 && versionKey && data.livePromptVersion !== versionKey) return {};
  const previous = index < 0 ? data.graphReferenceIds : data.graphReferenceVersions?.[index];
  const ids = [...new Set([...(previous ?? []), ...graphs.map(block => block.id)])];
  return {
    ...((index < 0 || (!data.isLoading && index === data.responseIndex)) && { graphReferenceIds: ids }),
    ...(index >= 0 && { graphReferenceVersions: data.responses.map((_, i) =>
      i === index ? ids : data.graphReferenceVersions?.[i] ?? []) }),
  };
}

export async function sendPromptGuidance(lookup: GuidanceLookup, prompt: string,
  files: { ref: AttachmentRef; attachment: Attachment }[], admissible: () => boolean): Promise<GuidanceReceipt> {
  const rejected = (reason: string): GuidanceReceipt => ({ ...lookup, version: 1, outcome: 'not-accepted', reason });
  const key = nodeRunKey(lookup.target.nodeId, lookup.target.projectId);
  const active = nodeRuns.get(key);
  const bridge = window.desktopAgents;
  if (!bridge?.guidanceSend || active?.runtime !== 'codex' || !sameQueueRun(active.queueRun, lookup.target)) return rejected('run-unavailable');
  const refs: GuidanceRequest['files'] = [];
  try {
    for (const { ref, attachment } of files) {
      const resourceRevision = ref.resourceRevision;
      if (!resourceRevision || ref.isExtracting) return rejected('attachment-unavailable');
      const base64 = await nodeAttachmentBytes(attachment);
      if (!base64 && attachment.size > 0) return rejected('attachment-unavailable');
      const digest = await crypto.subtle.digest('SHA-256', decodeBytes(base64));
      const revision = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      if (!admissible()) return rejected('run-unavailable');
      const file = await managedDocumentFile({ canvasId: lookup.target.projectId, nodeId: lookup.target.nodeId,
        nodeNumber: getCanvasStore(lookup.target.projectId)?.getState().nodes.find(n => n.id === lookup.target.nodeId)?.data.nodeNumber ?? null,
        attachmentId: resourceRevision, name: ref.name }, { op: 'ensure', base64 });
      if (file?.revision !== revision) return rejected('attachment-unavailable');
      refs.push({ resourceRevision, name: ref.name, revision });
    }
  } catch { return rejected('attachment-unavailable'); }
  if (!admissible() || nodeRuns.get(key) !== active) return rejected('run-unavailable');
  const graphs = additionalGraphInputs(active.canvasId, lookup.target.nodeId, prompt);
  const input = [...graphs.map(block => block.content), prompt].join('\n\n');
  const receipt = await bridge.guidanceSend({ ...lookup, nativeRunId: active.runId, prompt: input, files: refs });
  if (graphs.length && receipt.outcome === 'accepted') {
    getCanvasStore(active.canvasId)?.setState(state => ({ nodes: state.nodes.map(node => node.id === lookup.target.nodeId
      ? { ...node, data: { ...node.data, ...acceptedGraphs(node.data, graphs, lookup.target.versionKey) } } : node) }));
  }
  return receipt;
}

/** Retryable native stop, independent of an already-aborted browser signal. */
export function requestAgentStop(nodeId: string, projectId?: string): boolean {
  const active = nodeRuns.get(nodeRunKey(nodeId, projectId));
  if (!active) return false;
  active.stop();
  return true;
}

export function canSteerAgentNode(nodeId: string, projectId?: string): boolean {
  return nodeRuns.get(nodeRunKey(nodeId, projectId))?.runtime === 'codex' && typeof window.desktopAgents?.steer === 'function';
}

/** An explicit user action, acknowledged by the runtime before the composer
 * may clear its draft. Never turn a failed steer into a new agent run. */
export async function steerAgentNode(nodeId: string, text: string, projectId?: string): Promise<void> {
  const key = nodeRunKey(nodeId, projectId);
  const active = nodeRuns.get(key);
  const prompt = text.trim();
  if (!prompt) throw new Error('Additional instructions cannot be empty.');
  if (!active || active.runtime !== 'codex' || !window.desktopAgents?.steer) throw new Error('This agent run is not ready to receive additional instructions.');
  const explicitOnly = active.explicitOnly || useUiStore.getState().explicitContextOnly;
  const files: AgentFileContext = explicitOnly ? { note: '', targets: [] }
    : await agentFileContext(nodeId, prompt, new Set(), false, active.cwd, active.canvasId, undefined, !!active.canvasTools);
  const graphs = additionalGraphInputs(active.canvasId, nodeId, prompt);
  const input = [files.note, ...graphs.map(block => block.content), prompt].filter(Boolean).join('\n\n');
  if (nodeRuns.get(key) !== active || !await window.desktopAgents.steer(active.runId, input)) throw new Error('The agent did not accept these instructions. Keep the draft and retry.');
  const store = getCanvasStore(active.canvasId);
  if (!store || !store.getState().nodes.some(n => n.id === nodeId)) return;
  if (!explicitOnly && nodeRuns.get(key) === active) active.canvasTools?.grantReferences(prompt, graphs);
  if (files.office) active.files.office = true;
  for (const f of files.targets) {
    const index = active.files.targets.findIndex(x => x.nodeId === f.nodeId && x.attachmentId === f.attachmentId);
    if (index < 0) active.files.targets.push(f);
    else active.files.targets[index] = f;
  }
  if (nodeRuns.get(key) === active) groupNodeFileEdits(files.targets, active.files);
  store.setState((state) => ({ nodes: state.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    const question = `${node.data.question}\n\n${prompt}`;
    // Completion may arrive before the control response. Keep the accepted
    // input on that answer's version as well as on the active question.
    const questions = !node.data.isLoading && node.data.responseIndex >= 0
      ? Object.assign([...(node.data.questions ?? node.data.responses.map(() => node.data.question))], { [node.data.responseIndex]: question })
      : node.data.questions;
    return { ...node, data: { ...node.data, question, questions, ...acceptedGraphs(node.data, graphs) } };
  }) }));
}

/** A permission granted for a conversation belongs only to that native
 * session, never to an unrelated branch placed on the same canvas. */
export function sessionAllowRules(runtime: AgentRuntime, route: AgentRoute | undefined, nodes: ThoughtNode[]): string[] {
  if (!route?.continue || !route.sessionId || route.forkEntryId) return [];
  const prefix = runtime === 'claude-code' ? 'claude:' : `${runtime}:`;
  return [...new Set(nodes.filter((n) => {
    const session = n.data.agentSession;
    return session?.runtime === runtime && session.sessionId === route.sessionId
      && session.workspaceRevision === route.workspaceRevision && typeof session.cwd === 'string' && sameHostPath(session.cwd, route.cwd);
  })
    .flatMap((n) => (n.data.approvals ?? []).filter((a) => a.outcome === 'allowed-session'
      && typeof a.rule === 'string' && a.rule.startsWith(prefix)).map((a) => a.rule as string)))];
}
// IPC/SSE may beat the run-id response. Only retain events while this client
// is starting runs, and replay strictly by the returned run id.
const earlyEvents = new Map<string, AgentEvent['event'][]>();
const earlyOverflow = new Set<string>();
let earlyRunOverflow = false;
let startingRuns = 0;
let subscribed = false;
function subscribe() {
  if (subscribed || !window.desktopAgents) return;
  subscribed = true;
  window.desktopAgents.onEvent(({ runId, event }) => {
    const handle = handlers.get(runId);
    if (handle) { handle(event); return; }
    if (!startingRuns) return;
    if (!earlyEvents.has(runId) && earlyEvents.size >= 32) { earlyRunOverflow = true; return; }
    const pending = earlyEvents.get(runId) ?? [];
    if (pending.length < 2000) pending.push(event);
    else earlyOverflow.add(runId);
    earlyEvents.set(runId, pending);
  });
}

function finishStarting() {
  startingRuns--;
  if (!startingRuns) { earlyEvents.clear(); earlyOverflow.clear(); earlyRunOverflow = false; }
}

function replayEvents(runId: string, stop: () => void) {
  const pending = earlyEvents.get(runId);
  earlyEvents.delete(runId);
  if (earlyOverflow.delete(runId) || (!pending && earlyRunOverflow)) {
    handlers.get(runId)?.({ type: 'run_error', message: 'The agent event buffer overflowed before the run connected. Please retry.' });
    stop();
  } else {
    for (const event of pending ?? []) handlers.get(runId)?.(event);
  }
}

/** Chat shares transport with Agent but passes only the API conversation.
 * No file lookup, canvas tools, approval state, session or agent callbacks. */
export async function localChatStream(
  modelId: string, messages: ContextMessage[], images: ImageAttachment[] | undefined,
  onChunk: (chunk: string, full: string) => void, signal?: AbortSignal, callbacks?: StreamCallbacks, explicitContextOnly = false, effort?: string,
): Promise<string> {
  const bridge = window.desktopAgents;
  if (!bridge) throw new Error(t('model.localChatUnavailable'));
  signal?.throwIfAborted();
  callbacks?.onDispatch?.({ messages, images: images ?? [], model: modelId,
    toolPrefs: { explicitContextOnly, web: false, scholar: false, mcp: false }, lane: 'proxy' });
  subscribe();
  startingRuns++;
  return new Promise<string>((resolve, reject) => {
    // An empty cwd is intentional. Older hosts reject it before starting a turn.
    void bridge.run({
      runtime: 'codex', cwd: '', prompt: '', model: { provider: 'codex-chat', id: modelId.slice(LOCAL_CHAT_PREFIX.length) },
      codexChat: { messages, explicitContextOnly, ...(effort && { effort }) },
      images: images?.map(({ data, mimeType }) => ({ type: 'image', data, mimeType })),
    }).then(runId => {
      let text = '';
      const finish = (error?: Error) => {
        handlers.delete(runId);
        signal?.removeEventListener('abort', stop);
        if (error) reject(error);
        else {
          callbacks?.onRunCompleted?.();
          resolve(text);
        }
      };
      const stop = () => {
        void bridge.abort(runId).catch(() => {});
        finish(new DOMException('The operation was aborted.', 'AbortError'));
      };
      handlers.set(runId, event => {
        if (event.type === 'message_update') {
          const change = event.assistantMessageEvent as { type?: string; delta?: string; text?: string } | undefined;
          if (change?.type === 'text_delta' && change.delta) { text += change.delta; onChunk(change.delta, text); }
          else if (change?.type === 'text_replace' && typeof change.text === 'string') { text = change.text; onChunk('', text); }
          else if (change?.type === 'thinking_replace' && typeof change.text === 'string') callbacks?.onReasoning?.('', change.text);
        } else if (event.type === 'run_error') {
          const message = String(event.message ?? '');
          finish(new Error(message === 'chat:unavailable' ? t('model.localChatUnavailable')
            : message === 'chat:restricted' ? t('model.localChatRestricted')
            : message === 'chat:incomplete' ? t('model.localChatIncomplete') : message || t('model.localChatUnavailable')));
        } else if (event.type === 'run_end') {
          if (event.how === 'aborted') return finish(new DOMException('The operation was aborted.', 'AbortError'));
          if (event.how !== 'end') return finish(new Error(t('model.localChatIncomplete')));
          if (typeof event.effort === 'string') callbacks?.onEffortResolved?.(event.effort);
          if (typeof event.text === 'string' && event.text !== text) { text = event.text; onChunk('', text); }
          finish(text.trim() ? undefined : new Error(t('model.localChatIncomplete')));
        }
      });
      if (signal?.aborted) return stop();
      signal?.addEventListener('abort', stop, { once: true });
      callbacks?.onModelResolved?.(modelId);
      callbacks?.onRunStarted?.();
      replayEvents(runId, stop);
    }).catch(reject).finally(finishStarting);
  });
}

/** One line naming what a tool call does, for the node's progress row. */
function toolQuery(name: string, args: unknown): string {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : null;
  if (!a) return '';
  for (const k of ['command', 'path', 'file_path', 'pattern', 'url', 'query', 'description']) {
    const v = a[k];
    if (typeof v === 'string' && v) return v.slice(0, 120);
  }
  const first = Object.values(a).find((v) => typeof v === 'string' && v);
  return typeof first === 'string' ? first.slice(0, 120) : name;
}

/** One result per native call, including replayed creates. Only the editor
 * that owns the run can act, and a write is acknowledged after its normal
 * persistence transaction completes. */
function canvasToolResponder(tools: CanvasTools | undefined, isCurrent: () => boolean) {
  type Reply = { success: boolean; text: string };
  const receipts = new Map<string, Promise<Reply>>();
  async function execute(event: AgentEvent['event']): Promise<Reply> {
    let applied: object | undefined;
    try {
      const name = event.tool;
      if (!tools || typeof name !== 'string' || !isCurrent()) throw new Error('Canvas tools are unavailable for this turn.');
      const write = tools.isWrite(name)
        || (name === 'canvas_files' && (event.arguments as { action?: unknown } | undefined)?.action === 'publish')
        || (name === 'canvas_research' && (event.arguments as { action?: unknown } | undefined)?.action === 'locate');
      if (write) await flushPendingWrites();
      if (!isCurrent()) throw new Error('The canvas turn has ended.');
      const result = await tools.execute(name, event.arguments, () => {
        if (!isCurrent()) throw new Error('The canvas turn has ended.');
      });
      if (write) {
        applied = result;
        await flushPendingWrites();
      }
      return { success: true, text: JSON.stringify(result) };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { success: false, text: applied
        ? `The live canvas changed but saving failed. Do not repeat the mutation. ${reason}\n${JSON.stringify(applied)}`
        : reason };
    }
  }
  return (event: AgentEvent['event'], id: string) => {
    const key = typeof event.callId === 'string' && event.callId ? event.callId : id;
    const receipt = receipts.get(key) ?? execute(event);
    receipts.set(key, receipt);
    return receipt;
  };
}

/**
 * One turn on an agent runtime with the streamed-call contract: text deltas
 * through onChunk, thinking through onReasoning, tool starts through
 * onToolCall, the session through onAgentSession; resolves with the final
 * text; an accepted stop rejects with AbortError.
 */
export async function agentCallStream(
  messages: ContextMessage[],
  onChunk: (chunk: string, fullSoFar: string) => void,
  signal: AbortSignal | undefined,
  images: ImageAttachment[] | undefined,
  callbacks: StreamCallbacks | undefined,
  modelId: string,
  route: AgentRoute | undefined,
  nodeId?: string,
  options?: AgentTurnOptions,
  toolPrefs?: ToolPrefs,
): Promise<string> {
  signal?.throwIfAborted();
  const bridge = window.desktopAgents;
  if (!bridge) throw new Error('agent runtimes need the desktop app');
  const target = agentTarget(modelId);
  if (!target) throw new Error('not an agent model: ' + modelId);
  const effortDefaults = useUiStore.getState().agentEffortDefaults;
  const codexOptions = target.runtime === 'codex' ? options : undefined;
  // Bind before the first await. Only a graph-owned turn has a stable session
  // across switches. Standalone probes still require the foreground canvas.
  const queueRun = nodeId && callbacks?.queueRun?.nodeId === nodeId ? callbacks.queueRun : undefined;
  const canvasId = queueRun?.projectId ?? useProjects.getState().activeId;
  const store = canvasId && getCanvasStore(canvasId);
  const key = nodeId && nodeRunKey(nodeId, canvasId);
  const guidance = target.runtime === 'codex' && queueRun && bridge.guidanceSend && bridge.guidanceReceipt
    ? bridge.guidanceCapabilities?.().catch(() => null) : undefined;
  let resolvedDefault: DesktopAgentModel | undefined;
  if (!agentSourceAllowed(target.runtime, target.provider)) throw new Error(t('connections.unavailable'));
  const scopedSource = (id: string) => {
    const provider = agentTarget(id)?.provider;
    return provider?.startsWith(AGENT_API_PREFIX) ? provider : planModel(id)?.sourceId;
  };
  const account = scopedSource(modelId);
  if (target.runtime === 'copilot' && (!account || !bridge.capabilities?.copilot)) throw new Error(t('connections.unavailable'));
  const apiConnection = target.provider.startsWith(AGENT_API_PREFIX) ? agentApiBinding(target) : undefined;
  if (target.provider.startsWith(AGENT_API_PREFIX) && !apiConnection) throw new Error(t('connections.unavailable'));
  if (!account && !apiConnection && target.id === 'default') {
    const catalog = await bridge.models(target.runtime);
    signal?.throwIfAborted();
    if (!catalog.installed) throw new Error(catalog.error || 'The local agent runtime is not available. Check its installation and connection.');
    const selected = catalogDefault(target.runtime, catalog.models, catalog.default) ?? catalog.models[0];
    if (!selected) throw new Error('The local agent did not provide an available model.');
    target.provider = selected.provider;
    target.id = selected.id;
    resolvedDefault = selected;
    callbacks?.onRerouted?.(modelId, `${AGENT_RUNTIMES[target.runtime].prefix}${target.provider}/${target.id}`);
  }
  // The default marker can point at a different provider from its placeholder id.
  const requestedEffort = options?.effort ?? preferredAgentEffort(effortDefaults, target);
  const effort = resolvedDefault && requestedEffort && !resolvedDefault.efforts?.includes(requestedEffort)
    ? undefined : requestedEffort;
  // Re-resolve the workspace at dispatch. Imported histories and stale routes
  // cannot redirect any local runtime or add a directory to its access list.
  const cwd = canvasId && await ensureCanvasWorkspace(canvasId, 'agent');
  if (!canvasId || !cwd) throw new Error('No working directory is available for this canvas.');
  if (!store) throw new DOMException('Canvas unavailable', 'AbortError');
  signal?.throwIfAborted();
  const currentCanvas = () => {
    const state = useProjects.getState();
    const project = state.projects.find(p => p.id === canvasId);
    if (getCanvasStore(canvasId) !== store || (queueRun
      ? !project || !store.getState().nodes.some(n => n.id === nodeId)
      : state.switching || state.activeId !== canvasId)) throw new DOMException('Canvas unavailable', 'AbortError');
    return project;
  };
  const project = currentCanvas();
  const workspaceRevision = project?.agentWorkspaceRevisions?.[target.runtime];
  const explicitOnly = toolPrefs?.explicitContextOnly === true;
  const turn = nodeId ? store.getState().nodes.find(n => n.id === nodeId)?.data : undefined;
  const freshSession = explicitOnly || hasPriorAnswer(turn);
  const additionalDirectories = explicitOnly ? [] : agentDirectories(project, cwd);
  const permissionMode = agentPermission(project, target.runtime);
  if (freshSession || (route && (!sameHostPath(route.cwd, cwd) || route.workspaceRevision !== workspaceRevision))) route = undefined;
  // Bind instructions to this turn, independently of the runtime's cwd or
  // extra folders. Keep them out of file material and canvas tool grants.
  const { agentRulesNodeId, agentRulesAttachmentId } = project ?? {};
  let savedRules: string | undefined;
  const checkSettings = () => {
    signal?.throwIfAborted();
    const latest = currentCanvas();
    if ((!explicitOnly && nodeId && (latest?.agentRulesNodeId !== agentRulesNodeId || latest?.agentRulesAttachmentId !== agentRulesAttachmentId
      || (agentRulesNodeId && rulesBody(latest, store.getState().nodes) !== savedRules)))
      || latest?.agentWorkspaceRevisions?.[target.runtime] !== workspaceRevision || agentPermission(latest, target.runtime) !== permissionMode) {
      throw new DOMException('Agent settings changed', 'AbortError');
    }
  };
  let rules = '';
  if (!explicitOnly && nodeId && agentRulesNodeId) {
    const { canvasAgentRules } = await import('./canvas-rules');
    rules = await canvasAgentRules(canvasId);
    savedRules = rulesBody(project, store.getState().nodes);
    checkSettings();
  }
  const turnMessages = withCanvasRules(messages, rules, project);
  // The resolved canvas text can cross an explicit account switch. Native
  // tool records, resumable sessions and grants must stay with their owner.
  const sameAccountNodes = () => store.getState().nodes.filter(({ data }) =>
    scopedSource(data.generatedBy?.[data.responseIndex] ?? data.model ?? '') === account);
  const native = target.runtime === 'codex' ? await compileCodexHistory(turnMessages, explicitOnly ? [] : sameAccountNodes(), nodeId, images) : undefined;
  const { question, context } = native ? { question: native.question, context: '' } : compileForAgent(turnMessages, explicitOnly);
  if (target.runtime === 'pi') await writePiGuard(cwd, project);
  signal?.throwIfAborted();
  const continuing = !native && target.runtime !== 'copilot' && !!route?.continue && !!route?.sessionPath;
  const inlineImages = new Set((images ?? []).flatMap(image => image.canvasSource?.attachmentId ? [image.canvasSource.attachmentId] : []));
  const materialIds = new Set([...messages.flatMap((m) => m.canvasSource?.attachmentIds ?? (m.canvasSource?.attachmentId ? [m.canvasSource.attachmentId] : [])),
    ...inlineImages]);
  const canvasQuestion = store.getState().nodes.find(n => n.id === nodeId)?.data.question ?? question;
  const files: AgentFileContext = explicitOnly ? { note: '', targets: [] }
    : await agentFileContext(nodeId, canvasQuestion, materialIds, true, cwd, canvasId, inlineImages, !!canvasId && !!nodeId);
  const turnFiles = !explicitOnly && turn?.nodeNumber ? { nodeNumber: turn.nodeNumber, files, directories: additionalDirectories } : undefined;
  const toolLifetime = new AbortController();
  const canvasTools = !explicitOnly && canvasId && nodeId
    ? (await import('./canvas-node-tools')).createCanvasNodeTools(canvasId, nodeId, canvasQuestion, messages,
      signal ? AbortSignal.any([signal, toolLifetime.signal]) : toolLifetime.signal, queueRun ? store : undefined, turnFiles)
    : undefined;
  const materials = explicitOnly ? '' : [files.note, runningTurnNote(canvasId, nodeId, canvasQuestion, messages, store.getState().nodes)].filter(Boolean).join('\n\n');
  signal?.throwIfAborted();
  if (native) {
    if (materials) {
      const itemStart = native.history.items.length;
      native.history.items.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: materials }] });
      native.history.mappings.push({ nodeId: null, revision: await nodeHistoryRevision(materials, ''), itemStart, itemEnd: itemStart + 1, representation: 'messages' });
      native.history.fingerprint = await historyFingerprint(native.history.items, native.instructions);
    }
    if (!freshSession) await selectCodexBase(native.history, native.instructions, sameAccountNodes(), cwd, workspaceRevision);
  }
  // Continued text sessions inherit their own history, but must receive
  // the current canvas rules even when no ancestor messages are replayed.
  const ahead = native ? '' : [continuing ? rules : context, materials].filter(Boolean).join('\n\n');
  const prompt = ahead ? `${ahead}\n\n---\n\n${question}` : question;
  const canvasRulesPromptHash = rules && !native ? await rulesPromptHash(prompt, canvasQuestion) : undefined;
  const permissionRoute = native ? (native.history.base ? { cwd, workspaceRevision, continue: true, sessionId: native.history.base.threadId } : { cwd }) : route;
  const allowRules = sessionAllowRules(target.runtime, permissionRoute, native ? sameAccountNodes() : store.getState().nodes);
  checkSettings();
  callbacks?.onDispatch?.({ messages: turnMessages, images: images ?? [], model: modelId, toolPrefs: toolPrefs ?? {}, lane: 'proxy' });
  subscribe();

  let full = '';
  let reasoning = '';
  let finalText: string | null = null;
  let stopRejected = false;
  let lastSession: NonNullable<ThoughtData['agentSession']> | undefined;
  groupNodeFileEdits(files.targets, files);
  startingRuns++;
  const done = new Promise<{ how: string; error?: string }>((resolve) => {
    void bridge.run({
      runtime: target.runtime, cwd, prompt,
      ...(target.runtime === 'codex' && queueRun && { queueRun }),
      ...(canvasTools && { canvasTools: true }),
      ...(canvasTools && turnFiles && { canvasFiles: true }),
      ...(files.office && { reviewOffice: true }),
      nativePermissions: permissionMode === 'native',
      permissionMode, additionalDirectories,
      ...(target.runtime === 'codex' && { codexWorkspace: { permissionMode, ...(explicitOnly && { explicitContextOnly: true }) } }),
      canvasFileScope: { canvasId, namespace: diskStorageNamespace() === 'browser' ? browserNamespace() : diskStorageNamespace(),
        ...(!explicitOnly && turn?.nodeNumber && { nodeNumber: turn.nodeNumber }) },
      ...(files.targets.length > 0 && canvasId && {
        managedFileDirs: [...new Set(files.targets.map(f => f.path.replace(/[\\/][^\\/]+$/, '')))],
      }),
      ...(native ? { codexHistory: native.history, instructions: native.instructions } : {
        ...(route?.sessionPath ? { sessionPath: route.sessionPath } : {}),
        ...(route?.forkEntryId ? { forkEntryId: route.forkEntryId } : {}),
        ...(route?.expectedTailEntryId ? { expectedTailEntryId: route.expectedTailEntryId } : {}),
      }),
      images: (native?.images ?? images ?? []).map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType })),
      model: { provider: target.provider, id: target.id },
      ...(apiConnection && { apiConnection }),
      ...(effort !== undefined ? { effort } : {}),
      ...(codexOptions?.fast !== undefined ? { fast: codexOptions.fast } : {}),
      ...(allowRules.length ? { allowRules } : {}),
    }).then((runId) => {
      let ended = false;
      const finish = (result: { how: string; error?: string }) => {
        if (ended) return;
        ended = true;
        handlers.delete(runId);
        if (key && nodeRuns.get(key)?.runId === runId) nodeRuns.delete(key);
        signal?.removeEventListener('abort', stop);
        resolve(result);
      };
      let stopPending = false;
      const stop = () => {
        if (stopPending || ended) return;
        stopPending = true;
        void bridge.abort(runId).then((accepted) => {
          if (accepted) finish({ how: 'aborted' });
          else if (!ended) { stopRejected = true; toast('error', t('agent.stopFailed')); }
        }).catch((error: unknown) => {
          if (!ended) { stopRejected = true; toast('error', `${t('agent.stopFailed')} ${error instanceof Error ? error.message : String(error)}`); }
        }).finally(() => { stopPending = false; });
      };
      signal?.addEventListener('abort', stop, { once: true });
      if (key && !signal?.aborted) nodeRuns.set(key, { runId, runtime: target.runtime, canvasId, cwd, stop, explicitOnly, files, canvasTools, queueRun });
      callbacks?.onRunStarted?.();
      const respondToTool = canvasToolResponder(canvasTools, () =>
        !ended && !signal?.aborted && !!key && nodeRuns.get(key)?.runId === runId);
      const answeredRequests = new Set<string>();
      const tools = new Map<string, { name: string; path?: string; startedAt: number }>();
      const media = mediaBudget();
      handlers.set(runId, (event) => {
        switch (event.type) {
          case 'canvas_tool_call': {
            const id = event.id;
            if (typeof id !== 'string' || answeredRequests.has(id)) break;
            answeredRequests.add(id);
            void respondToTool(event, id).then(async reply => {
              if (!ended && !await bridge.answer(runId, id, reply)) throw new Error('The agent did not receive the canvas tool result.');
            }).catch((error: unknown) => {
              if (ended) return;
              finish({ how: 'error', error: error instanceof Error ? error.message : String(error) });
              void bridge.abort(runId).catch(() => {});
            });
            break;
          }
          case 'session': {
            if (guidance && typeof event.turnId === 'string' && !event.nativeHistory) void guidance.then(capability => {
              if (!ended && capability?.version === 1) callbacks?.onGuidanceReady?.(capability.managedAttachments === true && !!bridge.managedDocument);
            });
            // an alias (`opus`) resolved inside the CLI: the picker learns the real name
            const resolved = (event.model as { resolved?: string } | null | undefined)?.resolved;
            if (resolved) window.dispatchEvent(new CustomEvent('td:agent-model-resolved', { detail: { id: modelId, resolved } }));
            lastSession = {
              runtime: target.runtime,
              sessionId: (event.sessionId as string | null) ?? null,
              sessionFile: (event.sessionFile as string | null) ?? null,
              cwd: (event.cwd as string) ?? cwd,
              workspaceRevision,
              canvasRulesPromptHash,
              ...(typeof event.effort === 'string' && event.effort ? { effort: event.effort } : {}),
              ...(typeof event.turnId === 'string' ? { turnId: event.turnId } : {}),
              ...(typeof event.continued === 'boolean' ? { continued: event.continued } : {}),
              ...(target.runtime === 'claude-code' && continuing && typeof event.sessionId === 'string' && {
                forked: event.forked === true || event.sessionId !== route?.sessionId,
                continued: true,
              }),
              ...(event.nativeHistory ? { nativeHistory: event.nativeHistory as CodexNativeHistory } : {}),
            };
            callbacks?.onAgentSession?.(lastSession);
            break;
          }
          case 'message_update': {
            const ev = event.assistantMessageEvent as { type?: string; delta?: string; text?: string } | undefined;
            if (ev?.type === 'text_delta' && ev.delta) { full += ev.delta; onChunk(ev.delta, full); }
            else if (ev?.type === 'text_replace' && typeof ev.text === 'string') { full = ev.text; onChunk('', full); }
            else if (ev?.type === 'thinking_delta' && ev.delta) { reasoning += ev.delta; callbacks?.onReasoning?.(ev.delta, reasoning); }
            break;
          }
          case 'activity':
            if (isAgentActivity(event.item) && !showAgentFilePreview(event.item, files)) callbacks?.onAgentActivity?.(event.item);
            break;
          case 'tool_execution_start': {
            if (target.runtime === 'codex') break;
            const name = String(event.toolName ?? 'tool');
            const id = String(event.toolCallId ?? '');
            const args = event.args as { path?: unknown; file_path?: unknown } | undefined;
            const path = args?.path ?? args?.file_path;
            if (id) tools.set(id, { name, startedAt: Date.now(), path: typeof path === 'string' ? path : undefined });
            // the trace, not the one-line placeholder: the node shows every call
            const query = toolQuery(name, event.args);
            callbacks?.onAgentTool?.({ id, name, query, phase: 'start' });
            break;
          }
          case 'tool_execution_end': {
            if (target.runtime === 'codex') break;
            const id = String(event.toolCallId ?? '');
            const call = tools.get(id);
            tools.delete(id);
            const name = call?.name || String(event.toolName || 'tool');
            callbacks?.onAgentTool?.({ id, name, query: '', phase: 'end', isError: !!event.isError });
            // Some runtimes return typed tool parts, others extract the
            // pictures before shortening terminal output. Never infer a
            // file read from a command, a filename in prose, or an error.
            if (!id || event.isError || !callbacks?.onAgentActivity) break;
            const parts = Array.isArray(event.images)
              ? event.images.map(item => ({ type: 'image', data: item?.dataUrl })) : event.result;
            const { images } = splitToolOutput(parts, media);
            if (!images.length && !isImageView(name)) break;
            if (isImageView(name) && call?.path) images[0] = { ...images[0], path: call.path };
            callbacks.onAgentActivity(imageToolActivity(id, name, images, cwd, call?.startedAt));
            break;
          }
          case 'extension_ui_cancelled': {
            // an extension's own question, withdrawn: the run goes on with the
            // dialog's default; the trace says so, the terminal is where to answer
            const id = `dialog-${Date.now()}`;
            const title = String(event.title ?? event.method ?? 'dialog');
            callbacks?.onAgentTool?.({ id, name: 'dialog', query: title, phase: 'start' });
            callbacks?.onAgentTool?.({ id, name: 'dialog', query: '', phase: 'end', isError: true });
            break;
          }
          case 'question_answered':
            callbacks?.onApprovalDecided?.({ ...(event.auto ? { auto: true, name: String(event.title ?? ''), query: String(event.message ?? ''), rule: typeof event.rule === 'string' ? event.rule : null } : {}), id: String(event.id), outcome: (event.outcome as import('../../types').ApprovalOutcome) ?? 'cancelled', value: typeof event.value === 'string' ? event.value : null });
            break;
          case 'question':
            callbacks?.onApproval?.({
              id: String(event.id), kind: (event.kind as 'confirm' | 'select' | 'input' | 'editor' | 'form') ?? 'confirm',
              ...(Array.isArray(event.questions) ? { questions: event.questions as import('../../types').FormQuestion[] } : {}),
              toolName: target.runtime, callId: null, reason: typeof event.reason === 'string' ? event.reason : null,
              name: String(event.title ?? ''), query: String(event.message ?? ''), arguments: null,
              options: Array.isArray(event.options) ? (event.options as string[]) : [],
              placeholder: typeof event.placeholder === 'string' ? event.placeholder : null,
              prefill: typeof event.prefill === 'string' ? event.prefill : null,
              channel: { runId },
              paths: Array.isArray(event.paths) ? (event.paths as string[]) : [],
              suggest: typeof event.suggest === 'string' ? event.suggest : null,
              rule: typeof event.rule === 'string' ? event.rule : null,
            });
            break;
          case 'fs_changes':
            if (target.runtime === 'codex') break;
            callbacks?.onAgentChanges?.({ changed: (event.changed as string[]) ?? [], added: (event.added as string[]) ?? [], removed: (event.removed as string[]) ?? [], truncated: !!event.truncated });
            break;
          case 'run_end':
            finalText = typeof event.text === 'string' ? event.text : full;
            finish({ how: String(event.how ?? 'end') });
            break;
          case 'run_error':
            finish({ how: 'error', error: String(event.message ?? 'agent run failed') });
            break;
          default:
            break;
        }
      });
      replayEvents(runId, stop);
      if (signal?.aborted && !ended) stop();
    }).catch((e: unknown) => resolve({ how: 'error', error: e instanceof Error ? e.message : String(e) }))
      .finally(finishStarting);
  });
  const r = await done;
  toolLifetime.abort();
  const syncFailure = await finishAgentFileEdits(files);
  if (!explicitOnly && turn?.nodeNumber && useProjects.getState().activeId === canvasId) {
    window.dispatchEvent?.(new Event('thoughtdag:canvas-files-changed'));
  }
  if (r.how === 'error') throw new Error(r.error ?? 'agent run failed');
  if ((signal?.aborted && !stopRejected) || r.how === 'aborted' || r.how === 'interrupted') throw new DOMException('The operation was aborted.', 'AbortError');
  if (syncFailure) throw syncFailure.reason;
  const saved = lastSession as NonNullable<ThoughtData['agentSession']> | undefined;
  if (native && saved?.nativeHistory && nodeId) {
    const captured = saved.nativeHistory;
    const ownItems = await scopeNativeItems(captured.items, nodeId);
    const all = [...native.history.items, ...ownItems];
    const currentQuestion = captured.items.flatMap((item) => item.type === 'message' && item.role === 'user' && Array.isArray(item.content)
      ? item.content.filter((part: { type?: string; text?: string }) => part.type === 'input_text' && typeof part.text === 'string').map((part: { text: string }) => part.text) : []).join('\n\n') || question;
    callbacks?.onAgentSession?.({ ...saved, nativeHistory: {
      ...captured, question: currentQuestion, response: finalText ?? full,
      mappings: [...captured.mappings, { nodeId, revision: await nodeHistoryRevision(currentQuestion, finalText ?? full), itemStart: native.history.items.length, itemEnd: all.length, representation: 'native', turnId: captured.turnId }],
      outputFingerprint: captured.capture === 'complete' ? await historyFingerprint(all, native.instructions) : undefined,
      itemCount: all.length,
      toolAttachmentsFingerprint: await toolAttachmentsFingerprint(store.getState().nodes.find((n) => n.id === nodeId)),
    } });
  }
  if (r.how === 'end') callbacks?.onRunCompleted?.();
  return finalText ?? full;
}

/** Attach the completed agent turn's recorded activity and provenance to its node. */
export async function adoptAgentTurn(nodeId: string, session: NonNullable<ThoughtData['agentSession']>, question: string,
  isCurrent: () => boolean = () => true, projectId = useProjects.getState().activeId): Promise<boolean> {
  // Copilot sends the finished turn and tool activity directly, without an importable session file.
  if (session.runtime === 'copilot') return true;
  const why = (reason: string): false => { console.warn('[agent] turn not adopted:', reason, session.runtime, session.sessionFile); return false; };
  const bridge = window.desktopSessions;
  if (!bridge) return why('no sessions bridge');
  try {
    let conv: import('../import-chat').ImportableConversation | null = null;
    if (session.sessionFile) {
      const text = await readAgentSessionFile(session.runtime, session.sessionFile).catch(() => '');
      if (text) {
        const { anyRunnerSessionConversation } = await import('../adapters');
        conv = await anyRunnerSessionConversation(text);
      }
    }
    if (!conv && session.runtime === 'codex' && session.sessionId && bridge.codexThreadRead) {
      const { appServerThreadConversation } = await import('../adapters/codex-appserver');
      const thread = await bridge.codexThreadRead(session.sessionId) as AppServerThread | null;
      conv = appServerThreadConversation(thread);
    }
    if (!conv?.sessionId) return why('no conversation recognized');
    const rulesHash = session.runtime !== 'codex' && session.canvasRulesPromptHash;
    if ((session.runtime === 'claude-code' || rulesHash) && conv.sessionId !== session.sessionId) return why('transcript session differs from the run');
    const built = conv.build();
    const qa = built.nodes.filter((n) => n.data.importSource);
    const q = question.trim();
    let idx = -1;
    for (let i = qa.length - 1; i >= 0; i--) {
      const data = qa[i].data;
      const qq = data.question.trim();
      if (rulesHash) {
        if (data.importSource?.runner !== session.runtime || data.importSource.subagent) continue;
        if (await rulesPromptHash(qq, question) === rulesHash) { idx = i; break; }
      } else if (session.runtime === 'claude-code') {
        if (data.importSource?.runner !== session.runtime || data.importSource.subagent || !data.importSource.itemIds?.length) continue;
        if (qq === q || qq.endsWith('\n\n---\n\n' + q)) { idx = i; break; }
      } else if (qq === q || qq.endsWith(q) || q.endsWith(qq)) { idx = i; break; }
    }
    if (idx < 0 && session.runtime !== 'claude-code' && !rulesHash) idx = qa.length - 1;
    if (idx < 0) return why('no turn in file yet');
    const turn = qa[idx];
    const source = turn.data.source ?? { question: turn.data.question, response: turn.data.response };
    const toolAtts = turn.data.attachments ?? [];
    // what the file system saw change, beyond what the tools declared:
    // a shell redirect, a script's output — one footprint attachment
    const fsAtt = fsFootprint(session, toolAtts);
    const agentAtts = fsAtt ? [...toolAtts, fsAtt] : toolAtts;
    const store = projectId && getCanvasStore(projectId);
    if (!isCurrent() || !store) return false;
    store.setState((st) => ({
      nodes: st.nodes.map((n) => n.id === nodeId
        ? { ...n, data: {
            ...n.data,
            attachments: [...(n.data.attachments ?? []).filter((a) => !a.op), ...agentAtts],
            // footprints are pointers, not contents: an agent turn's tool
            // outputs stay out of downstream context unless brought back by hand
            excludedAttachmentIds: [...new Set([...(n.data.excludedAttachmentIds ?? []), ...(session.runtime === 'codex' && session.nativeHistory?.capture === 'complete' ? [] : agentAtts.map((a) => a.id))])],
            // During a re-answer the selected index still belongs to the old version.
            ...(turn.data.reasoningTokens?.[0] ? { reasoningTokens: Object.assign([...(n.data.reasoningTokens ?? [])], {
              [n.data.isLoading ? n.data.responses.length : n.data.responseIndex]: turn.data.reasoningTokens[0],
            }) } : {}),
            importSource: turn.data.importSource,
            // A matched transport prompt includes canvas rules that are not
            // part of the question shown or restored by the editor.
            source: rulesHash ? { ...source, question } : source,
            agentTrace: undefined,
          } }
        : n),
    }));
    return true;
  } catch (e) {
    return why('threw: ' + (e instanceof Error ? e.message : String(e)));
  }
}

/** Only Pi reads live location approvals from the shared working directory. */
async function writePiGuard(cwd: string, project?: ProjectMeta): Promise<void> {
  const mode = agentPermission(project, 'pi');
  if (mode === 'native') return;
  const ok = await window.desktopAgents?.guardWrite(cwd, { mode, allow: project?.agentGuard?.allow ?? [] });
  if (!ok) throw new Error('The working directory permissions could not be saved.');
}

/** A runtime override applies on the next turn, independently of the other runtimes. */
export async function setGuardMode(mode: AgentPermissionMode, runtime: AgentRuntime = 'codex', canvasId?: string): Promise<void> {
  const { editProjectAgentSettings } = await import('../../store/projects');
  const { activeId, switching } = useProjects.getState();
  if (!activeId || switching || (canvasId && canvasId !== activeId) || (runtime === 'pi' && mode === 'auto')) return;
  await editProjectAgentSettings(activeId, project => agentPermission(project, runtime) === mode ? {} : ({
    agentPermissionModes: { ...project.agentPermissionModes, [runtime]: mode },
    agentWorkspaceRevisions: { ...project.agentWorkspaceRevisions, [runtime]: crypto.randomUUID() },
  }));
}

/** Let a directory through from now on for the requesting canvas (and the
 *  run in progress); `remove` takes it back. */
export async function allowLocation(dir: string, remove = false, projectId = useProjects.getState().activeId): Promise<void> {
  const { editProjectAgentSettings } = await import('../../store/projects');
  if (!projectId || !getCanvasStore(projectId)) return;
  await editProjectAgentSettings(projectId, ({ agentGuard }) => {
    const paths = agentGuard?.allow ?? [];
    const allow = remove ? paths.filter(a => !sameHostPath(a, dir)) : [...new Set([...paths, dir])];
    return { agentGuard: { mode: agentGuard?.mode ?? 'native', allow } };
  });
  const project = useProjects.getState().projects.find(p => p.id === projectId);
  const dirs = new Set([...nodeRuns.values()].filter(run => run.runtime === 'pi' && run.canvasId === projectId).map(run => run.cwd));
  await Promise.all([...dirs].map(dir => writePiGuard(dir, project)));
}

/** One attachment naming the files the file system saw change during the
 *  turn that the tools did not already declare — absolute paths, op
 *  "write", the why layer's join key like any footprint. */
function fsFootprint(
  session: { cwd: string; changes?: { changed: string[]; added: string[]; removed: string[]; truncated?: boolean } },
  toolAtts: import('../../types').Attachment[],
): import('../../types').Attachment | null {
  const ch = session.changes;
  if (!ch) return null;
  const declared = new Set<string>();
  for (const a of toolAtts) for (const p of a.paths ?? []) declared.add(p.startsWith('/') ? p : `${session.cwd.replace(/\/$/, '')}/${p}`);
  const changed = [...ch.changed, ...ch.added].filter((p) => !declared.has(p));
  const removed = ch.removed.filter((p) => !declared.has(p));
  if (changed.length === 0 && removed.length === 0 && !ch.truncated) return null;
  const rel = (p: string) => (p.startsWith(session.cwd) ? p.slice(session.cwd.length).replace(/^\//, '') : p);
  const lines: string[] = [];
  if (changed.length) lines.push('Changed on disk during this turn (seen by the file system, not declared by a tool):', ...changed.map((p) => '- ' + rel(p)));
  if (removed.length) lines.push('Removed:', ...removed.map((p) => '- ' + rel(p)));
  if (ch.truncated) lines.push('(the directory was too large to scan completely)');
  return {
    id: `fs-${Date.now().toString(36)}`, name: 'tool: fs-changes', type: 'text/plain', size: 0,
    content: lines.join('\n'), op: 'write', paths: [...changed, ...removed],
  } as import('../../types').Attachment;
}
