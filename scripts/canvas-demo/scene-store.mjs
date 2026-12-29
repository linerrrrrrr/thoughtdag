import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { projectStorage } from '../../runtime/project-storage.cjs';
import { localStorageContext, withLibrary } from '../../runtime/browser-storage.cjs';
import { fileRecords } from '../../runtime/merge-legacy-storage.cjs';
import { encodeStoredValue, decodeStoredValue } from '../../src/lib/disk-storage.ts';
import { visualSceneKey } from '../../src/lib/visual-frame.ts';

// Keep in sync with src/lib/overview-canvases.ts. The CLI must not load its
// browser stores or Vite-only asset glob to resolve the first entry.
const indexKey = 'thoughtdag:overview-canvases:v1';
const builtInId = 'overview.default';
const builtInFile = fileURLToPath(new URL('../../src/assets/overview.default.json', import.meta.url));

export function demoStorage() {
  const root = process.cwd();
  const env = { ...loadEnv('development', root, 'THOUGHTDAG_'), ...process.env };
  return projectStorage(root, env);
}

function validate(scene) {
  const { graph, center } = scene ?? {};
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges) ||
      !graph.nodes.every(n => typeof n?.id === 'string' && n.data && Number.isFinite(n.position?.x) && Number.isFinite(n.position?.y)) ||
      !graph.edges.every(e => typeof e?.source === 'string' && typeof e?.target === 'string') ||
      (center !== undefined && (![center?.x, center?.y, center?.zoom].every(Number.isFinite) || center.zoom <= 0))) {
    throw new Error('概览画布数据无效，请检查清单首项。');
  }
  return center ? { graph, center } : { graph };
}

function decodeScene({ id, raw }) {
  if (raw === null) return null;
  if (id !== builtInId) return validate(decodeStoredValue(raw));
  const pkg = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (pkg?.format !== 'thoughtdag-overview' || pkg.version !== 1 || pkg.id !== builtInId ||
      !pkg.center || typeof pkg.name !== 'string' || !pkg.name.trim()) throw new Error('内置概览画布格式无效。');
  return validate(pkg);
}

const revision = ({ id, raw }) => raw === null ? 'empty'
  : createHash('sha256').update(id).update('\0').update(raw).digest('hex');
const conflict = () => Object.assign(new Error('概览画布已更新或只读。'), { status: 409 });

// The live host exposes one canvas, never a general storage API. Plain
// previews must not initialize, migrate or modify the user's library.
export function createSceneStore({ dataRoot, database, builtInPath = builtInFile }) {
  const io = dataRoot && localStorageContext(dataRoot);
  const file = dataRoot && join(dataRoot, 'thoughtdag.sqlite');
  const manifest = io && join(io.root, 'library.json');
  let recordPaths = [];

  async function first(get) {
    const stored = await get(indexKey);
    const bundled = existsSync(builtInPath);
    if (stored === null) {
      const raw = await get(visualSceneKey);
      if (raw !== null || !bundled) return { id: 'legacy', raw };
    } else {
      const index = decodeStoredValue(stored);
      if (!Array.isArray(index?.items)) throw new Error('概览画布清单无效。');
      // A removed built-in must stay removed. If its file was uninstalled,
      // advance to the first remaining item just as the application does.
      const item = index.items.find(item => item.id !== builtInId || bundled);
      if (item && item.id !== builtInId) {
        if (typeof item.id !== 'string' || !item.id) throw new Error('概览画布编号无效。');
        const raw = await get(item.id === 'legacy' ? visualSceneKey : 'thoughtdag:overview-canvas:v1:' + item.id);
        if (raw === null) throw new Error('找不到概览画布清单的首项。');
        return { id: item.id, raw };
      }
      if (!item && (index.builtInSeen || !bundled)) return { id: null, raw: null };
    }
    return { id: builtInId, raw: readFileSync(builtInPath, 'utf8') };
  }

  async function readRaw() {
    if (!io || !existsSync(database ? file : manifest)) return first(() => null);
    if (database) {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        // Pin both lookups to one snapshot while the app reorders/removes items.
        db.exec('BEGIN');
        const query = db.prepare("SELECT value FROM records WHERE space='kv' AND key=?");
        return await first(key => query.get(key)?.value ?? null);
      } finally { db.close(); }
    }
    return withLibrary(dataRoot, io, false, async library => {
      const { namespace } = await library.active();
      const records = fileRecords(io, namespace);
      recordPaths = [];
      return first(key => {
        recordPaths.push(io.recordPath(join(io.root, namespace, 'kv'), key));
        return records.get('kv', key);
      });
    });
  }
  // Poll only file metadata while a demo is visible. Unrelated canvas saves
  // must not reload the page or repeatedly decode a large scene.
  const stamp = () => [builtInPath, ...(database ? [file, file + '-wal'] : [manifest, ...recordPaths])]
    .map(path => path && statSync(path, { throwIfNoEntry: false, bigint: true })?.mtimeNs).join('/');
  let lastStamp, lastRevision;
  async function read() {
    const before = stamp();
    const raw = await readRaw();
    const scene = decodeScene(raw);
    lastStamp = before;
    lastRevision = revision(raw);
    return { scene, revision: lastRevision };
  }
  return {
    read,
    async version() {
      const before = stamp();
      if (lastStamp !== before) {
        lastRevision = revision(await readRaw());
        lastStamp = before;
      }
      return lastRevision;
    },
    // Compatibility for older local callers only. The live endpoint has no
    // write method, and this must never create or replace an overview copy.
    async save(scene, expectedRevision) {
      if (!io) throw conflict();
      const raw = encodeStoredValue(validate(scene));
      const fresh = !existsSync(manifest) && !existsSync(file);
      if (fresh && existsSync(builtInPath)) throw conflict();
      return withLibrary(dataRoot, io, database, async (library, db) => {
        const { namespace } = fresh ? await library.connect() : await library.active();
        const records = db?.records ?? fileRecords(io, namespace);
        const current = await first(key => records.get('kv', key));
        if (current.id !== 'legacy' || revision(current) !== expectedRevision) throw conflict();
        await records.set('kv', visualSceneKey, raw);
        lastStamp = undefined;
        return { revision: revision({ id: 'legacy', raw }) };
      });
    },
  };
}
