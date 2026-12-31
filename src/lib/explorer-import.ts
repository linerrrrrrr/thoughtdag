import { fmt, t } from '../i18n';
import { useProjects } from '../store/projects';
import { encodeBytes } from './attachment-vault';
import { fileTreeChanged } from './canvas-files';
import { clipboardFilePaste } from './clipboard-files';
import { canvasFiles } from './managed-document-file';

export type ImportItem = File | FileSystemDirectoryEntry;

// Capture the browser's file grants synchronously. The DataTransfer becomes
// unreadable after dispatch. A path string by itself never grants access.
export function explorerItems(data: DataTransfer, paste = false): ImportItem[] {
  const files = paste ? clipboardFilePaste(data).files : Array.from(data.files);
  const items = Array.from(data.items).filter(item => item.kind === 'file');
  if (!items.length) return files;
  const result: ImportItem[] = [];
  for (const [index, item] of items.entries()) {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) result.push(entry as FileSystemDirectoryEntry);
    else if (files[index]) result.push(files[index]);
  }
  return result;
}

type Transfer = { parent: string; name: string; file?: File };
const child = (dir: string, name: string) => dir ? dir + '/' + name : name;

// Enumerate before writing so dropping a folder into a descendant cannot
// recursively discover its own copies. Read file contents one at a time.
async function collect(items: ImportItem[], parent: string, entries: Transfer[]) {
  for (const item of items) {
    const { name } = item;
    if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) throw new Error(t('folder.invalid'));
    if (!('isDirectory' in item)) {
      // Match the host's upload limit before allocating a buffer or creating folders.
      if (item.size > 192 * 1024 * 1024) throw new Error(name + ' · ' + t('content.pdfTooLarge'));
      entries.push({ parent, name, file: item });
      continue;
    }
    entries.push({ parent, name });
    const reader = item.createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      const children: ImportItem[] = [];
      for (const entry of batch) {
        if (entry.isDirectory) children.push(entry as FileSystemDirectoryEntry);
        else children.push(await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)));
      }
      await collect(children, child(parent, name), entries);
    }
  }
}

export async function importExplorerItems(canvasId: string, rootId: string, dir: string, items: ImportItem[]) {
  const entries: Transfer[] = [];
  await collect(items, dir, entries);
  const active = () => {
    const state = useProjects.getState();
    return state.activeId === canvasId && !state.switching;
  };
  let done = 0;
  try {
    for (const { parent, name, file } of entries) {
      if (!active()) return;
      if (file) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!active()) return;
        await canvasFiles(canvasId, { op: 'treeUpload', rootId, path: child(parent, name), base64: encodeBytes(bytes) });
      } else {
        await canvasFiles(canvasId, { op: 'treeMkdir', rootId, parent, name });
      }
      done++;
    }
  } catch (error) {
    if (!done) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(fmt(t('folder.partial'), { done, total: entries.length }) + ' ' + detail);
  } finally {
    if (done) fileTreeChanged();
  }
  return active() && entries.length ? child(dir, entries[0].name) : undefined;
}
