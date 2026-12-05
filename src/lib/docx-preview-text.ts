import type { Attachment } from '../types';
import { loadDocumentContent } from './attachment-vault';
import type { DocxPreviewTable } from './docx-preview-tables';

export const excerptLength = 2400;
interface NativeReading {
  source: string;
  text?: string | null;
  worker?: Worker;
  release?: ReturnType<typeof setTimeout>;
  readers: Set<(text: string | null) => void>;
}
const excerpts = new Map<string, NativeReading>();
const fullReadings = new Map<string, NativeReading>();

// Old native revisions persisted only the plain text. Retain their small cell
// indices across viewport remounts; new revisions carry the index at save time.
interface TableLookup {
  readers: number;
  result: Promise<DocxPreviewTable[] | null>;
}
const revisionTables = new Map<string, TableLookup>();
const inlineTables = new WeakMap<Attachment, TableLookup>();
let previousLookup: Promise<void> = Promise.resolve();

export function readSavedDocxTables(attachment: Attachment, listener: (tables: DocxPreviewTable[]) => void) {
  const revision = attachment.editedDocxContent === undefined ? attachment.editedDocxRevision : undefined;
  if ((!revision && !attachment.editedDocxContent) || !attachment.editedText) return;
  let cancelled = false;
  let subscription: TableLookup | undefined;
  const cached = () => revision ? revisionTables.get(revision) : inlineTables.get(attachment);
  const lookup = () => loadDocumentContent(attachment).then(content => {
    if (!content) return null;
    return new Promise<DocxPreviewTable[] | null>(resolve => {
      const worker = new Worker(new URL('./docx-preview.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<DocxPreviewTable[] | null>) => { worker.terminate(); resolve(data); };
      worker.onerror = () => { worker.terminate(); resolve(null); };
      worker.postMessage({ content, savedText: attachment.editedText });
    });
  });
  const subscribe = () => {
    let entry = cached();
    if (!entry) {
      const job: TableLookup = { readers: 0,
        result: previousLookup.then(() => job.readers ? lookup() : null).catch(() => null) };
      entry = job;
      if (revision) revisionTables.set(revision, job);
      else inlineTables.set(attachment, job);
      // One archive at a time, even when a large canvas restores many cards.
      previousLookup = job.result.then(tables => {
        if (!tables && cached() === job) {
          if (revision) revisionTables.delete(revision);
          else inlineTables.delete(attachment);
        }
        if (revisionTables.size > 8) revisionTables.delete(revisionTables.keys().next().value!);
      });
    }
    subscription = entry;
    entry.readers++;
    void entry.result.then(tables => { if (!cancelled && tables) listener(tables); });
  };
  // Passing a card briefly should not fetch an old archive.
  const timer = cached() ? undefined : setTimeout(subscribe, 350);
  if (timer === undefined) subscribe();
  return () => { cancelled = true; clearTimeout(timer); if (subscription) subscription.readers--; };
}

export function readNativeText(attachment: Attachment, full: boolean, listener: (text: string | null) => void) {
  const id = attachment.id;
  const source = attachment.editedDocxContent ?? (attachment.editedDocxRevision
    ? 'revision:' + attachment.editedDocxRevision
    : attachment.contentInVault ? 'vault:' + (attachment.contentVaultId ?? id) : attachment.content);
  // The freeze flag replaces the attachment object. Both hosts can continue
  // to use the same immutable revision, including briefly across a thaw.
  const fullReading = fullReadings.get(id);
  if (!full && fullReading?.source === source && typeof fullReading.text === 'string') {
    listener(fullReading.text.slice(0, excerptLength));
    return;
  }
  const cache = full ? fullReadings : excerpts;
  let reading = cache.get(id);
  if (!reading || reading.source !== source) {
    const load: NativeReading = { source, readers: new Set() };
    reading = load;
    cache.set(id, load);
    const finish = (text: string | null) => {
      load.text = text;
      load.worker?.terminate();
      load.worker = undefined;
      load.readers.forEach(notify => notify(text));
    };
    void loadDocumentContent(attachment).then(content => {
      if (!load.readers.size && cache.get(id) !== load) return;
      if (!content) { finish(null); return; }
      const worker = new Worker(new URL('./docx-preview.worker.ts', import.meta.url), { type: 'module' });
      load.worker = worker;
      worker.onerror = () => finish(null);
      worker.onmessage = ({ data }: MessageEvent<string | null>) => {
        finish(data === null || full ? data : data.slice(0, excerptLength));
      };
      worker.postMessage({ content, full });
    }).catch(() => finish(null));
  }
  const entry = reading;
  clearTimeout(entry.release);
  entry.readers.add(listener);
  if (entry.text !== undefined) listener(entry.text);
  return () => {
    entry.readers.delete(listener);
    if (!entry.readers.size) {
      entry.release = setTimeout(() => {
        entry.worker?.terminate();
        if (cache.get(id) === entry) cache.delete(id);
      }, 350);
    }
  };
}
