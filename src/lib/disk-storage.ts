import { get as browserGet, set as browserSet, del as browserDel, keys as browserKeys, update as browserUpdate } from 'idb-keyval';

// Only this locator and browser-granted filesystem permissions remain in the
// browser. The canvas, attachments and settings are kept by the local host.
const LOCATOR_KEY = 'thoughtdag:disk-storage:locator:v1';
const IMPORT_KEY = 'thoughtdag:disk-storage:import-id';
const PRIVATE_KEYS = new Set([LOCATOR_KEY, IMPORT_KEY]);
const BROWSER_ONLY_KEYS = new Set(['thoughtdag.backupDirHandle', ...PRIVATE_KEYS]);
const ENDPOINT = '/__thoughtdag_storage';
const ERROR_EVENT = 'thoughtdag:storage-error';
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
type Locator = { version: 1; namespace: string; origin: string };
type PathPart = string | number;
type Special = { path: PathPart[]; kind: string; value?: string; target?: PathPart[] };
type Encoded = { format: 1; value: unknown; special: Special[] };
type Space = 'kv' | 'settings';
declare const __THOUGHTDAG_DISK_STORAGE_REQUIRED__: boolean | undefined;

export class StorageHostUpdateRequired extends Error {}
export class BrowserImportChoiceRequired extends Error {}
class CanvasWriteConflict extends Error {}

let locator: Locator | null = null;
// The preview runs in a separate window realm. It must never initialize a
// disk locator or fall through to the origin's IndexedDB.
let previewRecords: Map<IDBValidKey, unknown> | undefined;
export function initializePreviewStorage() {
  if (locator || !window.frameElement?.hasAttribute('data-visual-frame')) throw new Error('Expected an isolated preview frame');
  previewRecords = new Map();
}
let vaultFileEnsureSupported = false;
let vaultBinaryIoSupported = false;
export function diskStorageNamespace(): string {
  return locator?.namespace ?? 'browser';
}
export function supportsVaultFileEnsure(): boolean {
  return locator !== null && vaultFileEnsureSupported;
}
export function supportsVaultBinaryIO(): boolean {
  return locator !== null && vaultBinaryIoSupported;
}

/** Capture only the address needed by a PDF worker; attachment bytes stay out
 * of the canvas state and are sent as a binary response. */
export function vaultBinaryAddress(key: string): { namespace: string; key: string } | null {
  return locator && vaultBinaryIoSupported ? { namespace: locator.namespace, key } : null;
}

export function storeVaultFile(key: string, file: File, progress?: (done: number, total: number) => void,
  onTransferred?: () => void, signal?: AbortSignal): Promise<void> {
  if (!locator || !vaultBinaryIoSupported) return Promise.reject(new Error('Binary vault storage is unavailable'));
  if (signal?.aborted) return Promise.reject(new DOMException('Attachment upload was interrupted', 'AbortError'));
  const namespace = locator.namespace;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', ENDPOINT);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.setRequestHeader('x-thoughtdag-storage', '1');
    xhr.setRequestHeader('x-thoughtdag-vault-put', '1');
    xhr.setRequestHeader('x-thoughtdag-namespace', namespace);
    xhr.setRequestHeader('x-thoughtdag-vault-key', key);
    const abort = () => xhr.abort();
    signal?.addEventListener('abort', abort, { once: true });
    xhr.upload.onprogress = event => { if (event.lengthComputable) progress?.(event.loaded, event.total); };
    xhr.upload.onload = () => onTransferred?.();
    xhr.onerror = () => reject(new Error('Local storage is unavailable'));
    xhr.onabort = () => reject(new DOMException('Attachment upload was interrupted', 'AbortError'));
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300
      ? resolve() : reject(new Error(`Local storage is unavailable (${xhr.status})`));
    xhr.onloadend = () => signal?.removeEventListener('abort', abort);
    xhr.send(file);
  });
}
let storedSettings: Map<string, string> | null = null;
const pending = new Map<string, Promise<unknown>>();
export type DiskWriteIssue = 'conflict' | 'offline' | 'busy' | 'access' | 'full' | 'unknown';
class StorageUnavailable extends Error {
  readonly issue: DiskWriteIssue;
  constructor(issue: DiskWriteIssue, status?: number) {
    super('Local storage is unavailable' + (status ? ' (' + status + ')' : ''));
    this.issue = issue;
  }
}
const failed = new Map<string, DiskWriteIssue>();
export function diskWriteIssue(): DiskWriteIssue | undefined {
  if (!failed.size) return;
  const issues = [...failed.values()];
  return issues.includes('conflict') ? 'conflict' : issues.at(-1);
}
const writeListeners = new Set<() => void>();
let diskWriteVersion = 0;
const editRevisions = new Map<string, string | null>();

export type LocalSaveStatus = 'saved' | 'saving' | 'failed' | 'conflict';

export function getDiskWriteStatus(): LocalSaveStatus {
  if (pending.size) return 'saving';
  if (failed.size) return diskWriteIssue() === 'conflict' ? 'conflict' : 'failed';
  return 'saved';
}

export const getDiskWriteVersion = () => diskWriteVersion;

export function subscribeDiskWrites(listener: () => void): () => void {
  writeListeners.add(listener);
  return () => { writeListeners.delete(listener); };
}

function notifyDiskWrites() {
  diskWriteVersion++;
  writeListeners.forEach(listener => listener());
}

/** Preserve structured-clone values used by the canvas, including empty and
 * undefined fields and repeated references. Unsupported types fail closed. */
export function encodeStoredValue(input: unknown): string {
  const special: Special[] = [];
  const seen = new Map<object, PathPart[]>();
  const visit = (value: unknown, at: PathPart[]): unknown => {
    if (value === undefined) { special.push({ path: at, kind: 'undefined' }); return null; }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      special.push({ path: at, kind: Number.isNaN(value) ? 'nan' : value > 0 ? 'infinity' : 'negative-infinity' });
      return null;
    }
    if (typeof value === 'number' && Object.is(value, -0)) { special.push({ path: at, kind: 'negative-zero' }); return 0; }
    if (typeof value === 'bigint') { special.push({ path: at, kind: 'bigint', value: String(value) }); return null; }
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value !== 'object') throw new Error('Unsupported storage value');
    const prior = seen.get(value);
    if (prior) { special.push({ path: at, kind: 'reference', target: prior }); return null; }
    seen.set(value, at);
    if (value instanceof Date) { special.push({ path: at, kind: 'date', value: value.toISOString() }); return null; }
    if (Array.isArray(value)) {
      return Array.from({ length: value.length }, (_, index) => {
        if (!(index in value)) { special.push({ path: [...at, index], kind: 'hole' }); return null; }
        return visit(value[index], [...at, index]);
      });
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new Error('Unsupported storage value');
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, child] of Object.entries(value)) out[key] = visit(child, [...at, key]);
    return out;
  };
  return JSON.stringify({ format: 1, value: visit(input, []), special } satisfies Encoded);
}

export function decodeStoredValue(text: string): unknown {
  const parsed = JSON.parse(text) as Encoded;
  if (parsed.format !== 1 || !Array.isArray(parsed.special)) throw new Error('Invalid storage record');
  const holder: { value: unknown } = { value: parsed.value };
  const parentAt = (at: PathPart[]) => {
    let parent: unknown = holder;
    for (const part of ['value', ...at.slice(0, -1)]) {
      if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, part)) throw new Error('Invalid storage record path');
      parent = (parent as Record<string | number, unknown>)[part];
    }
    return parent as Record<string | number, unknown>;
  };
  const readAt = (at: PathPart[]): unknown => {
    let value: unknown = holder.value;
    for (const part of at) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) throw new Error('Invalid storage reference');
      value = (value as Record<string | number, unknown>)[part];
    }
    return value;
  };
  const setAt = (at: PathPart[], value: unknown, remove = false) => {
    if (at.length === 0) { holder.value = value; return; }
    const parent = parentAt(at);
    const key = at[at.length - 1];
    if (remove) delete parent[key];
    else Object.defineProperty(parent, key, { value, enumerable: true, writable: true, configurable: true });
  };
  for (const item of parsed.special.filter((x) => x.kind !== 'reference')) {
    switch (item.kind) {
      case 'undefined': setAt(item.path, undefined); break;
      case 'hole': setAt(item.path, undefined, true); break;
      case 'nan': setAt(item.path, NaN); break;
      case 'infinity': setAt(item.path, Infinity); break;
      case 'negative-infinity': setAt(item.path, -Infinity); break;
      case 'negative-zero': setAt(item.path, -0); break;
      case 'bigint': setAt(item.path, BigInt(item.value ?? '')); break;
      case 'date': setAt(item.path, new Date(item.value ?? '')); break;
      default: throw new Error('Unsupported storage record');
    }
  }
  for (const item of parsed.special.filter((x) => x.kind === 'reference')) {
    if (!item.target) throw new Error('Invalid storage reference');
    setAt(item.path, readAt(item.target));
  }
  return holder.value;
}

async function request(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(ENDPOINT, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-thoughtdag-storage': '1' },
    body: JSON.stringify({ ...payload, protocol: 3 }),
  }).catch(() => { throw new StorageUnavailable('offline'); });
  if (!response.ok) {
    const issue = (await response.json().catch(() => null))?.issue;
    throw new StorageUnavailable(issue === 'busy' || issue === 'full' || issue === 'access' ? issue : 'unknown', response.status);
  }
  return await response.json().catch(error => {
    // fetch resolves at the headers. A dropped socket can also interrupt
    // the response body after a successful commit.
    if (error instanceof TypeError) throw new StorageUnavailable('offline');
    throw error;
  }) as Record<string, unknown>;
}

export async function diskCanvasWorkspace(canvasId: string, purpose?: 'agent' | 'rename', canvasName?: string): Promise<string | null> {
  if (!locator) return null;
  const { dir } = await request({ op: 'canvasWorkspace', namespace: locator.namespace, origin: locator.origin, canvasId, canvasName, purpose });
  if (typeof dir !== 'string' || !dir) throw new Error('Missing canvas workspace path');
  return dir;
}

async function hostVersion(): Promise<number | null> {
  vaultFileEnsureSupported = false;
  vaultBinaryIoSupported = false;
  try {
    const response = await fetch(ENDPOINT, { headers: { 'x-thoughtdag-storage': '1' }, cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
    const value = await response.json() as { service?: string; version?: number; capabilities?: { vaultFileEnsure?: boolean; vaultBinaryIO?: boolean } };
    vaultFileEnsureSupported = value.service === 'thoughtdag-local-storage' && value.capabilities?.vaultFileEnsure === true;
    vaultBinaryIoSupported = value.service === 'thoughtdag-local-storage' && value.capabilities?.vaultBinaryIO === true;
    return value.service === 'thoughtdag-local-storage' && typeof value.version === 'number' ? value.version : null;
  } catch { return null; }
}

function reportFailure(key?: string, error?: unknown): void {
  const issue = error instanceof CanvasWriteConflict ? 'conflict' : error instanceof StorageUnavailable ? error.issue : 'unknown';
  if (key) {
    if (failed.get(key) === issue) return;
    failed.set(key, issue);
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(ERROR_EVENT, { detail: { conflict: issue === 'conflict', retained: !!key } }));
}

function queueOperation<T>(space: Space, key: string, operation: () => Promise<T>, retainFailure = false): Promise<T> {
  const id = `${space}:${key}`;
  const previous = pending.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  pending.set(id, next);
  notifyDiskWrites();
  void next.then(() => {
    failed.delete(id);
    if (pending.get(id) === next) pending.delete(id);
    notifyDiskWrites();
  }, (error: unknown) => {
    // Canvas edits and optimistic settings remain unsaved in memory. A
    // rejected transaction (e.g. writing a new attachment revision) never
    // committed its change; retaining its unique key would block exit forever.
    reportFailure(retainFailure ? id : undefined, error);
    if (pending.get(id) === next) pending.delete(id);
    notifyDiskWrites();
  });
  return next;
}

function queueWrite(space: Space, key: string, op: 'set' | 'delete', value?: string): Promise<void> {
  if (!locator) return Promise.reject(new Error('Local storage is not initialized'));
  const namespace = locator.namespace;
  return queueOperation(space, key, async () => {
    await request({ op, namespace, space, key, ...(op === 'set' ? { value } : {}) });
  }, space === 'settings');
}

async function diskRead(space: Space, key: string, forEditing = false): Promise<unknown> {
  if (!locator) throw new Error('Local storage is not initialized');
  await pending.get(`${space}:${key}`);
  const response = await request({ op: 'get', namespace: locator.namespace, space, key });
  if (forEditing) {
    if (response.found === true && typeof response.revision !== 'string') throw new Error('Missing canvas revision');
    editRevisions.set(key, response.found === true ? response.revision as string : null);
  }
  if (response.found === false) return undefined;
  if (response.found !== true || typeof response.value !== 'string') throw new Error('Invalid storage response');
  return decodeStoredValue(response.value);
}

// Only hydration may advance the editor's base revision. Background reads
// of the same graph must never grant permission to overwrite newer edits.
export async function getCanvasForEditing(key: string): Promise<unknown> {
  if (!locator || !key.startsWith('thoughtdag:project:')) return get(key);
  return diskRead('kv', key, true);
}

export async function saveEditedCanvas(key: string, value: unknown): Promise<void> {
  if (!locator || !key.startsWith('thoughtdag:project:')) return set(key, value);
  const namespace = locator.namespace;
  return queueOperation('kv', key, async () => {
    if (!editRevisions.has(key)) throw new Error('Canvas must be opened before saving');
    const payload = { op: 'compareSet', namespace, space: 'kv', key,
      expectedRevision: editRevisions.get(key), value: encodeStoredValue(value) };
    // Only the exact same revision-checked snapshot may be replayed after
    // network loss. The host acknowledges an already committed identical value.
    const result = await request(payload).catch(async error => {
      if (!(error instanceof StorageUnavailable) || error.issue !== 'offline') throw error;
      await new Promise(resolve => setTimeout(resolve, 220));
      return request(payload);
    });
    if (result.applied === false) throw new CanvasWriteConflict('Canvas was saved in another window');
    if (result.applied !== true || typeof result.revision !== 'string') throw new Error('Invalid canvas save response');
    editRevisions.set(key, result.revision);
  }, true);
}

/** Apply a change to the latest index even when another entrance to this
 * data root has a write in flight. The updater must be safe to retry. */
export async function updateStoredValue<T>(key: string, apply: (current: T | undefined) => T): Promise<T> {
  if (previewRecords) {
    const updated = apply(structuredClone(previewRecords.get(key)) as T | undefined);
    previewRecords.set(key, structuredClone(updated));
    return updated;
  }
  if (!locator) {
    let updated!: T;
    await browserUpdate<T>(key, current => (updated = apply(current)));
    return updated;
  }
  const address = { namespace: locator.namespace, space: 'kv', key };
  return queueOperation('kv', key, async () => {
    const read = await request({ op: 'get', ...address });
    if (read.found !== false && !(read.found === true && typeof read.value === 'string')) throw new Error('Invalid storage response');
    let expected = read.found === false ? null : read.value as string;
    for (;;) {
      const updated = apply(expected === null ? undefined : decodeStoredValue(expected) as T);
      const result = await request({ op: 'compareSet', ...address, expected, value: encodeStoredValue(updated) });
      if (result.applied === true) return updated;
      if (result.applied !== false || !(result.value === null || typeof result.value === 'string')) throw new Error('Invalid storage update');
      expected = result.value;
    }
  });
}

export async function get<T = unknown>(key: IDBValidKey): Promise<T | undefined> {
  if (previewRecords) return structuredClone(previewRecords.get(key)) as T | undefined;
  if (!locator || (typeof key === 'string' && BROWSER_ONLY_KEYS.has(key))) return browserGet<T>(key);
  if (typeof key !== 'string') throw new Error('Unsupported storage key');
  // Attachment readers handle read errors locally. Only write failures can leave edits unsaved.
  return diskRead('kv', key) as Promise<T | undefined>;
}

export async function set(key: IDBValidKey, value: unknown): Promise<void> {
  if (previewRecords) { previewRecords.set(key, structuredClone(value)); return; }
  if (!locator || (typeof key === 'string' && BROWSER_ONLY_KEYS.has(key))) return browserSet(key, value);
  if (typeof key !== 'string') throw new Error('Unsupported storage key');
  let encoded: string;
  try { encoded = encodeStoredValue(value); }
  catch (error) { reportFailure(); throw error; }
  return queueWrite('kv', key, 'set', encoded);
}

export async function del(key: IDBValidKey): Promise<void> {
  if (previewRecords) { previewRecords.delete(key); return; }
  if (!locator || (typeof key === 'string' && BROWSER_ONLY_KEYS.has(key))) return browserDel(key);
  if (typeof key !== 'string') throw new Error('Unsupported storage key');
  return queueWrite('kv', key, 'delete');
}

export async function keys(): Promise<IDBValidKey[]> {
  if (previewRecords) return [...previewRecords.keys()];
  if (!locator) return (await browserKeys()).filter((key) => !PRIVATE_KEYS.has(String(key)));
  const result = await request({ op: 'keys', namespace: locator.namespace, space: 'kv' });
  if (!Array.isArray(result.keys) || !result.keys.every((key) => typeof key === 'string')) throw new Error('Invalid storage response');
  const native = (await browserKeys()).filter((key) => typeof key === 'string' && BROWSER_ONLY_KEYS.has(key) && !PRIVATE_KEYS.has(key));
  return [...result.keys, ...native];
}

/** Synchronous reads preserve the existing settings API; writes are queued. */
export const appSettings = {
  getItem(key: string): string | null {
    return storedSettings ? storedSettings.get(key) ?? null : localStorage.getItem(key);
  },
  setItem(key: string, value: string): void {
    if (!storedSettings) { localStorage.setItem(key, value); return; }
    const text = String(value);
    storedSettings.set(key, text);
    void queueWrite('settings', key, 'set', encodeStoredValue(text)).catch(() => undefined);
  },
  removeItem(key: string): void {
    if (!storedSettings) { localStorage.removeItem(key); return; }
    storedSettings.delete(key);
    void queueWrite('settings', key, 'delete').catch(() => undefined);
  },
};

function browserSettings(): Map<string, string> {
  const result = new Map<string, string>();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !(key === 'thoughtdag' || key.startsWith('thoughtdag.') || key.startsWith('thoughtdag:'))) continue;
    const value = localStorage.getItem(key);
    if (value !== null) result.set(key, value);
  }
  return result;
}

async function sourceKeys(): Promise<string[]> {
  const list = (await browserKeys()).filter((key) => !(typeof key === 'string' && BROWSER_ONLY_KEYS.has(key)));
  if (!list.every((key): key is string => typeof key === 'string')) throw new Error('Unsupported browser storage key');
  return list.sort();
}

function auditAttachments(values: Map<string, unknown>): void {
  for (const [key, original] of values) {
    if (key !== 'thoughtdag' && !key.startsWith('thoughtdag:project:')) continue;
    const envelope = (typeof original === 'string' ? JSON.parse(original) : original) as { state?: { nodes?: unknown[] } } | null;
    const nodes = Array.isArray(envelope?.state?.nodes) ? envelope.state.nodes : [];
    for (const node of nodes) {
      const data = (node as { data?: { attachments?: unknown[]; sideCards?: unknown[] } })?.data;
      for (const item of [...(data?.attachments ?? []), ...(data?.sideCards ?? [])]) {
        const att = item as { id?: string; contentVaultId?: string; videoChunks?: string[]; contentInVault?: boolean; editedDocxRevision?: string; pdfFileRevision?: string };
        const vaultId = att?.contentVaultId ?? att?.id;
        if (att?.contentInVault && (att.videoChunks ?? [vaultId]).some(id => !id || !values.has(`att-content:${id}`))) throw new Error('An attachment source is missing');
        if (att?.editedDocxRevision && !values.has(`att-docx-revision:${att.editedDocxRevision}`)) throw new Error('A saved document revision is missing');
        if (att?.pdfFileRevision && !values.has(`att-pdf-revision:${att.pdfFileRevision}`)) throw new Error('A saved PDF revision is missing');
      }
    }
  }
}

async function importBrowserData(selected: Locator, keysBefore: string[], savedImportId: string | undefined, onProgress?: (message: string) => void): Promise<void> {
  const preferences = browserSettings();
  if (!keysBefore.length && !preferences.size) return;
  const values = new Map<string, unknown>();
  const serialized = new Map<string, string>();
  for (const key of keysBefore) {
    const value = await browserGet(key);
    values.set(key, value);
    serialized.set(key, encodeStoredValue(value));
  }
  auditAttachments(values);
  const importId = savedImportId ?? crypto.randomUUID();
  await browserSet(IMPORT_KEY, importId);
  const source = { importId, origin: selected.origin };
  const started = await request({ op: 'beginImport', ...source });
  if (started.alreadyMigrated === true) return;
  if (started.alreadyMigrated !== false) throw new Error('Invalid browser import');
  let done = 0;
  const total = serialized.size + preferences.size;
  for (const [space, entries] of [['kv', serialized], ['settings', preferences]] as const) {
    for (const [key, value] of entries) {
      const encoded = space === 'settings' ? encodeStoredValue(value) : value;
      await request({ op: 'stageSet', ...source, space, key, value: encoded });
      const copy = await request({ op: 'stageGet', ...source, space, key });
      if (copy.found !== true || copy.value !== encoded) throw new Error('Local data verification failed');
      onProgress?.(`${++done}/${total}`);
    }
  }
  const keysAfter = await sourceKeys();
  if (JSON.stringify(keysBefore) !== JSON.stringify(keysAfter)) throw new Error('Browser data changed during migration');
  for (const [key, old] of serialized) {
    if (encodeStoredValue(await browserGet(key)) !== old) throw new Error('Browser data changed during migration');
  }
  if (JSON.stringify([...preferences].sort()) !== JSON.stringify([...browserSettings()].sort())) throw new Error('Browser settings changed during migration');
  const result = await request({ op: 'finishImport', ...source, keys: { kv: keysBefore, settings: [...preferences.keys()] } });
  if (result.namespace !== selected.namespace || result.alreadyMigrated !== true) throw new Error('Browser import did not complete');
}

async function openDisk(saved: Locator): Promise<void> {
  locator = saved;
  try {
    const response = await request({ op: 'keys', namespace: saved.namespace, space: 'settings' });
    if (!Array.isArray(response.keys) || !response.keys.every((key) => typeof key === 'string')) throw new Error('Invalid settings index');
    const loaded = new Map<string, string>();
    for (const key of response.keys as string[]) {
      const value = await diskRead('settings', key);
      if (typeof value !== 'string') throw new Error('Invalid setting');
      loaded.set(key, value);
    }
    storedSettings = loaded;
  } catch (error) {
    locator = null;
    throw error;
  }
}

/** Must run before importing app modules that read settings at module scope. */
export async function initializeDiskStorage(onProgress?: (message: string) => void, choice?: 'project' | 'import'): Promise<'disk' | 'browser'> {
  // A shared viewer is a guest session and must not migrate local data.
  if (window.location.hash.startsWith('#view=')) return 'browser';
  const initialize = async (): Promise<'disk' | 'browser'> => {
    const [saved, importId, version] = await Promise.all([
      browserGet<Locator>(LOCATOR_KEY), browserGet<string>(IMPORT_KEY), hostVersion(),
    ]);
    const required = typeof __THOUGHTDAG_DISK_STORAGE_REQUIRED__ !== 'undefined' && __THOUGHTDAG_DISK_STORAGE_REQUIRED__;
    if ((saved || importId || required) && !version) throw new Error('The configured local data service is unavailable');
    if (!version) return 'browser';
    if (version !== 3) throw new StorageHostUpdateRequired('The local data service needs an update');
    const origin = window.location.origin;
    if (saved && (saved.version !== 1 || saved.origin !== origin || !UUID.test(saved.namespace))) throw new Error('Invalid previous storage locator');
    if (importId !== undefined && !UUID.test(importId)) throw new Error('Invalid browser import receipt');
    const keys = saved ? [] : await sourceKeys();
    const index = !saved && keys.includes('thoughtdag:projects')
      ? await browserGet<{ projects?: { id: string }[] }>('thoughtdag:projects') : undefined;
    const projectIds = index?.projects?.map(project => project.id) ?? [];
    const connected = await request({ op: 'connect', origin, previousNamespace: saved?.namespace,
      importId, projectIds, legacyGraph: keys.includes('thoughtdag') });
    if (typeof connected.namespace !== 'string' || !UUID.test(connected.namespace) || typeof connected.alreadyMigrated !== 'boolean') {
      throw new Error('Invalid shared storage response');
    }
    const selected: Locator = { version: 1, namespace: connected.namespace, origin };
    // A locator is written only after a verified disk migration. Its old
    // IndexedDB contents remain a backup even if the data root is changed.
    if (!saved && !connected.alreadyMigrated) {
      if (connected.confirmBrowserImport && !choice) throw new BrowserImportChoiceRequired();
      if (!connected.confirmBrowserImport || choice === 'import') await importBrowserData(selected, keys, importId, onProgress);
    }
    await openDisk(selected);
    await browserSet(LOCATOR_KEY, selected);
    return 'disk';
  };
  if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request('thoughtdag-storage-migration', initialize);
  return initialize();
}

export function onDiskStorageError(listener: (conflict: boolean, retained: boolean) => void): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    listener(detail?.conflict === true, detail?.retained === true);
  };
  window.addEventListener(ERROR_EVENT, handler);
  if (failed.size) listener(diskWriteIssue() === 'conflict', true);
  return () => window.removeEventListener(ERROR_EVENT, handler);
}

export async function flushDiskWrites(): Promise<void> {
  while (pending.size) await Promise.all([...pending.values()]);
  if (failed.size) throw new Error('Some local data could not be saved');
}

export async function retryFailedSettingsWrites(): Promise<void> {
  if (!storedSettings) return;
  const writes: Promise<void>[] = [];
  for (const id of failed.keys()) {
    if (!id.startsWith('settings:') || pending.has(id)) continue;
    const key = id.slice('settings:'.length);
    const value = storedSettings.get(key);
    writes.push(value === undefined ? queueWrite('settings', key, 'delete') : queueWrite('settings', key, 'set', encodeStoredValue(value)));
  }
  await Promise.all(writes);
}
