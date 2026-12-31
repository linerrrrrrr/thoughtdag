import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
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

export function demoStorage(project) {
  const root = resolve(project ?? process.cwd());
  if (project !== undefined && (!project.trim() || !existsSync(join(root, 'runtime/project-storage.cjs')) ||
      !existsSync(join(root, 'src/lib/overview-canvases.ts')))) {
    throw new Error('--source-project 需要指定含概览画布功能的 ThoughtDAG 项目根目录。');
  }
  // Resolve the selected checkout as a project, not as an external data root.
  // A HOME override alone would silently select the legacy files backend.
  const env = loadEnv('development', root, ['THOUGHTDAG_HOME', 'THOUGHTDAG_DISK_STORAGE']);
  if (project !== undefined && process.env.THOUGHTDAG_HOME &&
      relative(join(root, 'local-data/data'), process.env.THOUGHTDAG_HOME)) {
    throw new Error('--source-project 与当前进程的 THOUGHTDAG_HOME 冲突，请核对数据来源。');
  }
  return { project: root, ...projectStorage(root, env), builtInPath: join(root, 'src/assets/overview.default.json') };
}

function validate(scene) {
  const { graph, center } = scene ?? {};
  if (!Array.isArray(graph?.nodes) || !graph.nodes.length || !Array.isArray(graph.edges) ||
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
export function createSceneStore({ project, dataRoot, database, builtInPath = builtInFile, requireSaved = false }) {
  const io = dataRoot && localStorageContext(dataRoot);
  // A reused server may be following another checkout with the same (even
  // empty) revision. Compare identities without putting local paths in HTML.
  const origin = project && createHash('sha256').update(JSON.stringify([
    resolve(project), dataRoot && resolve(dataRoot), database,
  ])).digest('hex');
  const file = dataRoot && join(dataRoot, 'thoughtdag.sqlite');
  const manifest = io && join(io.root, 'library.json');
  let recordPaths = [];

  async function first(get, reason = 'no-list') {
    const stored = await get(indexKey);
    const bundled = existsSync(builtInPath);
    if (stored === null) {
      const raw = await get(visualSceneKey);
      if (raw !== null || !bundled) return { id: 'legacy', raw, reason };
    } else {
      const index = decodeStoredValue(stored);
      if (!Array.isArray(index?.items) || index.items.some(item => typeof item?.id !== 'string' || !item.id.trim())) {
        throw new Error('概览画布清单无效。');
      }
      // A removed built-in must stay removed. If its file was uninstalled,
      // advance to the first remaining item just as the application does.
      const item = index.items.find(item => item.id !== builtInId || bundled);
      if (item && item.id !== builtInId) {
        const raw = await get(item.id === 'legacy' ? visualSceneKey : 'thoughtdag:overview-canvas:v1:' + item.id);
        if (raw === null) throw new Error('找不到概览画布清单的首项。');
        return { id: item.id, raw };
      }
      if (!item && (index.builtInSeen || !bundled)) return { id: null, raw: null, reason: 'empty-list' };
    }
    return { id: builtInId, raw: readFileSync(builtInPath, 'utf8') };
  }

  async function readRaw() {
    if (!io || !existsSync(database ? file : manifest)) {
      return first(() => null, io ? 'missing-storage' : 'disk-disabled');
    }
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
    const source = !scene ? 'fallback' : raw.id === builtInId ? 'bundled' : raw.id === 'legacy' ? 'legacy' : 'overview';
    if (requireSaved && (source === 'fallback' || source === 'bundled')) {
      const reason = {
        'disk-disabled': '磁盘存储已关闭', 'missing-storage': '未找到本机存储',
        'no-list': '没有示例清单或旧版演示记录', 'empty-list': '示例清单没有可用条目',
      }[raw.reason] ?? '仅有项目内置示例';
      throw new Error(reason + '。请核对来源项目的「设置 → 概览画布 → 示例清单」。');
    }
    lastStamp = before;
    lastRevision = revision(raw);
    return { scene, revision: lastRevision, source, ...(origin && { origin }), ...(!scene && { reason: raw.reason }) };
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
