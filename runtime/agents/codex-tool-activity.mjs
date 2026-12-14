// Both the live bridge and the two history readers use the same projection.
// Keep media bytes out of terminal output, event details and text attachments.
const MAX_MEDIA_CHARS = 8 * 1024 * 1024;
const MAX_CAPTURE_CHARS = 32 * 1024 * 1024;
const dataImage = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i;
const dataAudio = /^data:audio\/(?:wav|x-wav|mpeg|mp3|ogg|webm|mp4|aac|flac);base64,/i;
const string = value => typeof value === 'string' && value ? value : undefined;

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

function capture(value, budget, mime, audio = false) {
  if (!string(value) || value.length > Math.min(budget.remaining, MAX_MEDIA_CHARS)) return;
  let url = value;
  if (!/^data:/i.test(url)) {
    const type = mime || (value.startsWith('/9j/') ? 'image/jpeg' : value.startsWith('UklGR') ? 'image/webp'
      : value.startsWith('iVBOR') ? 'image/png' : value.startsWith('R0lGOD') ? 'image/gif' : undefined);
    if (!type) return;
    url = `data:${type};base64,${value}`;
  }
  if (url.length > budget.remaining || !(audio ? isActivityAudioUrl(url) : isActivityImageUrl(url))) return;
  // Validate the entire payload once at ingestion, not on every stream render.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(url.slice(url.indexOf(',') + 1))) return;
  budget.remaining -= url.length;
  return url;
}

export function isImageView(name) {
  return typeof name === 'string' && /(?:^|[./]|__)(?:imageView|view_image)$/i.test(name);
}

// Only explicit content parts are evidence of an image. A command, arbitrary
// prose or an argument mentioning a .png is not a view.
export function splitToolOutput(output, budget = mediaBudget()) {
  const images = [];
  const audio = [];
  const parts = Array.isArray(output) ? output : output?.content;
  if (!Array.isArray(parts)) return { output, images, audio };
  const cleaned = [];
  for (const part of parts) {
    if (part?.type === 'encrypted_content' || part?.type === 'encryptedContent') continue;
    if (['input_audio', 'inputAudio', 'audio'].includes(part?.type)) {
      audio.push(capture(part.audio_url ?? part.audioUrl ?? part.data, budget, part.mimeType, true) ?? null);
      continue;
    }
    if (!['input_image', 'inputImage', 'image', 'output_image'].includes(part?.type)) {
      cleaned.push(part);
      continue;
    }
    const dataUrl = capture(part.image_url ?? part.imageUrl ?? part.data ?? part.url, budget, part.mimeType);
    images.push(dataUrl ? { dataUrl } : {});
  }
  if (cleaned.length === parts.length) return { output, images, audio };
  return { output: Array.isArray(output) ? cleaned : { ...output, content: cleaned }, images, audio };
}

function readableOutput(output, hasMedia) {
  if (typeof output === 'string') return output;
  if (hasMedia) {
    const parts = Array.isArray(output) ? output : output?.content;
    if (Array.isArray(parts) && !output.structuredContent && !output._meta &&
        parts.every(part => typeof part?.text === 'string')) {
      return parts.map(part => part.text).join('\n');
    }
  }
  return JSON.stringify(output);
}

export function projectCodexTool(item, budget = mediaBudget()) {
  const { type } = item;
  const title = item.tool ?? item.name ?? type;
  if (type === 'imageView') {
    return { kind: 'tool', title, text: item.path, images: [{ path: string(item.path) }], details: item };
  }
  if (type === 'imageGeneration') {
    const { result, ...details } = item;
    const path = string(item.savedPath);
    const dataUrl = capture(result, budget);
    return { kind: 'tool', title, text: item.prompt ?? item.revisedPrompt ?? path, details, images: [{ path, dataUrl }] };
  }
  const call = type === 'mcpToolCall' || type === 'dynamicToolCall';
  if (call || type === 'functionCallOutput') {
    const { output, images, audio } = splitToolOutput(call ? item.result ?? item.error ?? item.contentItems : item.output, budget);
    const path = isImageView(title) && string(item.arguments?.path);
    if (path) {
      if (!images.length) images.push({});
      images[0].path = path;
    }
    const details = call ? { arguments: item.arguments, status: item.status, error: item.error, appContext: item.appContext, mcpAppUi: item.mcpAppUi }
      : { name: item.name, namespace: item.namespace };
    return {
      kind: 'tool', title: item.server ? `${item.server}/${title}` : title, details,
      ...(call && { durationMs: item.durationMs ?? null }),
      ...(output != null && { output: readableOutput(output, images.length || audio.length) }),
      ...(images.length && { images }),
      ...(audio.length && { audio }),
    };
  }
  if (['webSearch', 'collabAgentToolCall', 'collabToolCall', 'subAgentActivity', 'sleep'].includes(type)) {
    return { kind: 'tool', title, text: item.query ?? item.path ?? item.prompt ?? item.agentPath,
      ...(item.output != null && { output: typeof item.output === 'string' ? item.output : JSON.stringify(item.output) }), details: item };
  }
}
