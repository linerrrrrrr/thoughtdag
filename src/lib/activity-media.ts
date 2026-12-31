import type { ActivityImage, AgentActivityEntry, Attachment, ThoughtData } from '../types';
import { isImageView, projectCodexTool } from '../../runtime/agents/codex-tool-activity.mjs';
import { localPathHref, localTargetOf } from './local-target';
import { withoutInlineImageData } from './answer-assets';

export type MediaRole = 'view' | 'generate' | 'result' | 'audio';

export function imageToolActivity(id: string, title: string, images: ActivityImage[], cwd?: string, start?: number, endedAt = Date.now()): AgentActivityEntry {
  const view = isImageView(title) || /^(read|view)$/i.test(title);
  return { id, kind: 'tool', title, status: 'completed', images, cwd,
    sourceType: view ? 'imageView' : 'toolResult', startedAt: start ?? endedAt, endedAt };
}

export interface MediaGroup {
  role: MediaRole;
  images: (ActivityImage & { cwd?: string })[];
  entries: AgentActivityEntry[];
}

export function mediaRole(entry: AgentActivityEntry): MediaRole | undefined {
  if (entry.kind !== 'tool' && entry.kind !== 'unknown') return;
  if (entry.sourceType === 'imageGeneration' || entry.title === 'imageGeneration') return 'generate';
  if (isImageView(entry.sourceType) || isImageView(entry.title)) return 'view';
  if (Array.isArray(entry.images) && entry.images.length) return 'result';
  if (Array.isArray(entry.audio) && entry.audio.length) return 'audio';
}

// Only a completed generation can itself be the answer. Reading a file
// or receiving a tool screenshot is still an intermediate step.
export function hasGeneratedImage(entries: AgentActivityEntry[]) {
  return entries.some(entry => entry.status === 'completed' && mediaRole(entry) === 'generate'
    && entry.images?.some(image => image?.dataUrl || image?.path));
}

// Older canvases have the native path in the original tool details only.
function imagesOf(entry: AgentActivityEntry, role: MediaRole): ActivityImage[] {
  if (Array.isArray(entry.images) && entry.images.length) return entry.images;
  if (role === 'audio') return [];
  const detail = entry.details as { savedPath?: string; result?: string; path?: string; arguments?: { path?: string } } | undefined;
  if (role === 'generate') return projectCodexTool({ type: 'imageGeneration', savedPath: detail?.savedPath, result: detail?.result })?.images ?? [{}];
  return [{ path: detail?.path ?? detail?.arguments?.path ?? entry.text }];
}

export function activityImagePath(raw?: string, base?: string) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || /^(?:[a-z][\w+.-]+:|[\\/]{2})/i.test(raw)) return;
  // Tool arguments are native paths, not Markdown URLs. Encode literal % and # once.
  return localTargetOf(localPathHref(raw), base)?.path;
}

/** Collapse adjacent successful views in the presentation only. Even a hidden
 * final message separates groups. Original events retain their ids and times. */
export function activityRows(entries: AgentActivityEntry[], running: boolean) {
  const rows: { entry: AgentActivityEntry; group?: MediaGroup }[] = [];
  let previous: MediaGroup | undefined;
  for (const entry of entries) {
    const role = entry.status === 'completed' ? mediaRole(entry) : undefined;
    if (role) {
      const images = imagesOf(entry, role).map(image => entry.cwd ? { ...image, cwd: entry.cwd } : image);
      if (role === 'view' && previous?.role === 'view') {
        previous.entries.push(entry);
        previous.images.push(...images);
      } else {
        previous = { role, images, entries: [entry] };
        rows.push({ entry, group: previous });
      }
    } else {
      previous = undefined;
      if ((entry.kind === 'user' && entry.requestId) || (!running && entry.kind === 'message')) continue;
      rows.push({ entry });
    }
  }
  return rows;
}

/** Apply the same lightweight projection to the answer, the original prompt
 * and any later guidance. Each destination owns its attachment policy. */
export function activityWithoutMediaData(data: ThoughtData, attachment?: (file: Attachment) => Attachment) {
  const strip = (entry: AgentActivityEntry) => ({
    ...entry,
    text: entry.text && withoutInlineImageData(entry.text),
    output: entry.output && withoutInlineImageData(entry.output),
    images: entry.images?.map(image => ({ path: image?.path })),
    audio: entry.audio?.map(() => null),
  });
  return {
    question: withoutInlineImageData(data.question),
    questions: data.questions?.map(withoutInlineImageData),
    promptGuidance: data.promptGuidance?.map(record => ({
      ...record, text: withoutInlineImageData(record.text),
      attachments: attachment ? (record.attachments ?? []).map(attachment) : [],
    })),
    response: data.response && withoutInlineImageData(data.response),
    responses: data.responses?.map(withoutInlineImageData),
    reasoning: data.reasoning && withoutInlineImageData(data.reasoning),
    reasonings: data.reasonings?.map(text => text && withoutInlineImageData(text)),
    source: data.source && { ...data.source, question: withoutInlineImageData(data.source.question), response: withoutInlineImageData(data.source.response) },
    todo: data.todo && { ...data.todo, turns: data.todo.turns.map(turn => ({
      ...turn, versions: turn.versions.map(version => ({
        ...version, question: withoutInlineImageData(version.question), answer: withoutInlineImageData(version.answer),
        figures: undefined, reasoning: undefined, reasoningFigures: undefined,
      })),
    })) },
    responseMedia: undefined,
    liveResponseMedia: undefined,
    agentActivity: data.agentActivity?.map(strip),
    agentActivities: data.agentActivities?.map(items => items?.map(strip)),
  };
}
