import { create } from 'zustand';
import { t } from '../../i18n';
import type { Attachment, ThoughtNode } from '../../types';
import { officeFormat, officeMime } from '../office-formats';
import { encodeBytes } from '../attachment-vault';

export type CardFormat = 'docx' | 'pptx';
export interface CardOwner { projectId: string; nodeId: string }
export interface CardKey extends CardOwner { id: string }

interface Draft {
  /** Only new cards have inline source bytes. Saved files are resolved from the live graph. */
  file?: Attachment;
  generated?: boolean;
  title?: string;
  thread: string;
}
const key = ({ projectId, nodeId, id }: CardKey) => JSON.stringify([projectId, nodeId, id]);
export const useCardDrafts = create<{ byId: Map<string, Draft> }>(() => ({ byId: new Map() }));
export const cardDraft = (target: CardKey, state = useCardDrafts.getState()) => state.byId.get(key(target));

export function newCards(owner: CardOwner, state = useCardDrafts.getState()) {
  const cards: Attachment[] = [];
  for (const [id, draft] of state.byId) {
    if (draft.file && key({ ...owner, id: draft.file.id }) === id) cards.push(draft.file);
  }
  return cards;
}

function update(target: CardKey, draft?: Draft) {
  const byId = new Map(useCardDrafts.getState().byId);
  if (draft) byId.set(key(target), draft);
  else byId.delete(key(target));
  useCardDrafts.setState({ byId });
}

export function cardTitle(name: string) {
  return name.replace(/\.(?:docx|pptx)$/i, '').trim();
}

export function cardFileName(title: string, format: CardFormat) {
  const clean = cardTitle(title).replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ').trim().slice(0, 120).replace(/[. ]+$/, '');
  return clean ? clean + '.' + format : '';
}

export function beginCard(owner: CardOwner, thread: string, format: CardFormat, title: string, bytes: Uint8Array, text?: string) {
  const id = crypto.randomUUID();
  const file: Attachment = {
    id, name: cardFileName(title, format), cardThreadId: thread, type: officeMime(format),
    content: encodeBytes(bytes), size: bytes.length, addedAt: new Date().toISOString(),
    extractedText: text || t('cards.empty'),
  };
  if (!file.name) throw new Error('Invalid card name');
  update({ ...owner, id }, { thread, file, generated: !!text });
  return file;
}

export function renameCard(target: CardKey, thread: string, title: string | undefined) {
  const draft = cardDraft(target);
  update(target, title === undefined && !draft?.file ? undefined : { ...draft, thread, title });
}

export function finishCard(target: CardKey, expected: Draft | undefined) {
  const current = cardDraft(target);
  if (!current) return;
  // A changed name during an asynchronous save remains a draft.
  update(target, current === expected ? undefined : { thread: current.thread, title: current.title });
}

export function resolveCard(nodes: ThoughtNode[], target: CardKey) {
  const owner = nodes.find(n => n.id === target.nodeId && !n.data.archived);
  return owner && (owner.data.sideCards?.find(file => file.id === target.id) ?? cardDraft(target)?.file);
}

export function publishCard(nodes: ThoughtNode[], target: CardKey, file: Attachment, draft = cardDraft(target)) {
  const format = officeFormat(file.name);
  if (!format || format === 'xlsx') throw new Error('Unsupported card format');
  const name = cardFileName(draft?.title ?? file.name, format);
  if (!name) throw new Error('Invalid card name');
  // The immutable vault revision is the complete, editable document. Do not serialize
  // a second base64 copy, the HTML work surface or any document-service capability.
  const next: Attachment = { ...file, name, content: '', extractedText: undefined, contentInVault: undefined,
    contentVaultId: undefined, cardThreadId: draft?.thread ?? file.cardThreadId };
  return nodes.map(n => {
    if (n.id !== target.nodeId) return n;
    const files = n.data.sideCards ?? [];
    const sideCards = files.some(c => c.id === target.id)
      ? files.map(c => c.id === target.id ? next : c) : [...files, next];
    return { ...n, data: { ...n.data, sideCards } };
  });
}
