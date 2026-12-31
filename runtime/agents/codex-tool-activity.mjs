// Both the live bridge and the two history readers use the same projection.
// Keep media bytes out of terminal output, event details and text attachments.
import { captureToolAudio, captureToolImage, mediaBudget } from '../chat-media.mjs';
export { isActivityAudioUrl, isActivityImageUrl, mediaBudget } from '../chat-media.mjs';

const string = value => typeof value === 'string' && value ? value : undefined;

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
      audio.push(captureToolAudio(part.audio_url ?? part.audioUrl ?? part.data, budget, part.mimeType) ?? null);
      continue;
    }
    if (!['input_image', 'inputImage', 'image', 'image_url', 'output_image'].includes(part?.type)) {
      cleaned.push(part);
      continue;
    }
    const dataUrl = captureToolImage(part, budget);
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
    const dataUrl = captureToolImage(result, budget);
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
