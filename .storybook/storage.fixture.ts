import * as idb from 'idb-keyval/dist/index.js';
import { inScenario, scenarioPrefix, sessionNamespace } from './scenario-session';

const values = new Map<IDBValidKey, unknown>();
const graphRecords = inScenario ? sessionNamespace(scenarioPrefix + 'graph:') : null;
// Small JSON canvases can finish the application's last debounced save during
// pagehide synchronously. Vault blobs and larger imports keep structured-clone
// support in the workbench's own IndexedDB, isolated by tab.
const sessionKey = scenarioPrefix + 'session';
function tabId() {
  let id = sessionStorage.getItem(sessionKey);
  if (!id) { id = crypto.randomUUID(); sessionStorage.setItem(sessionKey,id); }
  return id;
}
const sessionId = inScenario ? tabId() : null;
const database = inScenario ? idb.createStore('thoughtdag-storybook-samples','records') : undefined;
const scoped = (key: IDBValidKey): IDBValidKey => [sessionId!, key];
const isGraph = (key: IDBValidKey): key is string => typeof key === 'string' &&
  (key === 'thoughtdag:projects' || key.startsWith('thoughtdag:project:'));

export async function get<T>(key: IDBValidKey): Promise<T | undefined> {
  if (!database) return structuredClone(values.get(key)) as T | undefined;
  const text = isGraph(key) ? graphRecords!.getItem(key) : null;
  return text === null ? idb.get<T>(scoped(key),database) : JSON.parse(text) as T;
}

export async function set(key: IDBValidKey, value: unknown): Promise<void> {
  if (!database) { values.set(key,structuredClone(value)); return; }
  if (isGraph(key)) {
    try { graphRecords!.setItem(key,JSON.stringify(value)); return; }
    catch { /* An imported canvas may exceed Web Storage's quota. */ }
    await idb.set(scoped(key),value,database);
    graphRecords!.removeItem(key);
    return;
  }
  await idb.set(scoped(key),value,database);
}

export async function del(key: IDBValidKey) {
  if (!database) { values.delete(key); return; }
  if (isGraph(key)) graphRecords!.removeItem(key);
  await idb.del(scoped(key),database);
}

export async function keys(): Promise<IDBValidKey[]> {
  if (!database) return [...values.keys()];
  const stored = (await idb.keys(database)).filter(key => Array.isArray(key) && key[0] === sessionId)
    .map(key => (key as IDBValidKey[])[1]);
  for (let i=0; i<graphRecords!.length; i++) stored.push(graphRecords!.key(i)!);
  return [...new Set(stored)];
}

export async function update<T>(key: IDBValidKey, apply: (value: T | undefined) => T) {
  if (!database) { values.set(key,structuredClone(apply(structuredClone(values.get(key)) as T | undefined))); return; }
  if (isGraph(key)) {
    const text = graphRecords!.getItem(key);
    if (text !== null) return set(key,apply(JSON.parse(text) as T));
    return set(key,apply(await get<T>(key)));
  }
  return idb.update(scoped(key),apply,database);
}
