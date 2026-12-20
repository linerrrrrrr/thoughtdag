import {
  getCanvasForEditing, saveEditedCanvas, get as idbGet, del as idbDel, flushDiskWrites,
  getDiskWriteStatus, getDiskWriteVersion, retryFailedSettingsWrites, subscribeDiskWrites, type LocalSaveStatus,
} from './disk-storage';
import { blockWindowUnload } from './window-exit';
import { finishCanvasGeometry } from './canvas-geometry-session';
import type { PersistStorage, StorageValue } from 'zustand/middleware';

// Debounced object storage: IndexedDB by default, or the configured local
// disk service after its verified migration. The adapter serializes disk
// records only when this debounce flushes, never for each streamed chunk.
// Page hide and visibility changes attempt a final asynchronous flush.
const WRITE_DELAY_MS = 1000;

// Independent debounce windows keep one busy stream from displacing or
// indefinitely postponing another canvas's final answer.
const pending = new Map<string, unknown>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const activeWrites = new Map<string, Promise<void>>();
const failed = new Set<string>();
const autosaveHolds = new Set<symbol>();
const canvasWriteListeners = new Set<() => void>();
let canvasWriteVersion = 0;

function notifyCanvasWrites() {
  canvasWriteVersion++;
  canvasWriteListeners.forEach(listener => listener());
}

export const getLocalSaveVersion = () => canvasWriteVersion + getDiskWriteVersion();

export function getLocalSaveStatus(): LocalSaveStatus {
  const disk = getDiskWriteStatus();
  if (activeWrites.size || disk === 'saving' || pending.size > failed.size) return 'saving';
  if (disk === 'conflict' || disk === 'failed') return disk;
  return failed.size ? 'failed' : 'saved';
}

export function subscribeLocalSaveStatus(listener: () => void): () => void {
  canvasWriteListeners.add(listener);
  const stopDisk = subscribeDiskWrites(listener);
  return () => { canvasWriteListeners.delete(listener); stopDisk(); };
}

function cancelTimer(name: string) {
  clearTimeout(timers.get(name));
  timers.delete(name);
}

function scheduleAutosave(name: string) {
  cancelTimer(name);
  if (!autosaveHolds.size && !failed.has(name)) {
    timers.set(name, setTimeout(() => {
      void flushCanvas(name).catch(reportSaveError);
    }, WRITE_DELAY_MS));
  }
}

/** Newly visible nodes can report their measured size while the camera moves.
 * Keep an already scheduled graph write off that frame, including its encoding. */
export function postponeCanvasAutosave() {
  pending.forEach((_, name) => scheduleAutosave(name));
}

/** Delay timer-driven serialization during a pointer gesture. Project switches,
 * explicit saves and pagehide still call flushPendingWrites directly. */
export function deferCanvasAutosave() {
  const hold = Symbol();
  autosaveHolds.add(hold);
  timers.forEach((_, name) => cancelTimer(name));
  return () => { if (autosaveHolds.delete(hold)) postponeCanvasAutosave(); };
}

function flushCanvas(name: string): Promise<void> {
  cancelTimer(name);
  if (pending.has(name)) {
    const snapshot = pending.get(name);
    pending.delete(name);
    const write = saveEditedCanvas(name, snapshot);
    activeWrites.set(name, write);
    failed.delete(name);
    void write.then(() => {
      if (activeWrites.get(name) === write) activeWrites.delete(name);
      notifyCanvasWrites();
    }, () => {
      // A later flush retries a failed save. Never replace a newer edit.
      if (activeWrites.get(name) === write) {
        activeWrites.delete(name);
        if (!pending.has(name)) {
          pending.set(name, snapshot);
          failed.add(name);
        }
      }
      notifyCanvasWrites();
    });
    notifyCanvasWrites();
  }
  return activeWrites.get(name) ?? Promise.resolve();
}

export async function flushPendingWrites(): Promise<void> {
  await Promise.all([...new Set([...pending.keys(), ...activeWrites.keys()])].map(flushCanvas));
}

/** Library previews and copies can precede a background answer's autosave.
 * Read the same persist envelope without changing the editor's revision. */
export async function readCanvasSnapshot(name: string) {
  if (!pending.has(name) && activeWrites.has(name)) await activeWrites.get(name);
  return pending.has(name) ? pending.get(name) : idbGet(name);
}

export async function flushLocalSaves(): Promise<void> {
  do {
    await Promise.all([flushPendingWrites(), retryFailedSettingsWrites()]);
    await flushDiskWrites();
  } while (pending.size || activeWrites.size);
}

function reportSaveError(error: unknown) {
  console.error('[thoughtdag] canvas save failed:', error);
}

export function flushQueuedCanvasWrites() {
  pending.forEach((_, name) => {
    if (!failed.has(name)) void flushCanvas(name).catch(reportSaveError);
  });
}

function flush() {
  finishCanvasGeometry(true);
  flushQueuedCanvasWrites();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', event => {
    const status = getLocalSaveStatus();
    if (status === 'saved') return;
    if (blockWindowUnload(event) && status === 'saving') flush();
  });
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}

/** Object-level persist storage. Generic over the persisted shape. */
export function createIdbObjectStorage<S>(): PersistStorage<S> {
  return {
    getItem: async (name) => {
      // A background run can finish during the catalog update for a switch.
      if (pending.has(name) || activeWrites.has(name)) await flushCanvas(name);
      const v = await getCanvasForEditing(name);
      if (v == null) return null;
      // Back-compat: earlier builds stored the JSON string createJSONStorage wrote
      if (typeof v === 'string') {
        try { return JSON.parse(v) as StorageValue<S>; } catch { return null; }
      }
      return v as StorageValue<S>;
    },
    setItem: (name, value) => {
      pending.set(name, value);
      failed.delete(name);
      scheduleAutosave(name);
      notifyCanvasWrites();
    },
    removeItem: async (name) => {
      pending.delete(name);
      failed.delete(name);
      cancelTimer(name);
      await idbDel(name);
      notifyCanvasWrites();
    },
  };
}
