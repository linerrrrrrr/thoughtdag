import { appSettings, del, get, set } from './disk-storage';
import { withoutInlineImageData } from './answer-assets';
import type { CanvasChatTurn } from './canvas-chat';

// Keep the existing, project-scoped text index compatible with migration
// and older clients. Images live in the same large-value store as chapter
// chat, not the browser's quota-limited localStorage or startup settings.
const key = (project: string) => 'thoughtdag.canvasChat.' + project;
const mediaKey = (id: string) => 'canvas-chat-media:' + id;
export const CANVAS_CHAT_LIMIT = 40;
type RecordTurn = CanvasChatTurn & { mediaId?: string };
type Media = Partial<Pick<CanvasChatTurn, 'figures' | 'reasoningFigures' | 'reasoning' | 'text'>>;

function index(project: string): RecordTurn[] {
  const rows = JSON.parse(appSettings.getItem(key(project)) ?? '[]');
  if (!Array.isArray(rows)) throw new Error('Invalid canvas chat history');
  return rows;
}

export async function loadCanvasChat(project: string, onMissing?: () => void): Promise<CanvasChatTurn[]> {
  let missing = false;
  const rows = await Promise.all(index(project).map(async ({ mediaId, ...turn }) => {
    if (!mediaId) return turn;
    const media = await get<Media>(mediaKey(mediaId)).catch(() => undefined);
    if (media) return { ...turn, ...media };
    missing = true;
    return turn;
  }));
  if (missing) onMissing?.();
  return rows;
}

async function removeMedia(turns: RecordTurn[]) {
  await Promise.all(turns.map(turn => turn.mediaId && del(mediaKey(turn.mediaId))));
}

export async function appendCanvasTurn(project: string, turn: CanvasChatTurn, replyTo?: string) {
  const { figures, reasoningFigures, reasoning, text, ...rest } = turn;
  const excerpt = withoutInlineImageData(text);
  const mediaId = figures || reasoningFigures || reasoning || excerpt !== text ? crypto.randomUUID() : undefined;
  const saveOriginal = (id: string) => set(mediaKey(id), {
    ...(excerpt !== text && { text }), figures, reasoningFigures, reasoning,
  } satisfies Media);
  // An answer may outlive its question. A question, on the other hand,
  // must be indexed synchronously so even an instant reply can find it.
  if (mediaId && turn.role === 'assistant') await saveOriginal(mediaId);
  let turns: RecordTurn[];
  try {
    const previous = index(project);
    // A slow stream or media write can outlive a deleted canvas. Check the
    // original question after the last await, before publishing the reply.
    if (replyTo && !previous.some(row => row.id === replyTo && row.role === 'user')) {
      if (mediaId) await del(mediaKey(mediaId));
      return;
    }
    turns = [...previous, { ...rest, text: excerpt, mediaId }];
    appSettings.setItem(key(project), JSON.stringify(turns.slice(-CANVAS_CHAT_LIMIT)));
  } catch (error) {
    if (mediaId) await del(mediaKey(mediaId));
    throw error;
  }
  await Promise.all([
    mediaId && turn.role === 'user' && saveOriginal(mediaId),
    turns.length > CANVAS_CHAT_LIMIT && removeMedia(turns.slice(0, -CANVAS_CHAT_LIMIT)),
  ]);
}

export async function clearCanvasChat(project: string) {
  const previous = index(project);
  appSettings.removeItem(key(project));
  await removeMedia(previous);
}
