import type { ActivityImage, AgentActivityEntry, ThoughtData } from '../types';
import { isImageView, projectCodexTool } from '../../runtime/agents/codex-tool-activity.mjs';
import { localPathHref, localTargetOf } from './local-target';

export type MediaRole = 'view' | 'generate' | 'result' | 'audio';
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

/** Lightweight search records and read-only URLs never carry activity media payloads. */
export function activityWithoutMediaData(data: ThoughtData) {
  const strip = (entry: AgentActivityEntry) => !entry.images?.length && !entry.audio?.length ? entry
    : { ...entry, images: entry.images?.map(image => ({ path: image?.path })), audio: entry.audio?.map(() => null) };
  return {
    agentActivity: data.agentActivity?.map(strip),
    agentActivities: data.agentActivities?.map(items => items?.map(strip)),
  };
}
