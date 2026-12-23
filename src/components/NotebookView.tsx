import { useEffect, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import type { Attachment } from '../types';
import { loadAttachmentContent } from '../lib/attachment-vault';
import { fence, parseNotebook, type NotebookOutput, type ParsedNotebook } from '../lib/notebook';
import { Markdown } from './Markdown';
import { AttachmentImage } from './AttachmentMenu';
import { useT } from '../i18n';

// The original view for a notebook: its cells as the author left them —
// text, code with its run number, every saved output in full and the
// figures inline. Nothing executes: HTML and widget outputs show as a line,
// SVG figures draw through <img> (scripts inside never run there). The text
// view shows what the model reads instead (lib/notebook.ts).

const outputBox = 'text-control font-mono whitespace-pre-wrap break-words max-h-[28rem] overflow-auto';

function Output({ o }: { o: NotebookOutput }) {
  const t = useT();
  if (o.kind === 'text') return <pre className={`${outputBox} border-l-2 border-line pl-3 text-ink-muted`}>{o.text.replace(/\n+$/, '')}</pre>;
  if (o.kind === 'error') return <pre className={`${outputBox} border-l-2 border-danger pl-3 text-danger`}>{o.text}</pre>;
  // figures keep a white ground: plots are drawn for paper, often transparent
  if (o.kind === 'image') return <AttachmentImage src={`data:${o.mimeType};base64,${o.data}`} alt={o.label} className="max-w-full rounded-content border border-line/60 bg-white" />;
  if (o.kind === 'vector') return <AttachmentImage src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(o.svg)}`} alt={o.label} className="max-w-full rounded-content border border-line/60 bg-white" />;
  return <p className="text-control text-ink-faint italic">{t('reader.notebookInteractive')}</p>;
}

export function NotebookView({ att }: { att: Attachment }) {
  const t = useT();
  const [nb, setNb] = useState<ParsedNotebook | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let dead = false;
    setFailed(false);
    setNb(null);
    loadAttachmentContent(att)
      .then((raw) => { if (!dead) setNb(parseNotebook(raw)); })
      .catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [att.id, att.nodeFileRevision, att.content, att.contentInVault, att.contentVaultId]);

  // no original to hand (a shared viewer, a cleared vault): the converted copy still reads
  if (failed) {
    return (
      <div className="reader-prose markdown-body text-body text-ink">
        <p role="status" className="text-ink-muted">{t('attach.originalUnreadable')}</p>
        {att.extractedText?.trim() && <Markdown>{att.extractedText}</Markdown>}
      </div>
    );
  }
  if (!nb) {
    return (
      <div className="flex items-center justify-center gap-2 h-full min-h-[200px] text-control text-ink-muted">
        <Loader2 size={16} strokeWidth={1.75} className="animate-spin text-accent" /> {t('reader.loading')}
      </div>
    );
  }
  return <NotebookCells notebook={nb} />;
}

/** The original saved cells and outputs are also the standalone reading view. */
export function NotebookCells({ notebook: nb, renderMarkdown = source => <Markdown>{source}</Markdown> }: {
  notebook: ParsedNotebook;
  renderMarkdown?: (source: string) => ReactNode;
}) {
  return (
    <div className="reader-prose space-y-6" data-notebook>
      {nb.cells.map((c, i) => (
        c.kind === 'markdown' ? (
          <div key={i} className="markdown-body text-body text-ink">{renderMarkdown(c.source)}</div>
        ) : c.kind === 'raw' ? (
          <pre key={i} className={`${outputBox} text-ink-muted`}>{c.source}</pre>
        ) : (
          <div key={i} className="grid grid-cols-[auto_minmax(0,1fr)] gap-related">
            <span className="min-w-6 pt-2.5 text-right text-meta font-mono text-ink-faint select-none">[{c.count ?? ' '}]</span>
            <div className="min-w-0 markdown-body text-body">{renderMarkdown(fence(c.source, nb.lang))}</div>
            {c.outputs.map((o, j) => (
              <div key={j} className="col-start-2 min-w-0"><Output o={o} /></div>
            ))}
          </div>
        )
      ))}
    </div>
  );
}
