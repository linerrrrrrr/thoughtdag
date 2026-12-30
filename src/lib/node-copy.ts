import type { ThoughtEdge, ThoughtNode } from '../types';
import { generateId } from '../utils';
import { remapOverviewRulerHandle } from './overview-ruler';
import type { TodoGroup } from './todo';

const copiedAttachmentIds = (data: ThoughtNode['data']) =>
  new Map((data.attachments ?? []).map(attachment => [attachment.id, generateId()]));

const copiedHighlightIds = (data: ThoughtNode['data']) =>
  new Map((data.highlights ?? []).map(highlight => [highlight.id, generateId()]));

function copiedNodeData(data: ThoughtNode['data'], attachmentIds: ReadonlyMap<string, string>,
  highlightIds: ReadonlyMap<string, string>, edgeIds: ReadonlyMap<string, string>, selectionAttachments = attachmentIds): ThoughtNode['data'] {
  const remapAttachment = (id: string) => attachmentIds.get(id) ?? selectionAttachments.get(id) ?? id;
  const remapGroups = (groups: TodoGroup[]) => groups.map(group => ({
    ...group,
    items: group.items.map(item => ({
      ...item, refs: item.refs?.map(ref => ({ ...ref, fileId: remapAttachment(ref.fileId) })),
    })),
  }));
  const copy: ThoughtNode['data'] = {
    ...data,
    ...(data.todo && { todo: {
      ...data.todo, groups: remapGroups(data.todo.groups),
      draft: data.todo.draft && {
        ...data.todo.draft, files: data.todo.draft.files.map(remapAttachment),
        groups: remapGroups(data.todo.draft.groups),
      },
      turns: data.todo.turns.map(turn => ({ ...turn, versions: turn.versions.map(version => ({
        ...version, files: version.files.map(remapAttachment),
      })) })),
    } }),
    liveHighlightPrompt: undefined,
    highlightPrompts: data.highlightPrompts?.map(prompt => !prompt || typeof prompt === 'string' ? prompt :
      Object.fromEntries(Object.entries(prompt).flatMap(([key, text]) => {
        const id = edgeIds.get(key);
        return id ? [[id, text]] : [];
      }))),
    ...(data.sideCards && { sideCards: data.sideCards.map(card => ({
      ...card, id: generateId(), cardThreadId: undefined,
      contentVaultId: card.contentInVault ? card.contentVaultId ?? card.id : undefined,
      officeFileId: undefined, officeNodeId: undefined,
    })) }),
    attachments: (data.attachments ?? []).map(attachment => ({
      ...attachment,
      id: attachmentIds.get(attachment.id)!,
      // Keep the immutable payload address, including originals stored under a legacy attachment ID.
      contentVaultId: attachment.contentInVault ? attachment.contentVaultId ?? attachment.id : undefined,
      // A working file is owned by the new node and materialized from the copied revision.
      treePath: undefined,
      officeFileId: undefined,
      officeNodeId: undefined,
      nodeFileRevision: undefined,
      isExtracting: attachment.isExtracting ? false : attachment.isExtracting,
    })),
    excludedAttachmentIds: (data.excludedAttachmentIds ?? []).map(remapAttachment),
    includedAttachmentIds: (data.includedAttachmentIds ?? []).map(remapAttachment),
    digestOf: data.digestOf ? remapAttachment(data.digestOf) : undefined,
    anchor: data.anchor?.attId ? { ...data.anchor, attId: remapAttachment(data.anchor.attId) } : data.anchor,
    highlights: (data.highlights ?? []).map(highlight => ({
      ...highlight,
      id: highlightIds.get(highlight.id)!,
      ...(highlight.attachmentId && { attachmentId: remapAttachment(highlight.attachmentId) }),
    })),
    isEditing: false,
    isEditingResponse: false,
    isLoading: false,
  };
  Reflect.deleteProperty(copy, 'canvasGroupId');
  Reflect.deleteProperty(copy, 'previousCanvasGroupId');
  // Copy only the published Q&A. The source discussion belongs to the original.
  delete copy.sideDiscussion;
  return copy;
}

export function copyNodeData(data: ThoughtNode['data'], edgeIds: ReadonlyMap<string, string>) {
  return copiedNodeData(data, copiedAttachmentIds(data), copiedHighlightIds(data), edgeIds);
}

/** Assign independent identities to a graph fragment and remap internal references.
 * A caller may already have substituted ordinary nodes for some endpoints. */
export function copyNodeGroup(
  originals: ThoughtNode[], edges: ThoughtEdge[],
  { dx = 0, dy = 0, selected = false, replacements }: {
    dx?: number; dy?: number; selected?: boolean; replacements?: ReadonlyMap<string, string>;
  } = {},
) {
  const idMap = new Map(replacements);
  for (const node of originals) idMap.set(node.id, generateId());
  // Older duplicated nodes may share attachment ids. Resolve local marks against their own node first.
  const attachmentIds = new Map(originals.map(node => [node.id, copiedAttachmentIds(node.data)]));
  const selectionAttachments = new Map([...attachmentIds.values()].flatMap(ids => [...ids]));
  const highlightIds = new Map(originals.map(node => [node.id, copiedHighlightIds(node.data)]));
  const edgeIds = new Map(edges.map(edge => [edge.id, `edge-${generateId()}`]));

  const copies: ThoughtNode[] = originals.map((n) => ({
    ...n,
    id: idMap.get(n.id)!,
    position: { x: n.position.x + dx, y: n.position.y + dy },
    selected,
    dragging: false,
    resizing: false,
    data: {
      ...copiedNodeData(n.data, attachmentIds.get(n.id)!, highlightIds.get(n.id)!, edgeIds, selectionAttachments),
      ...(n.data.graphReferenceIds && { graphReferenceIds: n.data.graphReferenceIds.flatMap(id => idMap.get(id) ?? []) }),
      ...(n.data.graphReferenceVersions && { graphReferenceVersions: n.data.graphReferenceVersions.map(
        ids => ids.flatMap(id => idMap.get(id) ?? [])) }),
    },
  }));

  const innerEdges = edges.map(e => {
    const remapHandle = (handle: string) => replacements?.has(e.source)
      ? handle : remapOverviewRulerHandle(handle, attachmentIds.get(e.source)!, highlightIds.get(e.source)!);
    return {
      ...e,
      id: edgeIds.get(e.id)!,
      source: idMap.get(e.source)!,
      target: idMap.get(e.target)!,
      selected: false,
      sourceHandle: e.sourceHandle && remapHandle(e.sourceHandle),
      data: e.data && {
        ...e.data,
        ...(e.data.chapterHandle && { chapterHandle: remapHandle(e.data.chapterHandle) }),
        ...(e.data.highlightHandle && { highlightHandle: remapHandle(e.data.highlightHandle) }),
      },
    };
  });
  return { nodes: copies, edges: innerEdges };
}
