import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useRef, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, Clock3, Paperclip, Network, LocateFixed, X } from 'lucide-react';
import { fileIconFor, nodeKindIcons } from '../../lib/content-icons';
import { isFileMaterial } from '../../lib/node-files';
import { nodeAttachmentSource, openAttachment } from '../../lib/open-attachment';
import { attachmentOpenSurface } from '../../lib/attachment-open-target';
import type { Attachment } from '../../types';
import { AttachmentButton } from '../AttachmentMenu';
import { useStore } from '../../store';
import { useUiStore } from '../../lib/ui-store';
import { useT, fmt } from '../../i18n';
import { overviewEntryExcerpt } from '../../lib/overview-entry-name';
import './OverviewDialog.css';

// Every material on the canvas, in one place — the sibling of the
// highlights overview. Attachments wherever they live (thought nodes and
// file nodes alike) plus Markdown and link materials, two lenses (by time /
// by node), each row pinpointing its node and opening straight into the
// reader when there is something to read.

interface Entry {
  key: string;
  name: string;
  icon: 'pdf' | 'img' | 'txt' | 'markdown' | 'link';
  mime?: string;
  sizeKB?: number;
  at?: string;
  nodeId: string;
  nodeTitle: string;
  attachment?: Attachment;
  showGroup?: boolean;
}

export default function MaterialsOverviewModal({ onLocate }: { onLocate: (nodeId: string) => void }) {
  const open = useUiStore((s) => s.materialsOverviewOpen);
  const setOpen = useUiStore((s) => s.setMaterialsOverviewOpen);
  const nodes = useStore((s) => s.nodes);
  const t = useT();
  const [sort, setSort] = useState<'time' | 'node'>('time');

  const entries = useMemo<Entry[]>(() => {
    // closed: skip the walk, which reruns on every nodes change (a session
    // import streams hundreds of them)
    if (!open) return [];
    const out: Entry[] = [];
    for (const n of nodes) {
      const kind = n.data.stepKind;
      if (kind === 'markdown' || kind === 'link') {
        const title = kind === 'link'
          ? (n.data.linkTitle || n.data.linkUrl || '—')
          : (n.data.question.split('\n')[0].replace(/^#+\s*/, '').slice(0, 60) || '—');
        out.push({ key: n.id, name: title, icon: kind, at: n.data.createdAt, nodeId: n.id, nodeTitle: title });
        continue;
      }
      const holder = n.data.question.slice(0, 200).replace(/\s+/g, ' ').trim().slice(0, 60) || (kind === 'file' ? t('glyph.file') : '—');
      for (const a of n.data.attachments?.filter(isFileMaterial) ?? []) {
        const icon = a.type === 'application/pdf' ? 'pdf' : attachmentOpenSurface(a) === 'image-dialog' ? 'img' : 'txt';
        out.push({
          key: JSON.stringify([n.id, a.id]), attachment: a, name: a.name, icon, mime: a.type,
          sizeKB: a.size / 1024, at: a.addedAt,
          nodeId: n.id, nodeTitle: holder,
        });
      }
    }
    const sorted = sort === 'time'
      ? [...out].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
      : out;
    return sorted.map((e, i) => ({ ...e, showGroup: sort === 'node' && (i === 0 || sorted[i - 1].nodeId !== e.nodeId) }));
  }, [open, nodes, sort, t]);

  const layerRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open, refs: [layerRef], onDismiss: () => setOpen(false), modal: true });

  if (!open) return null;

  const close = () => setOpen(false);
  const openReader = ({ nodeId, attachment }: Entry) => {
    close();
    if (attachment) openAttachment(nodeAttachmentSource(nodeId), attachment);
    else useUiStore.getState().setReaderNodeId(nodeId);
  };

  const chip = 'shrink-0 text-control font-mono text-accent bg-accent/10 hover:bg-accent/20 rounded-tag px-1.5 py-0.5 transition-colors';
  const sortBtn = (v: 'time' | 'node', label: string) => (
    <button
      onClick={() => setSort(v)}
      aria-label={label} aria-pressed={sort === v}
      className={`overview-dialog-sort text-control px-2.5 py-1 rounded-tag transition-colors ${sort === v ? 'bg-accent/10 text-accent' : 'text-ink-faint hover:bg-wash'}`}
    >
      {v === 'time' ? <Clock3 size={15} aria-hidden /> : <Network size={15} aria-hidden />}
      <span>{label}</span>
    </button>
  );

  return createPortal((
    <div data-materials-overview-dialog data-type-surface="portal" className="fixed inset-0 z-[60] bg-ink/30 flex items-center justify-center p-6">
      <div ref={layerRef} role="dialog" aria-modal="true" aria-label={t('matov.title')} tabIndex={-1} className="overview-dialog bg-card rounded-panel shadow-lg border border-line max-h-[calc(80*var(--ui-vh))] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="overview-dialog-heading px-5 py-3 border-b border-line shrink-0">
          <div className="overview-dialog-title">
            <Paperclip size={15} strokeWidth={1.75} className="shrink-0 text-material-file-ink" />
            <span className="text-section font-semibold text-ink" data-tooltip={t('matov.title')} data-tooltip-overflow>{t('matov.title')}</span>
            <span className="text-meta text-ink-faint">{fmt(t('matov.count'), { n: entries.length })}</span>
          </div>
          <div className="overview-dialog-controls">
            {sortBtn('time', t('hlov.byTime'))}
            {sortBtn('node', t('hlov.byNode'))}
          </div>
          <button onClick={close} aria-label={fmt(t('common.closeNamed'), { name: t('matov.title') })} className="text-ink-faint hover:text-ink w-7 h-7 rounded-control hover:bg-wash flex items-center justify-center transition-colors ml-1">
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>

        <div role="list" aria-label={t('matov.records')} className="flex-1 min-h-0 overflow-y-auto px-5 py-3">
          {entries.length === 0 && <p className="text-control text-ink-faint italic py-2">{t('matov.empty')}</p>}
          {entries.map((e, i) => {
            const entry = fmt(t('matov.record'),{n:i + 1,name:overviewEntryExcerpt(e.name)});
            const locate = fmt(t('overview.locateRecord'),{entry});
            const Icon = e.icon === 'markdown' || e.icon === 'link' ? nodeKindIcons[e.icon] : fileIconFor(e.name, e.mime);
            return (
              <div key={e.key}>
                {e.showGroup && (
                  <div className="text-control text-ink-faint font-medium mt-3 mb-1 first:mt-0 truncate" data-tooltip={e.nodeTitle} data-tooltip-overflow>{e.nodeTitle}</div>
                )}
                <div role="listitem" aria-label={entry} className="group flex items-center gap-2.5 py-1.5 border-b border-line/50 last:border-0">
                  <AttachmentButton file={e.attachment} type="button" className="flex items-center gap-2.5 min-w-0 flex-1 text-left rounded-control hover:bg-wash"
                    onClick={() => openReader(e)} aria-label={fmt(t('matov.readRecord'), { entry })}
                    aria-haspopup={e.icon === 'img' ? 'dialog' : undefined} data-overview-file={e.attachment?.id}>
                    <span className={`w-7 h-7 rounded-tag flex items-center justify-center shrink-0 ${
                      e.icon === 'markdown' ? 'bg-material-markdown text-material-markdown-ink' : e.icon === 'link' ? 'bg-info-wash text-info' : 'bg-wash text-ink-muted'
                    }`}>
                      <Icon size={14} strokeWidth={1.75} />
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-control text-ink truncate" data-tooltip={e.name} data-tooltip-overflow>{e.name}</span>
                      <span className="block text-meta text-ink-faint">
                        {e.sizeKB != null ? `${e.sizeKB.toFixed(1)} KB` : t(`matov.kind.${e.icon}` as Parameters<typeof t>[0])}
                        {e.at ? ` · ${e.at.slice(0, 10)}` : ''}
                      </span>
                    </span>
                    <BookOpen size={14} strokeWidth={1.75} className="shrink-0 text-ink-faint" />
                  </AttachmentButton>
                  {sort === 'time' && (
                    <button className={`${chip} max-w-[min(14em,35%)] truncate`} onClick={() => { close(); onLocate(e.nodeId); }} data-tooltip={e.nodeTitle} data-tooltip-overflow aria-label={locate}>
                      {e.nodeTitle}
                    </button>
                  )}
                  {sort === 'node' && (
                    <button className={chip} onClick={() => { close(); onLocate(e.nodeId); }} data-tooltip={t('hlov.locateTitle')} data-tooltip-icon-only aria-label={locate}>
                      <LocateFixed size={14} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  ), document.body);
}
