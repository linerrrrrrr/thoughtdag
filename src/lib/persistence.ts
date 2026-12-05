import {
  getCanvasForEditing, saveEditedCanvas, del as idbDel, flushDiskWrites,
  getDiskWriteStatus, getDiskWriteVersion, retryFailedSettingsWrites, subscribeDiskWrites, type LocalSaveStatus,
} from './disk-storage';
import { blockWindowUnload } from './window-exit';
import type { PersistStorage, StorageValue } from 'zustand/middleware';

// Debounced object storage: IndexedDB by default, or the configured local
// disk service after its verified migration. The adapter serializes disk
// records only when this debounce flushes, never for each streamed chunk.
// Page hide and visibility changes attempt a final asynchronous flush.
const WRITE_DELAY_MS = 1000;

let pending: { name: string; value: unknown } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let activeWrite: Promise<void> | null = null;
let canvasWriteFailed = false;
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
  if (activeWrite || disk === 'saving' || (pending && !canvasWriteFailed)) return 'saving';
  if (disk === 'conflict' || disk === 'failed') return disk;
  return canvasWriteFailed ? 'failed' : 'saved';
}

export function subscribeLocalSaveStatus(listener: () => void): () => void {
  canvasWriteListeners.add(listener);
  const stopDisk = subscribeDiskWrites(listener);
  return () => { canvasWriteListeners.delete(listener); stopDisk(); };
}

function scheduleAutosave() {
  if (timer) clearTimeout(timer);
  timer = pending && !autosaveHolds.size ? setTimeout(flush, WRITE_DELAY_MS) : null;
}

/** Newly visible nodes can report their measured size while the camera moves.
 * Keep an already scheduled graph write off that frame, including its encoding. */
export function postponeCanvasAutosave() {
  if (timer) scheduleAutosave();
}

/** Delay timer-driven serialization during a pointer gesture. Project switches,
 * explicit saves and pagehide still call flushPendingWrites directly. */
export function deferCanvasAutosave() {
  const hold = Symbol();
  autosaveHolds.add(hold);
  scheduleAutosave();
  return () => { if (autosaveHolds.delete(hold)) scheduleAutosave(); };
}

export function flushPendingWrites(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (pending) {
    const snapshot = pending;
    pending = null;
    const write = saveEditedCanvas(snapshot.name, snapshot.value);
    activeWrite = write;
    canvasWriteFailed = false;
    void write.then(() => {
      if (activeWrite === write) activeWrite = null;
      notifyCanvasWrites();
    }, () => {
      // A later flush retries a failed save. Never replace a newer edit.
      if (activeWrite === write) {
        activeWrite = null;
        if (!pending) {
          pending = snapshot;
          canvasWriteFailed = true;
        }
      }
      notifyCanvasWrites();
    });
    notifyCanvasWrites();
  }
  return activeWrite ?? Promise.resolve();
}

export async function flushLocalSaves(): Promise<void> {
  do {
    await Promise.all([flushPendingWrites(), retryFailedSettingsWrites()]);
    await flushDiskWrites();
  } while (pending || activeWrite);
}

function flush() {
  if (!pending || canvasWriteFailed) return;
  void flushPendingWrites().catch((error) => console.error('[thoughtdag] canvas save failed:', error));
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
      const v = await getCanvasForEditing(name);
      if (v == null) return null;
      // Back-compat: earlier builds stored the JSON string createJSONStorage wrote
      if (typeof v === 'string') {
        try { return JSON.parse(v) as StorageValue<S>; } catch { return null; }
      }
      return v as StorageValue<S>;
    },
    setItem: (name, value) => {
      pending = { name, value };
      canvasWriteFailed = false;
      scheduleAutosave();
      notifyCanvasWrites();
    },
    removeItem: async (name) => {
      pending = null;
      canvasWriteFailed = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await idbDel(name);
      notifyCanvasWrites();
    },
  };
}
