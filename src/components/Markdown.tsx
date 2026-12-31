import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import type { Schema } from 'hast-util-sanitize';
import type { Element, ElementContent } from 'hast';
import type { PluggableList } from 'unified';
import { Check, Code2, ClipboardCopy, FileImage, Workflow } from 'lucide-react';
import { rehypeUserHighlights } from '../lib/rehype-user-highlights';
import { rehypeWebCitations } from '../lib/rehype-web-citations';
import { activeWebReferences } from '../lib/web-references';
import { answerAssets, answerFigure, rasterData, readableChatText } from '../lib/answer-assets';
import { isActivityImageUrl } from '../../runtime/chat-media.mjs';
import { useT, fmt } from '../i18n';
import { localPathOf, basenameOf } from '../lib/local-path';
import { foldToolCalls } from '../lib/tool-markup';
import { rehypeSourcePositions, type SourceChange } from '../lib/markdown-source-map';
import { normalizeMath } from '../lib/markdown-math';
import { renderMarkdownDiagram } from '../lib/markdown-diagram';
import { useAppearance } from '../lib/appearance';
import { localFileHref, rehypeLocalFiles, safeMarkdownUrl } from '../lib/local-target';
import { ConversationLink } from './ConversationLink';
import { AttachmentButton, AttachmentImage } from './AttachmentMenu';
import { ImageDialog } from './QuestionAttachmentDialog';
import { ChatHtmlBlock } from './ChatHtmlBlock';
import { remarkFileCitations } from '../lib/remark-file-citations';
import { remarkSourceListNumbers } from '../lib/remark-source-list-numbers';
import { rehypeQuestionLines } from '../lib/rehype-question-lines';
import { remarkRulerHeadings, rulerHeadingAttributes } from '../lib/ruler-heading-navigation';
import { activeCodexVisuals, isCodexVisualAnswer, parseCodexVisuals } from '../lib/codex-visuals';
import type { AnswerAssets, Highlight, Reference, ThoughtData } from '../types';
import { CodexVisual } from './CodexVisual';

const REMARK_PLUGINS = [remarkGfm, remarkMath, remarkRulerHeadings, remarkFileCitations];
const QUESTION_REMARK_PLUGINS = [...REMARK_PLUGINS, remarkSourceListNumbers];

// Raw HTML in an answer is kept for what it is used for (details, sub/sup,
// kbd, mark, tables, line breaks) and stripped of what can run or embed:
// iframe, object, embed, script, style, link, meta, base, form. An answer is
// untrusted text (a shared graph, an imported project, a model quoting a
// page), and a srcdoc iframe runs with this origin's storage and bridges.
// The sanitizer sits after rehype-raw and before highlight and KaTeX, so
// their own markup (hljs spans, KaTeX styles) is never touched.
const SANITIZE_SCHEMA: Schema = {
  ...defaultSchema,
  // footnote ids already carry mdast's own user-content- prefix; a second one would break their links
  clobberPrefix: '',
  tagNames: [...(defaultSchema.tagNames ?? []), 'mark'],
  attributes: {
    ...defaultSchema.attributes,
    ...rulerHeadingAttributes,
    // remark-math marks its code as language-math plus math-inline / math-display; KaTeX reads all three
    code: [['className', /^language-./, 'math-inline', 'math-display']],
    // User highlights injected by this renderer.
    mark: [['className', 'highlight-mark', 'cite-chip'], 'dataNodeCite'],
  },
};

// Allow an inline raster only as the src of an image. In particular, do
// not broaden link protocols or accept a data URI for an SVG or document.
const CHAT_SCHEMA: Schema = {
  ...SANITIZE_SCHEMA,
  protocols: { ...defaultSchema.protocols, src: [...(defaultSchema.protocols?.src ?? []), 'data'] },
  attributes: { ...SANITIZE_SCHEMA.attributes, source: [] },
};
function chatUrl(url: string, key: string, node: Element) {
  if (key === 'src' && node.tagName === 'img' && isActivityImageUrl(url) && rasterData(url)) return url;
  return safeMarkdownUrl(url);
}

// Code blocks get a hover copy button (no toast: too frequent an action —
// the icon flashes a check instead).
function CodePre(props: React.HTMLAttributes<HTMLPreElement>) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const t = useT();
  return (
    <div className="relative" data-action-scope>
      <pre {...props} data-cursor="text" ref={ref} />
      <button
        onClick={(e) => {
          e.stopPropagation();
          void navigator.clipboard.writeText(ref.current?.innerText ?? '');
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        }}
        aria-label={t('common.copyCode')} data-reveal-action
        className="absolute top-1.5 right-1.5 w-6 h-6 rounded-control bg-card border border-line text-ink-faint hover:text-accent flex items-center justify-center transition-colors nodrag nopan"
      >
        {copied ? <Check size={12} strokeWidth={2} className="text-success" /> : <ClipboardCopy size={12} strokeWidth={1.75} />}
      </button>
    </div>
  );
}

// A ```mermaid block is drawn where there is room to read it (panel,
// reader, viewer). A canvas card draws a fixed-height stand-in instead:
// the card's height is what layout spaced the nodes below by, and a
// diagram arriving after the first paint would grow the card into them.
type DiagramMode = 'render' | 'placeholder' | 'deferred';
const DiagramContext = createContext<DiagramMode>('render');
const ChatSource = createContext<string | null | undefined>(undefined);
const EmbeddedOnly = createContext(false);
const InsideLink = createContext(false);

const textOf = (n: ElementContent): string => (n.type === 'text' ? n.value : 'children' in n ? n.children.map(textOf).join('') : '');

function codeSource(pre: Element | undefined, language: string): string | null {
  const code = pre?.children.find((c): c is Element => c.type === 'element' && c.tagName === 'code');
  const cls = code?.properties?.className;
  if (!code || !Array.isArray(cls) || !cls.includes('language-' + language)) return null;
  return textOf(code);
}

function MermaidBlock({ code, source, sourceBounds }: { code: string; source: ReactNode; sourceBounds?: string }) {
  const t = useT();
  const theme = useAppearance((s) => s.resolved);
  const [svg, setSvg] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  useEffect(() => {
    let live = true;
    // a streaming answer re-renders on every chunk: draw once the text settles;
    // until it parses (a half-written block), the source shows
    const timer = setTimeout(() => {
      void renderMarkdownDiagram(code, theme === 'dark')
        .then(result => { if (live) setSvg(result ?? null); })
        .catch(() => { if (live) setSvg(null); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [code, theme]);
  const toggleLabel = t(showSource ? 'md.diagramView' : 'md.diagramSource');
  const toggle = svg && (
    <button
      onClick={(e) => { e.stopPropagation(); setShowSource((v) => !v); }}
      aria-label={toggleLabel}
      className={`absolute top-1.5 ${showSource ? 'right-9' : 'right-1.5'} w-6 h-6 rounded-control bg-card border border-line text-ink-faint hover:text-accent flex items-center justify-center transition-colors nodrag nopan`}
      data-diagram-toggle data-reveal-action
    >
      {showSource ? <Workflow size={12} strokeWidth={1.75} /> : <Code2 size={12} strokeWidth={1.75} />}
    </button>
  );
  return (
    <div className="relative" data-action-scope data-md-source={sourceBounds}>
      {svg && !showSource
        ? <div className="my-2 overflow-x-auto flex justify-center [&_svg]:max-w-full [&_svg]:h-auto" data-type-surface="native-document" data-diagram dangerouslySetInnerHTML={{ __html: svg }} />
        : source}
      {toggle}
    </div>
  );
}

function DiagramPlaceholder({ sourceBounds, pending = false }: { sourceBounds?: string; pending?: boolean }) {
  const t = useT();
  return (
    <div className="h-12 my-2 flex items-center justify-center gap-1.5 rounded-content border border-dashed border-line text-control text-ink-faint select-none" data-diagram-placeholder data-md-source={sourceBounds}>
      <Workflow size={13} strokeWidth={1.75} /> {t(pending ? 'md.diagramPending' : 'md.diagramPlaceholder')}
    </div>
  );
}

function sourceBounds(node?: Element) {
  const bounds = node?.properties.dataMdSource;
  return typeof bounds === 'string' ? bounds : undefined;
}

function Pre({ node, ...props }: React.HTMLAttributes<HTMLPreElement> & ExtraProps) {
  const mode = useContext(DiagramContext);
  const stream = useContext(ChatSource);
  const html = stream !== undefined ? codeSource(node, 'html') ?? codeSource(node, 'htm') : null;
  if (html !== null) {
    // A Markdown parser also returns a code node before the closing fence
    // arrives. Only mount the frame once the complete block is available.
    const block = stream?.slice(node?.position?.start.offset, node?.position?.end.offset);
    const fence = block && /^(`{3,}|~{3,})/.exec(block)?.[1];
    const close = block && /\n {0,3}(`{3,}|~{3,})[ \t\r\n]*$/.exec(block)?.[1];
    const pending = !!fence && !close?.startsWith(fence);
    return <ChatHtmlBlock code={html} pending={pending} source={<CodePre {...props} />} sourceBounds={sourceBounds(node)} />;
  }
  const code = codeSource(node, 'mermaid');
  if (code === null) return <CodePre {...props} />;
  return mode !== 'render' ? <DiagramPlaceholder sourceBounds={sourceBounds(node)} pending={mode === 'deferred'} />
    : <MermaidBlock code={code} source={<CodePre {...props} />} sourceBounds={sourceBounds(node)} />;
}

// Wide tables scroll inside their own container instead of blowing the card
function Table(props: React.HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="overflow-x-auto">
      <table {...props} data-cursor="text" />
    </div>
  );
}

// Links leave the card, never the app. A web URL opens a new tab (the
// desktop shell hands it to the system browser); a LOCAL path — a file
// or folder the agent named — opens on this machine and never becomes a
// web address. Either way the click does not reach the canvas as a node
// selection.
// The writer's working directory, when the text came from a session: a
// relative path in it resolves against this, not against the app.
const BaseContext = createContext<string | undefined>(undefined);
const AnswerAssetsContext = createContext<AnswerAssets | undefined>(undefined);

function Anchor({ node, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & ExtraProps) {
  return <InsideLink.Provider value><ConversationLink {...props} base={useContext(BaseContext)} labelText={props.title && node ? textOf(node).trim() : undefined} /></InsideLink.Provider>;
}

// An image the agent produced shows inline, read from disk through the
// shell; where there is no disk (the browser) a chip names the file.
function LocalImage({ path, alt, title }: { path: string; alt?: string; title?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  // no shell, no disk: the chip is final from the first paint
  const [failed, setFailed] = useState(() => !window.desktopLocal);
  useEffect(() => {
    const bridge = window.desktopLocal;
    if (!bridge) return;
    let live = true;
    void bridge.image(path).then((d) => { if (!live) return; if (d) setSrc(d); else setFailed(true); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [path]);
  if (src) {
    return <ConversationLink href={localFileHref({ path })} title={title}>
      <AttachmentImage file={{ name: basenameOf(path), imageUrl: src }} tabIndex={-1} src={src} alt={alt ?? basenameOf(path)} data-cursor="zoom-in" className="nopan" />
    </ConversationLink>;
  }
  return (
    <ConversationLink href={localFileHref({ path })} title={title} labelText={basenameOf(path)}
      data-cursor="action" className={`inline-flex items-center gap-1 text-control border border-line rounded-tag px-1.5 py-0.5 font-mono nopan ${failed ? 'text-ink-faint' : 'text-ink-muted'}`}
      data-local-image={path}
    >
      <FileImage size={14} strokeWidth={1.75} aria-hidden="true" /> {basenameOf(path)}
    </ConversationLink>
  );
}

function Img({ title, node, ...props }: React.ImgHTMLAttributes<HTMLImageElement> & ExtraProps) {
  const base = useContext(BaseContext);
  const assets = useContext(AnswerAssetsContext);
  const figure = useMemo(() => answerFigure(props.src, assets), [props.src, assets]);
  const embeddedOnly = useContext(EmbeddedOnly);
  const linked = useContext(InsideLink);
  const chat = useContext(ChatSource) !== undefined;
  const t = useT();
  const [failed, setFailed] = useState<string>();
  const [opened, setOpened] = useState<string>();
  const src = figure === undefined ? props.src : figure;
  const inline = src && isActivityImageUrl(src);
  const name = props.alt || title || t('md.image');
  if (!src || src === failed || (embeddedOnly && !inline)) return <>{props.alt || t('attach.imageUnavailable')}</>;
  const local = !inline && localPathOf(src, base);
  if (local && !linked) return <LocalImage key={local} path={local} alt={props.alt} title={title} />;
  if (linked || !chat) return <AttachmentImage {...props} src={src} data-cursor="native" data-tooltip={title} referrerPolicy="no-referrer" />;
  const file = inline ? { name, imageUrl: src } : undefined;
  return <>
    <AttachmentButton type="button" file={file} inlineImage aria-haspopup="dialog" data-cursor="zoom-in" data-md-source={sourceBounds(node)} className="max-w-full align-middle nodrag nopan"
      aria-label={name} data-tooltip={title} onClick={event => { event.stopPropagation(); setOpened(src); }}>
      <img {...props} src={src} alt={props.alt || name} data-cursor="inherit" referrerPolicy="no-referrer"
        className="max-w-full h-auto" onError={() => setFailed(src)} onContextMenu={inline ? undefined : event => event.stopPropagation()} />
    </AttachmentButton>
    {opened === src && <ImageDialog name={name} imageUrl={src} onClose={() => setOpened(undefined)} />}
  </>;
}

type Visuals = ReturnType<typeof activeCodexVisuals> | 'pending';
type VisualBlock = { path: string; title?: string; html?: string; pending?: boolean };
const VisualBlocks = createContext<ReadonlyMap<number, VisualBlock> | undefined>(undefined);

// Retain a single Markdown tree so links, footnotes, and highlights can span
// a preview. Positions bind only recognized references to their answer's files.
function prepareVisualBlocks(source: string, visuals: Visuals | undefined, changes: SourceChange[]) {
  const refs = visuals && parseCodexVisuals(source);
  if (!refs?.length) return { text: source, blocks: undefined };
  const blocks = new Map<number, VisualBlock>();
  let text = '';
  let end = 0;
  for (const ref of refs) {
    text += source.slice(end, ref.start) + '\n\n';
    const pending = visuals === 'pending';
    const snapshot = pending ? undefined : visuals?.find(item => item?.path === ref.path && typeof item.html === 'string' && item.html);
    blocks.set(text.length, { ...ref, html: snapshot?.html, pending });
    text += '\uFFFC\n\n';
    changes.push({ from: ref.start, to: ref.end, length: 5 });
    end = ref.end;
  }
  return { text: text + source.slice(end), blocks };
}

function Paragraph({ node, children, ...props }: React.HTMLAttributes<HTMLParagraphElement> & ExtraProps) {
  const blocks = useContext(VisualBlocks);
  const block = blocks?.get(node?.position?.start.offset ?? -1);
  return block ? <CodexVisual {...block} sourceBounds={sourceBounds(node)} /> : <p {...props} data-cursor="text">{children}</p>;
}

const COMPONENTS = { pre: Pre, table: Table, a: Anchor, img: Img };
const VISUAL_COMPONENTS = { ...COMPONENTS, p: Paragraph };

// Standard markdown rendering (GFM + math + syntax highlighting).
// memo: the unified parse + KaTeX layout is the most expensive render on a
// card, and cards re-render far more often than their text changes (every
// streamed chunk anywhere re-renders every card). Same string → skip.
export const Markdown = memo(function Markdown({ children, base, diagrams = 'render', highlights, preserveQuestionLayout, preserveLineBreaks, visuals, references, image, chat = preserveQuestionLayout, embeddedOnly }: {
  image?: typeof Img;
  chat?: boolean;
  embeddedOnly?: boolean;
  preserveLineBreaks?: boolean;
  children: string; base?: string; diagrams?: DiagramMode; highlights?: Highlight[]; preserveQuestionLayout?: boolean; visuals?: Visuals; references?: Reference[];
}) {
  const t = useT();
  const prepared = useMemo(() => {
    const passes: SourceChange[][] = [];
    const record = (changes: SourceChange[]) => passes.push(changes);
    // Keep a leading document stable if a later delta appends Markdown,
    // citations or figures. Preserve the original offsets of that tail.
    const documentStart = chat && /^\s*(?:<!doctype\s+html\b|<html[\s>])/i.test(children);
    const close = documentStart && /<\/html\s*>/i.exec(children);
    const document = documentStart ? children.slice(0, close ? close.index + close[0].length : undefined) : '';
    if (document) record([{ from: 0, to: document.length, length: 0 }]);
    const source = chat ? readableChatText(children.slice(document.length)) : children;
    const text = foldToolCalls(normalizeMath(source, record), names => `\n\n> ⚙ ${fmt(t('md.toolCallFolded'), { names: names.map((n) => `\`${n}\``).join(', ') || '?' })}\n\n`, record);
    const visualsChanged: SourceChange[] = [];
    const prepared = prepareVisualBlocks(text, visuals, visualsChanged);
    if (visualsChanged.length) record(visualsChanged);
    return { ...prepared, passes, document, closed: !!close };
  }, [children, t, visuals, chat]);
  // Notes share authored line spacing, but only questions override Markdown list numbering.
  const keepLines = (preserveQuestionLayout || preserveLineBreaks) && /[\r\n]/.test(prepared.text);
  const plugins = useMemo<PluggableList>(() => {
    const list: PluggableList = [rehypeRaw, rehypeLocalFiles, [rehypeSanitize, chat ? CHAT_SCHEMA : SANITIZE_SCHEMA], [rehypeSourcePositions, prepared.passes]];
    if (keepLines) list.push(rehypeQuestionLines);
    if (references?.length) list.push([rehypeWebCitations, references]);
    list.push(rehypeHighlight, rehypeKatex);
    if (highlights?.length) list.push([rehypeUserHighlights, highlights]);
    return list;
  }, [highlights, references, prepared.passes, keepLines, chat]);
  const streaming = diagrams === 'deferred';
  const doc = prepared.document;
  return (
    <ChatSource.Provider value={chat ? (streaming ? prepared.text : null) : undefined}>
      {doc && <ChatHtmlBlock code={doc} pending={streaming && !prepared.closed}
        source={<CodePre><code className="language-html">{doc}</code></CodePre>} sourceBounds={'0 ' + doc.length} />}
      <EmbeddedOnly.Provider value={!!embeddedOnly}>
        <BaseContext.Provider value={base}>
          <DiagramContext.Provider value={diagrams}>
            <VisualBlocks.Provider value={prepared.blocks}>
              <ReactMarkdown remarkPlugins={preserveQuestionLayout ? QUESTION_REMARK_PLUGINS : REMARK_PLUGINS} rehypePlugins={plugins}
                components={image ? { ...COMPONENTS, img: image } : prepared.blocks ? VISUAL_COMPONENTS : COMPONENTS} urlTransform={chat ? chatUrl : safeMarkdownUrl}>
                {prepared.text}
              </ReactMarkdown>
            </VisualBlocks.Provider>
          </DiagramContext.Provider>
        </BaseContext.Provider>
      </EmbeddedOnly.Provider>
    </ChatSource.Provider>
  );
});

// Preserve passage identity for cross-view highlighting when callers rebuild the list.
export const HighlightedMarkdown = memo(function HighlightedMarkdown({ content, ...props }: HMProps) {
  return <Markdown {...props}>{content}</Markdown>;
}, areMarkPropsEqual);

type HMProps = { content: string; highlights: Highlight[]; diagrams?: DiagramMode; base?: string; visuals?: Visuals; references?: Reference[]; preserveLineBreaks?: boolean };
function areMarkPropsEqual(prev: HMProps, next: HMProps): boolean {
  if (prev.content !== next.content || prev.diagrams !== next.diagrams || prev.base !== next.base || prev.visuals !== next.visuals
    || prev.references !== next.references || prev.preserveLineBreaks !== next.preserveLineBreaks) return false;
  return prev.highlights.length === next.highlights.length && prev.highlights.every((mark, i) =>
    mark.id === next.highlights[i].id && mark.text === next.highlights[i].text && mark.codeBlock === next.highlights[i].codeBlock);
}

// A standalone turn has no node version to borrow citations, files or visuals from.
type AnswerSource = { data: ThoughtData; text?: string; streaming?: never; figures?: never }
  | { data?: never; text: string; streaming?: boolean; figures?: AnswerAssets['figures'] };

/** Keep the complete Markdown source in every phase. Only asynchronous
 * diagram drawing waits for the end of the stream. */
export function AnswerMarkdown({ data, text, streaming, highlights, diagrams, figures, embeddedOnly, preserveLineBreaks }: AnswerSource & {
  highlights?: Highlight[]; diagrams?: DiagramMode; embeddedOnly?: boolean; preserveLineBreaks?: boolean;
}) {
  const loading = data ? data.isLoading : streaming;
  const inserted = !data || loading ? undefined : data.insertedAnswers?.[data.responseIndex];
  const images = data ? answerAssets(data)?.figures : figures;
  const assets = useMemo(() => images && { figures: images }, [images]);
  const base = inserted ? inserted.assets?.linkBase : data?.agentSession?.cwd ?? data?.importSource?.cwd;
  // The host captures the recorded answer before settling this version.
  // A previous version may reference a different snapshot at the same path.
  const visuals = data && isCodexVisualAnswer(data) ? (loading ? 'pending' : activeCodexVisuals(data)) : undefined;
  const references = data && activeWebReferences(data);
  const diagramMode = loading ? 'deferred' : diagrams;
  // Keep the same subtree (and horizontal code scroll) across the first and last mark.
  const body = <Markdown chat embeddedOnly={embeddedOnly} preserveLineBreaks={preserveLineBreaks} base={base} diagrams={diagramMode} highlights={highlights?.length ? highlights : undefined}
    visuals={visuals} references={references}>{data ? text ?? data.response : text}</Markdown>;
  return <AnswerAssetsContext.Provider value={assets}>{body}</AnswerAssetsContext.Provider>;
}
