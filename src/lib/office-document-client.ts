import { API_BASE } from './constants';

export interface OfficeHealth {
  configured: boolean;
  available: boolean;
  reason?: string;
}

export interface OfficeScope {
  projectId: string;
  nodeId: string;
  attachmentId: string;
  namespace?: string;
  fileId?: string;
}

export interface OfficeEditorConfig {
  document: { key: string; title: string; fileType: string; url: string; permissions?: Record<string, boolean> };
  documentType: string;
  editorConfig: { mode: 'edit' | 'view'; lang?: string; [key: string]: unknown };
  token: string;
  [key: string]: unknown;
}

export interface OfficeSessionAccess {
  id: string;
  clientToken: string;
  embeddedOrigin?: string;
  native?: boolean;
}

export interface OfficeRecoverySession extends OfficeSessionAccess {
  baseRevision: string;
  draftRevision: string;
}

export interface OfficeRemoteSession extends OfficeRecoverySession {
  apiUrl: string;
  config: OfficeEditorConfig;
  baseRevision: string;
  draftRevision: string;
  recoveredDraft: boolean;
}

export interface OfficeDocumentSnapshot {
  baseRevision: string;
  draftRevision: string;
  content: string;
}

export interface OfficeSessionStatus {
  baseRevision: string;
  draftRevision: string;
  recoveredDraft: boolean;
  hasDraft: boolean;
  lastSavedAt?: number | null;
  error?: string;
  explicitSaveRevision?: string;
}

export class OfficeDocumentError extends Error {
  readonly status: number;
  readonly code: string;
  readonly recovery?: OfficeRecoverySession;
  constructor(status: number, code: string, recovery?: OfficeRecoverySession) {
    super(`Document service request failed (${status}, ${code})`);
    this.name = 'OfficeDocumentError';
    this.status = status;
    this.code = code;
    this.recovery = recovery;
  }
}

// Desktop sessions (including discovery and recovery) belong to the host
// that opened this window, independent of the model endpoint at build time.
export const officeApiBase = `${typeof window !== 'undefined' && window.desktop && window.location ? '' : API_BASE}/api/office`;
const revision = /^[a-f\d]{64}$/;
function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function request(path: string, options: { body?: unknown; session?: OfficeSessionAccess; signal?: AbortSignal } = {}): Promise<unknown> {
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(45_000)])
    : AbortSignal.timeout(45_000);
  const response = await fetch(`${officeApiBase}${path}`, {
    method: options.body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin', cache: 'no-store', signal,
    headers: {
      'x-thoughtdag-office': '1',
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(options.session ? { authorization: `Bearer ${options.session.clientToken}` } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const recovery = isObject(result) && isObject(result.recovery) ? result.recovery : undefined;
    const validRecovery = recovery && typeof recovery.id === 'string' && /^[a-f\d]{32}$/.test(recovery.id)
      && typeof recovery.clientToken === 'string' && /^[a-f\d]{64}$/.test(recovery.clientToken)
      && typeof recovery.baseRevision === 'string' && revision.test(recovery.baseRevision)
      && typeof recovery.draftRevision === 'string' && revision.test(recovery.draftRevision);
    throw new OfficeDocumentError(response.status, isObject(result) && typeof result.error === 'string' ? result.error : 'unavailable',
      validRecovery ? recovery as unknown as OfficeRecoverySession : undefined);
  }
  return result;
}

export type OfficeMode = 'local' | 'server';

export async function topicEngineOrigin() {
  const result = await request('/topic-engine');
  return isObject(result) && typeof result.origin === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(result.origin)
    && result.origin !== location.origin ? result.origin : undefined;
}
export type DeploymentAction = 'install' | 'offline' | 'start' | 'stop' | 'restart' | 'remove' | 'upgrade';
export interface OfficeDeployment {
  engine: 'ready' | 'missing' | 'unavailable' | 'unsupported';
  state: 'absent' | 'running' | 'stopped' | 'conflict';
  healthy: boolean;
  offline: boolean;
  external: boolean;
  action?: DeploymentAction;
  error?: string;
  version: string;
  updateAvailable?: boolean;
}

export async function officeDeployment(signal?: AbortSignal) {
  const result = await request('/deployment', { signal });
  if (!isObject(result) || typeof result.external !== 'boolean' || typeof result.version !== 'string'
    || typeof result.offline !== 'boolean' || typeof result.healthy !== 'boolean'
    || !['ready', 'missing', 'unavailable', 'unsupported'].includes(String(result.engine))
    || !['absent', 'running', 'stopped', 'conflict'].includes(String(result.state))) {
    throw new OfficeDocumentError(502, 'invalid-response');
  }
  return result as unknown as OfficeDeployment;
}

export async function manageOfficeDeployment(action: DeploymentAction) {
  const result = await request('/deployment', { body: { action, confirm: true } });
  if (!isObject(result) || result.action !== action) throw new OfficeDocumentError(502, 'invalid-response');
}

export interface OfficeRuntime {
  mode: OfficeMode;
  local: OfficeHealth;
  server: OfficeHealth;
  editors: { id: string; name: string; hasDraft: boolean }[];
}

export async function officeRuntime(mode?: OfficeMode, signal?: AbortSignal): Promise<OfficeRuntime> {
  const result = await request('/runtime', { signal, body: mode ? { mode } : undefined });
  if (!isObject(result) || (result.mode !== 'local' && result.mode !== 'server') || (mode && result.mode !== mode)
    || ![result.local, result.server].every(item => isObject(item)
      && typeof item.available === 'boolean' && typeof item.configured === 'boolean')
    || !Array.isArray(result.editors) || result.editors.some(item => !isObject(item)
      || typeof item.name !== 'string' || typeof item.id !== 'string' || typeof item.hasDraft !== 'boolean')) {
    throw new OfficeDocumentError(502, 'invalid-response');
  }
  return result as unknown as OfficeRuntime;
}

function remoteSession(result: unknown, mode: 'edit' | 'view', name: string): OfficeRemoteSession {
  const format = name.split('.').pop()?.toLowerCase();
  const type = format === 'docx' ? 'word' : format === 'xlsx' ? 'cell' : format === 'pptx' ? 'slide' : undefined;
  if (!isObject(result) || typeof result.id !== 'string' || !result.id
    || typeof result.clientToken !== 'string' || !result.clientToken
    || typeof result.apiUrl !== 'string' || !isObject(result.config)
    || (result.embeddedOrigin !== undefined && (typeof result.embeddedOrigin !== 'string'
      || !/^http:\/\/127\.0\.0\.1:\d+$/.test(result.embeddedOrigin) || result.apiUrl !== ''))
    || !isObject(result.config.document) || typeof result.config.document.key !== 'string'
    || typeof result.config.document.title !== 'string' || typeof result.config.document.url !== 'string'
    || !type || result.config.document.fileType !== format || result.config.documentType !== type
    || (result.embeddedOrigin ? result.native !== true : result.native !== undefined)
    || !isObject(result.config.editorConfig) || result.config.editorConfig.mode !== mode
    || typeof result.config.token !== 'string'
    || typeof result.baseRevision !== 'string' || !revision.test(result.baseRevision)
    || typeof result.draftRevision !== 'string' || !revision.test(result.draftRevision)
    || typeof result.recoveredDraft !== 'boolean') {
    throw new OfficeDocumentError(502, 'invalid-response');
  }
  return result as unknown as OfficeRemoteSession;
}

export async function openOfficeDocument(input: {
  scope: OfficeScope;
  name: string;
  content: string;
  mode: 'edit' | 'view';
  previewOnly?: boolean;
  topicBody?: true;
  lang: 'zh-CN' | 'en';
  baseRevision?: string;
}, signal?: AbortSignal): Promise<OfficeRemoteSession> {
  const result = await request('/sessions', { body: input, signal });
  return remoteSession(result, input.mode, input.name);
}

const sessionPath = (session: OfficeSessionAccess, suffix: string) => `/sessions/${encodeURIComponent(session.id)}/${suffix}`;

export async function reopenOfficeDocument(session: OfficeSessionAccess, input: {
  name: string; content: string; lang: 'zh-CN' | 'en'; expectedBaseRevision?: string;
  expectedDraftRevision?: string; asDraft?: true;
}): Promise<OfficeRemoteSession> {
  return remoteSession(await request(sessionPath(session, 'reopen'), { session, body: input }), 'edit', input.name);
}

export async function storeOfficeDraft(session: OfficeSessionAccess, content: string, expectedDraftRevision: string) {
  const result = await request(sessionPath(session, 'draft'), { session, body: { content, expectedDraftRevision } });
  if (!isObject(result) || typeof result.draftRevision !== 'string' || !revision.test(result.draftRevision)) {
    throw new OfficeDocumentError(502, 'invalid-response');
  }
  return result.draftRevision;
}

export async function closeOfficeDocument(session: OfficeSessionAccess, status: OfficeSessionStatus, discard: boolean) {
  const result = await request(sessionPath(session, 'close'), { session, body: {
    discard, expectedBaseRevision: status.baseRevision, expectedDraftRevision: status.draftRevision,
  } });
  if (!isObject(result) || result.closed !== true) throw new OfficeDocumentError(502, 'invalid-response');
}

export async function officeSessionStatus(session: OfficeSessionAccess): Promise<OfficeSessionStatus> {
  const result = await request(sessionPath(session, 'status'), { session });
  if (!isObject(result) || typeof result.baseRevision !== 'string' || !revision.test(result.baseRevision)
    || typeof result.draftRevision !== 'string' || !revision.test(result.draftRevision)
    || typeof result.hasDraft !== 'boolean' || typeof result.recoveredDraft !== 'boolean') {
    throw new OfficeDocumentError(502, 'invalid-response');
  }
  return result as unknown as OfficeSessionStatus;
}

export async function officeDocumentSnapshot(session: OfficeSessionAccess, save: boolean, savedRevision?: string,
  purpose: 'commit' | 'reading' = 'commit', signal?: AbortSignal): Promise<OfficeDocumentSnapshot> {
  if (savedRevision && !revision.test(savedRevision)) throw new OfficeDocumentError(400, 'invalid-revision');
  const query = new URLSearchParams();
  if (savedRevision) query.set('revision', savedRevision);
  if (purpose === 'reading') query.set('purpose', 'reading');
  const suffix = save ? 'save' : `document${query.size ? `?${query}` : ''}`;
  const result = await request(sessionPath(session, suffix), {
    session, signal, ...(save ? { body: purpose === 'reading' ? { purpose } : {} } : {}),
  });
  if (!isObject(result) || typeof result.baseRevision !== 'string' || !revision.test(result.baseRevision)
    || typeof result.draftRevision !== 'string' || !revision.test(result.draftRevision)
    || typeof result.content !== 'string' || !result.content) {
    throw new OfficeDocumentError(502, 'invalid-response');
  }
  return result as unknown as OfficeDocumentSnapshot;
}

export async function acknowledgeOfficeDocument(session: OfficeSessionAccess, savedRevision: string, baseRevision: string): Promise<void> {
  if (!revision.test(savedRevision)) throw new OfficeDocumentError(400, 'invalid-revision');
  await request(sessionPath(session, 'ack'), { session, body: { revision: savedRevision, baseRevision } });
}

export interface OfficeEditorSelection {
  text: string;
  anchor?: string;
  page?: number;
  sheet?: string;
  range?: string;
  formula?: string;
}

export interface NativeOfficeEditor {
  prepareTopicSave?(): Promise<{ docx: string; pdf: Uint8Array<ArrayBuffer> } | undefined>;
  topicAction?(action: 'formula' | 'image' | 'table', image?: string): void;
  navigate?(target: { page?: number; sheet?: string; range?: string }): Promise<void>;
  getSelection?(): Promise<OfficeEditorSelection>;
  replaceSelection?(before: OfficeEditorSelection, text: string): Promise<void>;
  replaceParagraph?(paragraph: number, before: string, after: string): Promise<void>;
  flushDraft?(purpose?: 'reading' | 'commit'): Promise<string>;
  exportLocalCopy?(): Promise<string>;
  destroyEditor(): void;
  requestClose(): void;
  denyEditingRights(message?: string): void;
  showMessage?(message: string): void;
}

export interface OfficeEvent { data?: unknown }
export interface NativeOfficeApi {
  DocEditor: new (id: string, config: OfficeEditorConfig & { events: Record<string, (event: OfficeEvent) => void> }) => NativeOfficeEditor;
}

const loaded = new Map<string, Promise<NativeOfficeApi>>();
let activeApiUrl: string | undefined;

/** Load the API only from the administrator-configured service returned by the server. */
export function loadOfficeApi(apiUrl: string): Promise<NativeOfficeApi> {
  let url: URL;
  try { url = new URL(apiUrl); } catch { return Promise.reject(new OfficeDocumentError(502, 'invalid-api-url')); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash
    || !url.pathname.endsWith('/web-apps/apps/api/documents/api.js')) {
    return Promise.reject(new OfficeDocumentError(502, 'invalid-api-url'));
  }
  if (activeApiUrl && activeApiUrl !== url.href) return Promise.reject(new OfficeDocumentError(409, 'service-changed'));
  const existing = loaded.get(url.href);
  if (existing) return existing;
  activeApiUrl = url.href;
  const pending = new Promise<NativeOfficeApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url.href;
    script.async = true;
    script.dataset.officeApi = '';
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(new OfficeDocumentError(503, 'script-unavailable'));
    };
    const timer = setTimeout(fail, 30_000);
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timer);
      const apiObject = (window as unknown as { DocsAPI?: NativeOfficeApi }).DocsAPI;
      if (typeof apiObject?.DocEditor !== 'function') { fail(); return; }
      resolve(apiObject);
    };
    document.head.append(script);
  });
  loaded.set(url.href, pending);
  void pending.catch(() => { loaded.delete(url.href); if (!loaded.size) activeApiUrl = undefined; });
  return pending;
}

export async function nativeOfficeConversion(session: OfficeSessionAccess, input: {
  action: 'open' | 'pdf' | 'export';
  revision: string;
  binary?: string;
  topicPreview?: true;
  media?: Record<string, string>;
}, signal?: AbortSignal) {
  if (!session.native || !revision.test(input.revision)) throw new OfficeDocumentError(400, 'invalid-native-revision');
  const result = await request(sessionPath(session, 'native'), { session, body: input, signal });
  if (!isObject(result) || typeof result.content !== 'string' || !result.content
    || (input.action === 'open' && (!isObject(result.media) || !Object.values(result.media).every(value => typeof value === 'string')))) {
    throw new OfficeDocumentError(502, 'invalid-native-conversion');
  }
  return { content: result.content, media: result.media as Record<string, string> | undefined,
    preview: typeof result.preview === 'string' ? result.preview : undefined };
}
