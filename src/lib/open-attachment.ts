import { useEffect, useLayoutEffect, useState } from 'react';
import { loadAttachmentContent } from './attachment-vault';
import type { Attachment } from '../types';
import { t } from '../i18n';
import { useProjects } from '../store/projects';
import { useStore } from '../store';
import { isFileMaterial } from './node-files';
import { isViewerMode } from './viewer';
import { toast, useUiStore } from './ui-store';
import { hasFocusPanelSpace, useFocusPanelSpace } from './use-canvas-panel-position';
import { attachmentOpenSurface, createAttachmentOpenTarget, resolveAttachmentOpenTarget,
  type AttachmentOpenSource, type AttachmentOpenTarget } from './attachment-open-target';

export function nodeAttachmentSource(ownerNodeId: string, originNodeId = ownerNodeId): AttachmentOpenSource {
  return { kind: 'node', ownerNodeId, originNodeId };
}

export function openAttachment(source: AttachmentOpenSource, attachment?: Attachment, mode: AttachmentOpenTarget['mode'] = 'read') {
  if (!attachment || !isFileMaterial(attachment) || useProjects.getState().switching) return;
  if (attachmentOpenSurface(attachment) === 'right-details' && !hasFocusPanelSpace()) {
    toast('info', t('attach.widenWindow'));
    return;
  }
  useUiStore.setState({ attachmentTarget: createAttachmentOpenTarget({
    source, attachment, mode, projectId: useProjects.getState().activeId,
  }) });
}

export function resolveOpenFile(target: AttachmentOpenTarget | null, nodes: ReturnType<typeof useStore.getState>['nodes'],
  landing: Attachment[], { activeId, switching }: Pick<ReturnType<typeof useProjects.getState>, 'activeId' | 'switching'>) {
  const find = (files: Attachment[] | undefined, id: string) => files?.find(file => file.id === id && isFileMaterial(file));
  return resolveAttachmentOpenTarget(target, {
    projectId: activeId, switching, readOnly: isViewerMode,
    hasNode: id => nodes.some(node => node.id === id),
    getNodeAttachment: (id, file) => find(nodes.find(node => node.id === id)?.data.attachments, file),
    getLandingAttachment: id => find(landing, id),
    getSnapshotAttachment: (key, nodeId, id) => {
      const store = useStore.getState();
      if (key.startsWith('queue:')) {
        const revision = key.slice('queue:'.length);
        const referenced = Object.values(store.queueEntries).some(({ state }) => state.document.ownerNodeId === nodeId
          && state.document.order.some(itemId => state.document.items[itemId].attachments.some(ref => ref.resourceRevision === revision)));
        return referenced && nodes.some(node => node.id === nodeId) ? store.queueResources[revision] : undefined;
      }
      if (key.startsWith('guide:')) return nodes.find(node => node.id === nodeId)?.data.promptGuidance
        ?.find(record => record.id === key.slice('guide:'.length))?.attachments.find(file => file.id === id);
    },
  });
}

export function discardAttachmentDraft(key: string | null) {
  if (key === null) return;
  const ui = useUiStore.getState();
  ui.setDraft('question-attachment-name:' + key, '');
  ui.setDraft('question-attachment-text:' + key, '');
}

export function useAttachmentNavigation(landing: Attachment[]) {
  const target = useUiStore(s => s.attachmentTarget);
  const nodes = useStore(s => target ? s.nodes : null);
  useStore(s => target?.source.kind === 'snapshot' ? s.queueEntries : null);
  const activeId = useProjects(s => s.activeId);
  const switching = useProjects(s => s.switching);
  const fits = useFocusPanelSpace();
  const resolved = nodes && resolveOpenFile(target, nodes, landing, { activeId, switching });
  const visible = resolved?.surface === 'right-details' && !fits ? null : resolved;
  const invalid = !!target && !visible;
  useLayoutEffect(() => {
    if (invalid && useUiStore.getState().attachmentTarget === target) useUiStore.setState({ attachmentTarget: null });
  }, [target, invalid]);
  return { target, resolved: visible };
}

/** Vault results belong to the file revision requested by this view. */
export function useAttachmentContent(attachment: Attachment) {
  const [loaded, setLoaded] = useState<{ file: Attachment; content: string }>();
  useEffect(() => {
    if (!attachment.contentInVault) return;
    let current = true;
    const done = (content: string) => { if (current) setLoaded({ file: attachment, content }); };
    void loadAttachmentContent(attachment).then(done, () => done(''));
    return () => { current = false; };
  }, [attachment]);
  return attachment.contentInVault ? (loaded?.file === attachment ? loaded.content : undefined) : attachment.content;
}
