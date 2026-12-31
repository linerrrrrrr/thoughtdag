const MAX_MEDIA_CHARS = 8 * 1024 * 1024;
const MAX_CAPTURE_CHARS = 32 * 1024 * 1024;

// Text-only consumers keep the prose and alt text, never the image bytes.
export function withoutInlineImageData(text) {
  if (!text) return text;
  return text.replace(/data:image\/[\w.+-]+;base64,[\da-z+/=]+/gi, '#image');
}

const dataImage = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i;
const dataAudio = /^data:audio\/(?:wav|x-wav|mpeg|mp3|ogg|webm|mp4|aac|flac);base64,/i;

export function isActivityImageUrl(value) {
  return typeof value === 'string' && value.length <= MAX_MEDIA_CHARS && dataImage.test(value);
}
export function isActivityAudioUrl(value) {
  return typeof value === 'string' && value.length <= MAX_MEDIA_CHARS && dataAudio.test(value);
}

// A single rollout can be hundreds of MB. Bound the sum as well as each
// item, and let the search index opt out of retaining binary content.
export function mediaBudget(limit = MAX_CAPTURE_CHARS) {
  return { remaining: limit };
}

function base64Payload(url) {
  return /^[A-Za-z0-9+/]+={0,2}$/.test(url.slice(url.indexOf(',') + 1));
}

function retain(url, budget, validate) {
  if (url.length > budget.remaining || !validate(url)) return;
  budget.remaining -= url.length;
  return url;
}

// Resolve only fields explicitly supplied by an image part. SDK file bodies
// may be lazy getters, so check their declared type before reading bytes.
function readImage(part, budget, validate) {
  if (!part || budget.remaining <= 0) return;
  const source = part.source?.type === 'base64' ? part.source : undefined;
  const mime = part.mediaType ?? part.mimeType ?? source?.media_type;
  if (mime && !/^image\/(?:png|jpe?g|gif|webp|avif)$/i.test(mime)) return;
  const image = part.image_url ?? part.imageUrl ?? part;
  const value = typeof image === 'string' ? image : image.url ?? image.dataUrl ??
    part.base64 ?? part.data ?? part.b64_json ?? source?.data;
  if (typeof value !== 'string' || !value || value.length > Math.min(budget.remaining, MAX_MEDIA_CHARS)) return;
  let url = value;
  if (!/^data:/i.test(value)) {
    const type = mime || (value.startsWith('/9j/') ? 'image/jpeg' : value.startsWith('UklGR') ? 'image/webp'
      : value.startsWith('iVBOR') ? 'image/png' : value.startsWith('R0lGOD') ? 'image/gif' : undefined);
    if (!type) return;
    url = 'data:' + type + ';base64,' + value;
  }
  if (isActivityImageUrl(url)) return retain(url, budget, validate);
}

// Tool history also supports formats decoded by the original viewer.
// Answer and HTML figures below use the narrower raster signature check.
export function captureToolImage(part, budget) {
  return readImage(part, budget, base64Payload);
}

export function captureToolAudio(value, budget, mime) {
  if (typeof value !== 'string' || !value || value.length > Math.min(budget.remaining, MAX_MEDIA_CHARS)) return;
  const url = /^data:/i.test(value) ? value : 'data:' + mime + ';base64,' + value;
  if (isActivityAudioUrl(url)) return retain(url, budget, base64Payload);
}

// Match the file host's raster signatures. Decode only the header, even
// when a converted document contains several large figures.
export function rasterData(value) {
  if (typeof value !== 'string') return false;
  const prefix = /^data:image\/(png|jpe?g|gif|webp);base64,/i.exec(value);
  if (!prefix) return false;
  const bytes = value.slice(prefix[0].length);
  if (bytes.length < 16 || bytes.length % 4 === 1 || !/^[a-z\d+/]+={0,2}$/i.test(bytes)) return false;
  const header = atob(bytes.slice(0, 16));
  switch (prefix[1].toLowerCase()) {
    case 'png': return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'jpg':
    case 'jpeg': return header.startsWith('\xff\xd8\xff');
    case 'gif': return /^GIF8[79]a/.test(header);
    case 'webp': return header.startsWith('RIFF') && header.slice(8) === 'WEBP';
    default: return false;
  }
}

// Both gateway streams and SDK file parts can carry images. Only explicit
// inline data is eligible. A URL or tool argument must never trigger I/O.
export function chatImageReader(budget = mediaBudget()) {
  let count = 0;
  return part => {
    if (count >= 64) return;
    const url = readImage(part, budget, rasterData);
    if (url) count++;
    return url;
  };
}

export function isChatImagePart(part) {
  return part?.type === 'image' || part?.type === 'image_url' || part?.type === 'output_image';
}

// The live harness and saved sessions use the same tool-result envelope.
// Only inspect explicit image blocks, never tool arguments or text.
export function toolResultImages(parts, read) {
  const images = [];
  if (!Array.isArray(parts) || parts.some(part => part?.isError || part?.is_error)) return images;
  for (const part of parts) {
    const content = part?.type === 'tool-result' && Array.isArray(part.content) ? part.content : [part];
    for (const block of content) {
      if (!isChatImagePart(block)) continue;
      const url = read(block);
      if (url) images.push(url);
    }
  }
  return images;
}

// Project only public, complete image outputs. Previews and the repeated
// response.completed payload must not produce additional figures.
export function completedImage(event) {
  const item = event?.type === 'response.output_item.done' && event.item;
  if (item?.type === 'image_generation_call' && (!item.status || item.status === 'completed')) return item.result;
}

function deltaImages(delta, image) {
  if (delta.image) image(delta.image, false);
  if (delta.reasoningImage) image(delta.reasoningImage, true);
  if (Array.isArray(delta.images)) for (const item of delta.images) image(item, false);
}

export function visitChatDelta(delta, text, image) {
  const content = (value, reasoning) => {
    if (typeof value === 'string' && value) text(value, reasoning);
    if (!Array.isArray(value)) return;
    for (const part of value) {
      if (part?.type === 'text' || part?.type === 'output_text') {
        if (typeof part.text === 'string' && part.text) text(part.text, reasoning);
      } else if (isChatImagePart(part)) image(part, reasoning);
    }
  };
  content(delta.text ?? delta.content, false);
  content(delta.reasoning ?? delta.reasoning_content, true);
  deltaImages(delta, image);
}

export function chatImageWriter(write) {
  const image = chatImageReader();
  return (part, reasoning = false) => {
    const url = image(part);
    if (url) write(reasoning ? { reasoningImage: url } : { image: url });
    return !!url;
  };
}

// Some chat gateways use an ordered array instead of the SDK's string
// content. Accept that specific mismatch only, never a tool or API error.
function orderedContent(event) {
  if (event?.error || event?.choices?.length !== 1) return;
  const delta = event.choices[0]?.delta;
  if (!delta || delta.error || delta.tool_calls || delta.function_call || (delta.role && delta.role !== 'assistant')) return;
  const fields = [delta.content, delta.reasoning_content, delta.reasoning];
  if (!fields.some(Array.isArray)) return;
  if (!fields.every(value => value == null || typeof value === 'string' || (Array.isArray(value) &&
    value.every(part => isChatImagePart(part) ||
      ((part?.type === 'text' || part?.type === 'output_text') && typeof part.text === 'string'))))) return;
  const { content, reasoning, reasoning_content, image, images, reasoningImage } = delta;
  return { content, reasoning, reasoning_content, image, images, reasoningImage };
}

// SDK-compatible gateways often emit delta.images outside the SDK's text
// schema. Drop ordinary raw chunks before smoothing. In a mixed chunk the
// raw event precedes the SDK's own text, so release its images after text.
export function imageEvents() {
  let pending;
  let ordered;
  return new TransformStream({
    transform(part, controller) {
      if (ordered) {
        const event = ordered;
        ordered = undefined;
        if (part.type === 'error' && part.error?.name === 'AI_TypeValidationError' && part.error.value === event) {
          const content = orderedContent(event);
          if (content) return controller.enqueue({ type: 'raw', rawValue: content });
        }
      }
      if (part.type !== 'raw') {
        controller.enqueue(part);
        if (pending && part.type === pending.after) {
          controller.enqueue(pending.frame);
          pending = undefined;
        }
        return;
      }
      const event = part.rawValue;
      const delta = event?.choices?.[0]?.delta;
      if (Array.isArray(delta?.content) || Array.isArray(delta?.reasoning_content) || Array.isArray(delta?.reasoning)) {
        ordered = event;
        return;
      }
      const result = completedImage(event);
      if (result || delta?.image || delta?.reasoningImage || delta?.images?.length) {
        const frame = { type: 'raw', rawValue: {
          image: result ?? delta?.image, images: delta?.images, reasoningImage: delta?.reasoningImage,
        } };
        if (delta?.content) pending = { after: 'text-delta', frame };
        else if (delta?.reasoning_content || delta?.reasoning) pending = { after: 'reasoning-delta', frame };
        else controller.enqueue(frame);
      }
    },
  });
}

/** One reader per request, shared by the original pass and any fallbacks. */
export function chatStreamForwarder(write) {
  const image = chatImageWriter(write);
  return async (parts, onText) => {
    for await (const part of parts) {
      if (part.type === 'text-delta') onText(part.text);
      else if (part.type === 'reasoning-delta' && part.text) write({ reasoning: part.text });
      else if (part.type === 'raw') visitChatDelta(part.rawValue,
        (text, reasoning) => reasoning ? write({ reasoning: text }) : onText(text), image);
      else if (part.type === 'file' || part.type === 'reasoning-file') image(part.file, part.type === 'reasoning-file');
      else if (part.type === 'error') {
        throw part.error instanceof Error ? part.error : new Error(String(part.errorText ?? part.error));
      }
    }
  };
}
