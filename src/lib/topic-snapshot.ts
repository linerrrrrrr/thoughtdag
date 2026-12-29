import { decodeBytes } from './attachment-vault';

// Desktop 10.0 serializes DOCY v5 with the current UTC time on every
// asc_nativeGetFile(), including two consecutive reads without an edit.
// Locate only core-properties attribute 5 in the table directory. Never
// search document text for dates or change the bytes sent to the converter.
function modifiedOffset(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (i: number) => view.getUint32(i, true);
  if (bytes.length < 640 || bytes[0] > 127) return;
  const limit = 1 + bytes[0] * 5;
  let core = 0, previous = 640;
  for (let i = 1; i < limit; i += 5) {
    const offset = u32(i + 1);
    if (offset < previous || offset > bytes.length) return;
    previous = offset;
    if (bytes[i] === 16) {
      if (core) return;
      core = i;
    }
  }
  if (core) {
    const i = core;
    const start = u32(i + 1);
    if (start + 6 >= bytes.length || bytes[start] !== 2 || bytes[start + 5] !== 250) return;
    const end = start + 5 + u32(start + 1);
    if (end !== (i + 5 < limit ? u32(i + 6) : bytes.length)) return;
    let last = -1;
    for (let pos = start + 6; pos + 5 < end;) {
      const id = bytes[pos], length = u32(pos + 1);
      pos += 5;
      if (id <= last || id > 5 || pos + 2 * length >= end) return;
      if (id === 5) {
        if (length !== 20 || bytes[pos + 40] !== 251) return;
        const value = new TextDecoder('utf-16le').decode(bytes.subarray(pos, pos + 40));
        if (value.endsWith('Z') && new Date(value).toISOString() === value.slice(0, -1) + '.000Z') return pos;
        return;
      }
      last = id;
      pos += 2 * length;
    }
    return;
  }
}

function unpack(source: Uint8Array) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(source);
  const header = /^DOCY;v5;(\d+);/.exec(text);
  if (!header) return;
  const bytes = decodeBytes(text.slice(header[0].length));
  if (bytes.length !== Number(header[1])) return;
  const offset = modifiedOffset(bytes);
  if (offset) return { bytes, offset };
}

export function sameTopicSnapshot(previous: Uint8Array, current: Uint8Array) {
  if (previous.length !== current.length) return false;
  try {
    const a = unpack(previous), b = unpack(current);
    if (!a || !b || a.offset !== b.offset || a.bytes.length !== b.bytes.length) return false;
    for (let i = 0; i < a.bytes.length; i++) {
      if (a.bytes[i] !== b.bytes[i] && (i < a.offset || i >= a.offset + 40)) return false;
    }
    return true;
  } catch { return false; }
}
