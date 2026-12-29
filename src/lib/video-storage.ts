import type { Attachment } from '../types';
import { abandonVideoUpload, allocateVideoIds, decodeBytes, encodeBytes, loadAttachmentContent } from './attachment-vault';
import { get, set, storeVaultFile, supportsVaultBinaryIO, vaultBinaryAddress } from './disk-storage';
import { videoType } from './video';

/** Peek at one frame from the original file without decoding the whole movie
 * or persisting a temporary object URL. Unsupported codecs keep a plain tile. */
function preview(file: File, signal?: AbortSignal): Promise<Pick<Attachment, 'thumbnailUrl' | 'mediaDuration'>> {
  if (typeof document === 'undefined' || signal?.aborted) return Promise.resolve({});
  return new Promise(resolve => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const finish = (thumbnailUrl?: string) => {
      const mediaDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      video.onloadedmetadata = video.onseeked = video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve({ mediaDuration, thumbnailUrl });
    };
    const stop = () => finish();
    const timer = window.setTimeout(stop, 5000);
    signal?.addEventListener('abort', stop, { once: true });
    video.preload = 'auto';
    video.muted = true;
    video.onloadedmetadata = () => {
      if (!Number.isFinite(video.duration) || !video.videoWidth || !video.videoHeight) return stop();
      video.currentTime = Math.min(video.duration * .1, 12);
    };
    video.onseeked = () => {
      try {
        const frame = document.createElement('canvas');
        const scale = Math.min(1, 640 / video.videoWidth, 360 / video.videoHeight);
        frame.width = Math.max(1, Math.round(video.videoWidth * scale));
        frame.height = Math.max(1, Math.round(video.videoHeight * scale));
        const paint = frame.getContext('2d');
        if (!paint) return stop();
        paint.drawImage(video, 0, 0, frame.width, frame.height);
        finish(frame.toDataURL('image/jpeg', .78));
      } catch { stop(); }
    };
    video.onerror = stop;
    video.src = url;
  });
}

export async function storeVideo(file: File, id: string, signal?: AbortSignal): Promise<Attachment> {
  if (!file.size) throw new Error('Empty file');
  const cover = preview(file, signal).catch(() => ({}));
  const chunkSize = file.size > 192 * 1024 * 1024 || !supportsVaultBinaryIO() ? 24 * 1024 * 1024 : file.size;
  const ids = await allocateVideoIds(Math.ceil(file.size / chunkSize));
  try {
    for (let start = 0; start < file.size; start += chunkSize) {
      signal?.throwIfAborted();
      const vaultId = ids[start / chunkSize];
      const part = file.size <= chunkSize ? file : new File([file.slice(start, start + chunkSize)], file.name);
      if (supportsVaultBinaryIO()) await storeVaultFile('att-content:' + vaultId, part, undefined, undefined, signal);
      else await set('att-content:' + vaultId, encodeBytes(new Uint8Array(await part.arrayBuffer())));
    }
    const metadata = await cover;
    signal?.throwIfAborted();
    return { id, name: file.name, type: videoType(file), size: file.size, addedAt: new Date().toISOString(),
      ...metadata, mediaRevision: crypto.randomUUID(), opaqueFile: true, content: '', contentInVault: true,
      ...(ids.length === 1 ? { contentVaultId: ids[0] } : { videoChunks: ids }) };
  } catch (error) {
    await abandonVideoUpload(ids);
    throw error;
  }
}

async function readChunk(id: string) {
  const key = 'att-content:' + id;
  const address = vaultBinaryAddress(key);
  if (address) {
    const response = await fetch('/__thoughtdag_storage', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-thoughtdag-storage': '1', 'x-thoughtdag-vault-get': '1' },
      body: JSON.stringify({ protocol: 3, op: 'get', space: 'kv', ...address }),
    });
    if (!response.ok) throw new Error('Missing media');
    return response.blob();
  }
  const data = await get<string>(key);
  if (!data) throw new Error('Missing media');
  return new Blob([decodeBytes(data)]);
}

async function assembleVideo(file: Attachment) {
  const chunks: BlobPart[] = [];
  if (file.videoParts) {
    for (const part of file.videoParts) chunks.push(decodeBytes(part));
  } else if (file.contentInVault) {
    for (const id of file.videoChunks ?? [file.contentVaultId ?? file.id]) chunks.push(await readChunk(id));
  } else chunks.push(decodeBytes(await loadAttachmentContent(file)));
  const blob = new Blob(chunks, { type: videoType(file) });
  if (!blob.size || file.size && blob.size !== file.size) throw new Error('Missing media');
  return blob;
}

// React can remount the reader or a user can reopen it during a long load.
// Share only the exact same immutable attachment. Once released, its media
// bytes can be reclaimed even if undo history still holds the metadata.
const opening = new WeakMap<Attachment, Promise<Blob>>();
const recent = new WeakMap<Attachment, WeakRef<Blob>>();
export function videoBlob(file: Attachment) {
  const loaded = recent.get(file)?.deref();
  if (loaded) return Promise.resolve(loaded);
  const pending = opening.get(file);
  if (pending) return pending;
  const result = assembleVideo(file).then(blob => {
    recent.set(file, new WeakRef(blob));
    return blob;
  }).finally(() => opening.delete(file));
  opening.set(file, result);
  return result;
}
