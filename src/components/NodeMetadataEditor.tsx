import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Pencil } from 'lucide-react';
import { MetadataFields } from '../design-system/MetadataFields';
import type { ThoughtData } from '../types';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { nodeDraftKey } from '../lib/node-draft-key';
import { useT } from '../i18n';
import { activeSummary, isImeComposing } from '../utils';
import { getNodeNameSource } from '../lib/node-display-name';
import { generateNodeMetadata } from '../lib/node-metadata';
import { useUiStore } from '../lib/ui-store';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { isViewerMode } from '../lib/viewer';
import './ConversationSurface.css';

/** Title and summary form one explicit-save editing session, independent of the Q&A. */
export default function NodeMetadataEditor({ id, data, name, preview, overview, open, onOpenChange, variant = 'canvas' }: {
  id: string;
  data: ThoughtData;
  name: string;
  preview?: string;
  overview: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  variant?: 'canvas' | 'panel';
}) {
  const t = useT();
  const projectId = useProjects(state => state.activeId);
  const titleKey = nodeDraftKey('node-metadata-title', projectId, id);
  const summaryKey = nodeDraftKey('node-metadata-summary', projectId, id);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const adjacentPointerTarget = useRef<Element | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const revisionRef = useRef(0);
  const initialRef = useRef({ title: '', summary: '' });
  const hasDraft = useUiStore(s => s.drafts[titleKey] !== undefined || s.drafts[summaryKey] !== undefined);
  const editorId = `node-metadata-${variant}-${id}`;
  const previewText = preview?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim();

  useEffect(() => () => requestRef.current?.abort(), []);
  // A changed answer must never receive a result generated from its old version.
  useEffect(() => () => requestRef.current?.abort(), [projectId, data.question, data.response, data.responseIndex]);

  const writeTitle = (value: string) => {
    revisionRef.current++;
    setTitle(value);
    useUiStore.getState().setDraft(titleKey, value, true);
  };
  const writeSummary = (value: string) => {
    revisionRef.current++;
    setSummary(value);
    useUiStore.getState().setDraft(summaryKey, value, true);
  };
  const begin = () => {
    if (isViewerMode || data.isLoading) return;
    const drafts = useUiStore.getState().drafts;
    initialRef.current = { title: getNodeNameSource(data, ''), summary: data.displaySummary ?? activeSummary(data) ?? '' };
    setTitle(drafts[titleKey] ?? initialRef.current.title);
    setSummary(drafts[summaryKey] ?? initialRef.current.summary);
    setError('');
    onOpenChange(true);
  };
  const close = (discard = false) => {
    requestRef.current?.abort();
    requestRef.current = null;
    setBusy(false);
    setError('');
    if (discard) {
      useUiStore.getState().setDraft(titleKey, '');
      useUiStore.getState().setDraft(summaryKey, '');
    }
    onOpenChange(false);
  };
  const save = () => {
    const current = useStore.getState().nodes.find(n => n.id === id);
    if (!current || current.data.isLoading) return;
    const cleanTitle = title.replace(/\s+/g, ' ').trim();
    const cleanSummary = summary.trim();
    // Opening and saving an untouched automatic label does not pin its value.
    const displayName = cleanTitle === initialRef.current.title.replace(/\s+/g, ' ').trim()
      ? current.data.displayName : cleanTitle || undefined;
    const displaySummary = cleanSummary === initialRef.current.summary.trim()
      ? current.data.displaySummary : cleanSummary;
    if (displayName !== current.data.displayName || displaySummary !== current.data.displaySummary) {
      useStore.getState().pushHistory();
      useStore.setState(s => ({ nodes: s.nodes.map(n => n.id === id
        ? { ...n, data: { ...n.data, displayName, displaySummary } } : n) }));
      useStore.getState().pushHistory();
    }
    close(true);
  };
  const generate = async () => {
    if (busy || data.isLoading || !(data.question.trim() || data.response.trim())) return;
    const controller = new AbortController();
    requestRef.current = controller;
    const revision = revisionRef.current;
    setBusy(true);
    setError('');
    try {
      const result = await generateNodeMetadata(data.question, data.response, { model: data.model, signal: controller.signal });
      if (controller.signal.aborted || requestRef.current !== controller || useProjects.getState().activeId !== projectId) return;
      if (revisionRef.current !== revision) { setError(t('node.metadataChanged')); return; }
      writeTitle(result.title);
      writeSummary(result.summary);
    } catch {
      if (!controller.signal.aborted) setError(t('node.metadataFailed'));
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setBusy(false);
      }
    }
  };
  // Closing on pointerdown would move the next disclosure away before
  // click. Tab from Save still leaves the form even if it lands there.
  const keepEditing = (target: EventTarget | null) => target instanceof Element
    && (!!target.closest('.react-flow__resize-control, .react-flow__controls') || target === adjacentPointerTarget.current);
  const dismiss = useInlineEditDismiss({
    active: open, ref: editorRef, onOutside: () => close(), onCancel: () => close(true),
    restoreFocusRef: triggerRef,
    ignoreOutside: event => {
      const toggle = event.target instanceof Element ? event.target.closest('[data-highlight-disclosure]') : null;
      adjacentPointerTarget.current = editorRef.current?.nextElementSibling?.contains(toggle) ? toggle : null;
      return !!adjacentPointerTarget.current || keepEditing(event.target);
    },
    ignoreFocusOutside: keepEditing, dismissOnFocusOutside: true,
  });

  if (!open && overview) return (
    <div className="node-metadata-overview nodrag nopan" data-node-metadata data-type-surface="overview">
      <button ref={triggerRef} type="button" onClick={begin} disabled={isViewerMode || data.isLoading}
        className="node-summary-preview" data-tooltip={name} data-tooltip-overflow
        aria-label={t('node.metadataEdit')} aria-expanded={false} data-node-metadata-toggle>
        <span className="node-summary-heading">
          <span className="node-summary-name" data-node-name>{name}</span>
          {!isViewerMode && <Pencil size={13} className="node-summary-edit" aria-hidden="true" />}
        </span>
        {previewText && previewText !== name && (
          <span className="node-summary-body">
            <span className="node-summary-text" data-node-preview>{previewText}</span>
          </span>
        )}
      </button>
    </div>
  );

  if (isViewerMode && !open) return null;
  return (
    <div ref={editorRef} onBlur={dismiss.onBlur} onFocusCapture={() => { adjacentPointerTarget.current = null; }}
      className={`node-metadata node-metadata--${variant}${open ? ' node-metadata--editing nowheel' : ''} nodrag nopan`}
      data-node-metadata data-node-metadata-editor={open || undefined} data-disclosure-layout={open ? 'form' : undefined}
      onKeyDown={event => {
        if (open && event.target !== triggerRef.current && event.key === 'Enter'
          && (event.ctrlKey || event.metaKey) && !isImeComposing(event)) {
          event.preventDefault(); save();
        }
      }}>
      <button ref={triggerRef} type="button" onClick={() => open ? close() : begin()} disabled={!open && data.isLoading}
        className="node-metadata-toggle" data-disclosure="section" data-tooltip={t('node.metadata')} data-tooltip-overflow
        aria-expanded={open} aria-controls={open ? editorId : undefined} data-node-metadata-toggle>
        <ChevronRight data-disclosure-indicator size={12} aria-hidden />
        <span data-disclosure-label>{t('node.metadata')}</span>
        {!open && hasDraft && <span data-disclosure-meta>{t('node.metadataDraft')}</span>}
      </button>
      {open && <MetadataFields editorId={editorId} t={t} title={title} summary={summary}
        writeTitle={writeTitle} writeSummary={writeSummary} busy={busy} error={error}
        canGenerate={!data.isLoading && !!(data.question.trim() || data.response.trim())} saveDisabled={data.isLoading}
        generate={() => void generate()} cancel={() => close(true)} save={save} />}
    </div>
  );
}
