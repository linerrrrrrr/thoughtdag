import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowDownToLine, Check, ChevronDown, ChevronRight, Link2Off, Minus, X } from 'lucide-react';
import { fileIconFor, nodeKindIcons } from '../lib/content-icons';
import { canvasNodeKind } from '../lib/canvas-search';
import { useStore } from '../store';
import { fmt, useT } from '../i18n';
import { useConnectionLayoutPreferences } from '../lib/connection-layout-preferences';
import { useContextInspection } from '../lib/context-inspection';
import { getNodeNameSource } from '../lib/node-display-name';
import { changedInputFiles, inputGraph, referencedHeading } from '../lib/node-input-sources';
import { chapterReferenceHandle, inheritedAttachments, isBidirectionalEdge, isSingleNodeReference } from '../lib/graph';
import { isContentKind } from '../lib/content';
import { useUiStore } from '../lib/ui-store';
import { isFileMaterial } from '../lib/node-files';
import { attachmentOpenSurface } from '../lib/attachment-open-target';
import { nodeAttachmentSource, openAttachment } from '../lib/open-attachment';
import { isViewerMode } from '../lib/viewer';
import type { Attachment, ThoughtEdge, ThoughtNode } from '../types';
import './NodeInputRegion.css';
import NodeContextSources from './NodeContextSources';
import { AttachmentButton } from './AttachmentMenu';

type SourceKind = 'conversation' | 'material' | 'local' | 'inherited';
interface SourceRow {
  kind: SourceKind;
  owner: ThoughtNode;
  edge?: ThoughtEdge;
  attachment?: Attachment;
  ancestorExcluded?: boolean;
}

function SourceGroup({ label, count, compact, children }: {
  label: string; count: number; compact: boolean; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const heading = <><span className="node-input-label" data-tooltip={label} data-tooltip-overflow>{label}</span><span className="input-source-count">{count}</span></>;
  if (compact || !count) return <div className="input-source-heading">{heading}</div>;
  return <section className="input-source-group">
    <button type="button" className="input-source-toggle input-source-heading" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{heading}
      {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
    </button>
    {expanded && <ul className="input-source-list">{children}</ul>}
  </section>;
}

function endTrace(nodeId: string, edgeId?: string) {
  const state = useContextInspection.getState();
  if (state.inline && state.targetId === nodeId && (!edgeId || state.activeEdgeId === edgeId)) state.close();
}

/** Intake contents only. React Flow measures the separate, permanent port. */
export default function NodeInputRegion({ nodeId, compact = false, readOnly = false, snapshot }: {
  nodeId: string; compact?: boolean; readOnly?: boolean;
  snapshot?: { graph: ReturnType<typeof inputGraph>; showAttachments: boolean };
}) {
  const t = useT();
  const graph = useStore(state => snapshot?.graph ?? inputGraph(state));
  const showAttachments = useConnectionLayoutPreferences(s => snapshot?.showAttachments ?? s.settings.showAttachments);
  const editable = !isViewerMode && !readOnly;
  const sources = useMemo(() => {
    const target = graph.byId.get(nodeId);
    const turns: SourceRow[] = [], materials: SourceRow[] = [], direct = new Set<string>(), files = new Set<string>();
    if (target) {
      for (const edge of graph.incoming.get(nodeId) ?? []) {
        const owner = graph.byId.get(edge.source);
        if (!owner || owner.data.stepKind === 'frame') continue;
        const material = isContentKind(owner.data.stepKind);
        if (material && !chapterReferenceHandle(edge)) {
          direct.add(owner.id);
          if (showAttachments) {
            const attachment = owner.data.stepKind === 'file' ? owner.data.attachments?.[0] : undefined;
            materials.push({ kind: 'material', owner, edge, attachment });
            if (attachment) files.add(owner.id);
          }
        } else turns.push({ kind: material ? 'material' : 'conversation', owner, edge });
      }
      if (showAttachments) {
        for (const attachment of target.data.attachments?.filter(isFileMaterial) ?? []) materials.push({ kind: 'local', owner: target, attachment });
        for (const inherited of inheritedAttachments(nodeId, graph.nodes, graph.edges)) {
          const owner = graph.byId.get(inherited.sourceNodeId);
          if (!owner || direct.has(owner.id) || !isFileMaterial(inherited.attachment)) continue;
          materials.push({ kind: 'inherited', owner, attachment: inherited.attachment, ancestorExcluded: inherited.excludedByAncestor });
          if (owner.data.stepKind === 'file') files.add(owner.id);
        }
      }
    }
    const changed = target && !compact ? changedInputFiles(target, files, graph) : new Set<string>();
    return { target, turns, materials, changed };
  }, [graph, nodeId, compact, showAttachments]);
  useEffect(() => () => endTrace(nodeId), [nodeId]);
  if (!sources.target) return null;
  const data = sources.target.data;
  const renderRow = (row: SourceRow) => {
    const { kind, owner, attachment, edge } = row;
    const sourceName = getNodeNameSource(owner.data, t('ctx.unnamedNode'));
    const chapterHandle = edge && chapterReferenceHandle(edge);
    const heading = referencedHeading(owner, chapterHandle);
    const name = chapterHandle ? heading?.text ?? t('contextSources.missingHeading') : attachment?.name || sourceName;
    const Icon = attachment ? fileIconFor(attachment.name, attachment.type) : nodeKindIcons[canvasNodeKind(owner)];
    let origin = '';
    if (kind === 'material') origin = t(owner.data.stepKind === 'file' ? 'inputRegion.sharedFile' : 'inputRegion.material');
    if (kind === 'conversation' && edge && isSingleNodeReference(edge)) origin = t('inputRegion.reference');
    if (edge && isBidirectionalEdge(edge)) origin = t('edgeEditor.bidirectional');
    if (kind === 'local') origin = t('inputRegion.local');
    if (kind === 'inherited') origin = fmt(t('inputRegion.inherited'), { name: sourceName });
    if (chapterHandle) {
      const file = heading?.attachmentId && owner.data.attachments?.find(item => item.id === heading.attachmentId);
      origin = fmt(t('inputRegion.headingSource'), { name: file ? file.name : sourceName });
    }
    const excluded = !!attachment && (data.excludedAttachmentIds?.includes(attachment.id) ||
      (row.ancestorExcluded && !data.includedAttachmentIds?.includes(attachment.id)));
    const trace = () => { if (edge) useContextInspection.getState().trace(nodeId, edge.id); };
    const onOpen = () => {
      if (kind === 'conversation') { trace(); return; }
      if (kind === 'local' || kind === 'inherited') {
        if (!snapshot) openAttachment(nodeAttachmentSource(owner.id, nodeId), attachment);
        return;
      }
      useUiStore.getState().setReaderNodeId(owner.id, heading ? { rulerMark: heading, attachmentId: heading.attachmentId }
        : attachment ? { attachmentId: attachment.id } : undefined);
    };
    const openLabel = fmt(t(kind === 'conversation' ? 'inputRegion.trace' : 'inputRegion.open'), { name });
    const actionLabel = fmt(t(edge ? 'inputRegion.disconnect' : 'inputRegion.remove'), { name });
    const inheritedStatus = kind === 'inherited' ? t(excluded ? 'inputRegion.unused' : 'inputRegion.used') : '';
    return <li key={edge?.id ?? `${kind}-${owner.id}-${attachment?.id}`} className="input-source-row"
      data-input-source-kind={kind} data-input-source-id={owner.id} data-input-edge-id={edge?.id}
      data-input-excluded={excluded || undefined}
      onPointerEnter={trace} onPointerLeave={event => {
        if (!event.currentTarget.contains(document.activeElement)) endTrace(nodeId, edge?.id);
      }}
      onFocus={trace} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) endTrace(nodeId, edge?.id);
      }}>
      <AttachmentButton file={snapshot ? undefined : attachment} type="button" className="input-source-open" aria-label={openLabel}
        aria-haspopup={(kind === 'local' || kind === 'inherited') && attachment && attachmentOpenSurface(attachment) === 'image-dialog' ? 'dialog' : undefined}
        data-tooltip={[name, origin, inheritedStatus].filter(Boolean).join('\n')} data-tooltip-overflow onClick={onOpen}>
        <span className="input-source-icon" aria-hidden="true"><Icon size={14} strokeWidth={1.75} /></span>
        <span className="input-source-copy">
        <span className="input-source-name">{name}</span>
        {origin && <span className="input-source-origin">{origin}</span>}
        {inheritedStatus && <span className="input-source-origin">{inheritedStatus}</span>}
        </span>
      </AttachmentButton>
      {editable && kind === 'inherited' && attachment ? <button type="button" className="input-source-action"
        aria-label={t(excluded ? 'attach.titleInclude' : 'attach.titleExclude')} aria-pressed={!excluded}
        onClick={() => useStore.getState().toggleExcludeAttachment(nodeId, attachment.id, row.ancestorExcluded)}>
        {excluded ? <Minus size={14} /> : <Check size={14} />}
      </button> : editable && (edge || kind === 'local') && <button type="button" className="input-source-action"
        aria-label={actionLabel} onClick={() => {
          endTrace(nodeId);
          if (edge) useStore.getState().deleteEdges([edge.id]);
          else if (attachment) useStore.getState().removeAttachment(nodeId, attachment.id);
        }}>{edge ? <Link2Off size={14} /> : <X size={14} />}</button>}
      {sources.changed.has(owner.id) && <small className="input-source-change" data-input-file-changed>{t('inputRegion.fileChanged')}</small>}
    </li>;
  };
  const intakeLabel = t('inputRegion.intake');
  return <div className="node-input-region nodrag nopan nowheel" data-node-input-region={nodeId}
    data-input-compact={compact || undefined}
    onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
    <div className="node-input-content" data-type-surface="node-input">
      <div className="node-input-heading"><ArrowDownToLine size={14} strokeWidth={1.6} aria-hidden="true" />
        <span className="node-input-label" data-tooltip={intakeLabel} data-tooltip-overflow>{intakeLabel}</span>
        <span className="node-input-total">{sources.turns.length + sources.materials.length}</span>
        {!compact && !snapshot && <NodeContextSources nodeId={nodeId} compact />}
      </div>
      <div className="node-input-groups">
        <SourceGroup label={t('inputRegion.upstream')} count={sources.turns.length} compact={compact}>
          {!compact && sources.turns.map(renderRow)}
        </SourceGroup>
        {showAttachments && <SourceGroup label={t('inputRegion.materials')} count={sources.materials.length} compact={compact}>
          {!compact && sources.materials.map(renderRow)}
        </SourceGroup>}
      </div>
    </div>
  </div>;
}
