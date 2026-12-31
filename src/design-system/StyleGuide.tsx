import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AlignHorizontalJustifyStart, Check, ChevronDown, ChevronRight, Copy, Highlighter, LoaderCircle, MoreHorizontal, Pencil, RotateCcw, Settings2, Trash2, Wrench } from 'lucide-react';
import { NodeMenuIcon } from './NodeMenuIcon';

import { en } from '../i18n/en';
import { zh } from '../i18n/zh';
import { useInlineEditDismiss } from '../lib/use-inline-edit-dismiss';
import { MetadataFields } from './MetadataFields';
import { nodeShellMetrics } from '../lib/node-shell-metrics';
import { nodeTokenBarStyle } from '../lib/node-token-bar';
import { focusComposerBackground } from '../lib/editor-focus';
import { SideBranchIcon, SideCardIcon, sideChatIconProps } from '../lib/ui-icons';

type Language = 'zh' | 'en';
type CopyPair = readonly [string, string];
const wording = {
  title: ['设计规范样张', 'Design reference'],
  intro: ['用于开发核对的真实样式样本。切换主题、语言与预览宽度，比较同一语义角色在不同界面中的表现。', 'A development reference using the application’s real styles. Compare semantic roles across themes, languages, and preview widths.'],
  local: ['所有操作仅作用于当前样张；刷新后恢复，不连接模型或修改画布数据。', 'All interactions stay in this page and reset on reload. No model connection or canvas data changes.'],
  language: ['语言', 'Language'], theme: ['主题', 'Theme'], width: ['预览宽度', 'Preview width'],
  light: ['浅色', 'Light'], dark: ['深色', 'Dark'],
  surfaces: ['界面样本', 'Surface specimens'],
  surfaceNote: ['共享字号、内边距和圆角；阅读区、工具区各自保留内容结构。预览宽度不超过当前可用空间。', 'Shared typography, insets, and radii with surface-specific structure. Preview width is capped by available space.'],
  tools: ['工具卡片', 'Tool card'], conversation: ['完整问答卡', 'Conversation card'], reader: ['详情阅读', 'Reading panel'], editing: ['文本与状态', 'Text and states'],
  more: ['更多', 'More'], format: ['对象格式', 'Object format'], appearance: ['显示密度', 'Display density'],
  full: ['完整', 'Full'], summary: ['摘要', 'Summary'], compact: ['简略', 'Compact'],
  selectedObject: ['已选中 1 个节点', '1 node selected'], dimensions: ['尺寸', 'Dimensions'],
  widthField: ['宽度', 'Width'], heightField: ['高度', 'Height'], arrange: ['排列', 'Arrange'],
  align: ['左对齐', 'Align left'], preview: ['预览', 'Preview'], apply: ['应用', 'Apply'],
  sampleSettings: ['这里只预览控件状态，不改变节点尺寸。', 'These controls preview their states without changing node geometry.'],
  sampleApplied: ['已在样张中应用。', 'Applied within this specimen.'],
  samplePreview: ['当前样张预览已更新。', 'The specimen preview is updated.'],
  titleSample: ['让同一套设计规则覆盖每一处工作界面', 'One design language across every working surface'],
  name: ['名称与摘要', 'Name and summary'], highlights: ['高亮', 'Highlights'],
  question: ['怎样让工具栏、画布节点和详情阅读区保持一致，又保留各自的阅读密度？', 'How can toolbars, canvas nodes, and reading panels stay consistent while retaining the density each task needs?'],
  answerIntro: ['同一语义角色使用同一组字号、行高和字重。工具区优先便于扫读，问答正文留出稳定的阅读节奏。', 'Use the same size, line height, and weight for the same semantic role. Tools support scanning; conversation text keeps a steady reading rhythm.'],
  answerHeading: ['从用途选择样式', 'Choose styles by purpose'],
  answerControl: ['控件', 'Controls'], answerControlDetail: ['名称短而明确，状态可辨。', 'Concise names and visible states.'],
  answerBody: ['正文', 'Body text'], answerBodyDetail: ['中英文与长名称自然换行，代码在自身区域滚动。', 'Readable prose and long names, with code scrolling within its own area.'],
  answerSurface: ['容器', 'Surfaces'], answerSurfaceDetail: ['复用语义内边距与圆角，避免重复包裹。', 'Shared semantic insets and corners without repeated wrappers.'],
  bodyTokenDetail: ['负责正文，', ' governs prose; '], insetTokenDetail: ['负责内容边距。', ' governs content insets.'],
  example: ['示例内容', 'Sample content'], executionSource: ['Chat', 'Chat'],
  read: ['阅读', 'Read'], copy: ['复制', 'Copy'], revise: ['修订', 'Revise'],
  sampleAction: ['已触发样张动作；没有写入画布。', 'Specimen action triggered; no canvas data was written.'],
  editorKind: ['编辑用途', 'Editor role'], editorState: ['字段状态', 'Field state'],
  field: ['短字段', 'Short field'], body: ['有描边正文', 'Outlined body'], prose: ['无描边原位正文', 'Borderless in-place prose'], composer: ['对话输入', 'Composer'],
  writable: ['可编辑', 'Editable'], readonly: ['只读', 'Read only'],
  textareaLabel: ['样本文本', 'Sample text'], textareaPlaceholder: ['输入示例文本', 'Enter sample text'],
  textareaHint: ['预览前可继续修改草稿。', 'You can edit the draft before previewing it.'],
  render: ['预览输入', 'Preview input'], reset: ['清空样张', 'Clear sample'],
  empty: ['输入预览将在这里显示。', 'Your input preview will appear here.'],
  stateLabel: ['按钮状态', 'Button states'], normal: ['普通', 'Default'], active: ['选中', 'Selected'],
  disabled: ['不可用', 'Disabled'], busy: ['处理中', 'Working'], danger: ['删除样本', 'Delete sample'],
  error: ['示例错误：内容为空，请输入后再预览。', 'Example error: enter some content before previewing.'],
  typography: ['字号角色', 'Type roles'], typographyNote: ['样本文字直接使用当前 CSS token；正文与标题可共用字号，通过字重和行高区分用途。', 'Samples read the current CSS tokens directly. Body and title can share a size while weight and line height express their roles.'],
  token: ['Token', 'Token'], role: ['用途', 'Purpose'], specimen: ['样本', 'Sample'],
  color: ['颜色与状态', 'Color and state'], colorNote: ['底色、文字和边界随深浅主题切换；强调色仍保留各自语义。', 'Surface, text, and boundary colors follow the selected theme while semantic accents retain their purpose.'],
  geometry: ['间距与圆角', 'Spacing and corners'], geometryNote: ['色块展示当前 token 的实际几何尺寸；这些是规范样本，不是新的视觉常量。', 'The shapes show the current token geometry. They document existing values rather than introducing new visual constants.'],
} satisfies Record<string, CopyPair>;
type CopyKey = keyof typeof wording;
type Translate = (key: CopyKey) => string;

const typeRoles: { role: string; className: string; purpose: CopyPair; weight?: number }[] = [
  { role: 'meta', className: 'text-meta', purpose: ['时间、计数与补充信息', 'Timestamps, counts, supporting information'] },
  { role: 'metadata-value', className: 'text-metadata-value', purpose: ['顶栏型号与计数、节点名称与摘要的输入值', 'Header model and counts, node name and summary field values'] },
  { role: 'inline-action', className: 'text-inline-action', weight: 500, purpose: ['编辑区底部的文字操作，如取消、保存', 'Text actions in editor footers, such as Cancel and Save'] },
  { role: 'compact-action', className: 'text-compact-action', weight: 500, purpose: ['常驻工具组中确认图标含义的短标签', 'Short labels that clarify icons in persistent toolbars'] },
  { role: 'control', className: 'text-control', purpose: ['按钮、菜单与表单标签', 'Buttons, menus, field labels'] },
  { role: 'body', className: 'text-body', purpose: ['问题、回答与长文', 'Questions, answers, and prose'] },
  { role: 'title', className: 'text-title', purpose: ['面板与卡片标题', 'Panel and card titles'], weight: 600 },
  { role: 'heading', className: 'text-heading', purpose: ['正文小标题', 'Body subheadings'], weight: 600 },
  { role: 'section', className: 'text-section', purpose: ['页面分区标题', 'Page section headings'], weight: 600 },
  { role: 'page', className: 'text-page', purpose: ['页面标题', 'Page title'], weight: 600 },
];
const colors = ['surface', 'card', 'wash', 'line', 'ink', 'ink-muted', 'ink-faint', 'accent', 'action', 'material-markdown', 'material-file-wash', 'danger'];
const spaces = ['inline-action-hit-gap', 'control-gap', 'tight', 'related', 'inline-icon', 'control-icon', 'toolbar-inset', 'section-gap', 'surface-inset', 'canvas-inset', 'inline-action-height', 'control-size'];
const radii = ['port', 'tag', 'control', 'content', 'node', 'overlay', 'panel', 'toolbar'];

function Choice({ label, name, value, options, onChange }: { label: string; name: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  return <fieldset className="canvas-layout-field ds-choice" data-choice={name}>
    <legend>{label}</legend>
    <div className="canvas-layout-choices" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map(option => <label className="canvas-layout-choice" key={option.value}>
        <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
        <span>{option.label}</span>
      </label>)}
    </div>
  </fieldset>;
}

function Sample({ name, title, children }: { name: string; title: string; children: ReactNode }) {
  return <section className="ds-sample" aria-labelledby={`sample-${name}`}>
    <h3 id={`sample-${name}`} className="ds-sample-title">{title}</h3>
    {children}
  </section>;
}

// Render fixture text without importing parsers that initialize browser storage.
function Prose({ text, className = '' }: { text: string; className?: string }) {
  return <div className={`markdown-body ${className}`}><p className="ds-plain-prose">{text}</p></div>;
}

// Use the same semantic HTML and CSS as rendered application prose. The fixture
// needs no Markdown engine, application stores, links, or external media.
function AnswerProse({ t, className }: { t: Translate; className: string }) {
  return <div className={`markdown-body ${className}`}>
    <p>{t('answerIntro')}</p>
    <h3>{t('answerHeading')}</h3>
    <ul>
      <li><strong>{t('answerControl')}</strong>：{t('answerControlDetail')}</li>
      <li><strong>{t('answerBody')}</strong>：{t('answerBodyDetail')}</li>
      <li><strong>{t('answerSurface')}</strong>：{t('answerSurfaceDetail')}</li>
    </ul>
    <p><code>--text-body</code> {t('bodyTokenDetail')}<code>--spacing-surface-inset</code> {t('insetTokenDetail')}</p>
  </div>;
}

function ToolSpecimen({ t }: { t: Translate }) {
  const [mode, setMode] = useState('more');
  const [density, setDensity] = useState('full');
  const [notice, setNotice] = useState<CopyKey | null>(null);
  return <div className="ds-tool-specimen" data-specimen="tools">
    <div className="canvas-toolbar" role="group" aria-label={t('tools')}>
      <button type="button" className="canvas-toolbar-button canvas-toolbar-icon" aria-pressed={mode === 'more'} onClick={() => setMode('more')}><MoreHorizontal aria-hidden="true" /><span>{t('more')}</span></button>
      <button type="button" className="canvas-toolbar-button canvas-toolbar-icon" aria-pressed={mode === 'format'} onClick={() => setMode('format')}><Settings2 aria-hidden="true" /><span>{t('format')}</span></button>
    </div>
    <section className="canvas-tool-panel ds-tool-panel" aria-label={mode === 'more' ? t('more') : t('format')}>
      <header className="ds-tool-heading"><h4>{mode === 'more' ? t('more') : t('format')}</h4><p>{t('selectedObject')}</p></header>
      <div className="canvas-layout-fields">
        {mode === 'more' ? <Choice label={t('appearance')} name="sample-density" value={density} onChange={setDensity} options={['full', 'summary', 'compact'].map(value => ({ value, label: t(value as CopyKey) }))} /> : <fieldset className="canvas-layout-field">
          <legend>{t('dimensions')}</legend>
          <div className="ds-dimensions">
            <label>{t('widthField')}<input data-editor="field" type="number" min="1" defaultValue="520" aria-label={t('widthField')} /></label>
            <label>{t('heightField')}<input data-editor="field" type="number" min="1" defaultValue="320" aria-label={t('heightField')} /></label>
          </div>
        </fieldset>}
        <fieldset className="canvas-layout-field"><legend>{t('arrange')}</legend><button type="button" data-button="quiet" onClick={() => setNotice('sampleAction')}><AlignHorizontalJustifyStart aria-hidden="true" />{t('align')}</button></fieldset>
        <p className="ds-caption">{t('sampleSettings')}</p>
      </div>
      <footer className="ds-tool-footer" data-action-group="tool"><button type="button" data-button="quiet" onClick={() => setNotice('samplePreview')}>{t('preview')}</button><button type="button" data-button="primary" onClick={() => setNotice('sampleApplied')}>{t('apply')}</button></footer>
    </section>
    <p role="status" className="ds-notice">{notice ? t(notice) : '\u00a0'}</p>
  </div>;
}

function AnswerActions({ t }: { t: Translate }) {
  const [notice, setNotice] = useState(false);
  return <><div className="conversation-actions ds-action-row">
    <button type="button" data-button="quiet" onClick={() => setNotice(true)}><Copy aria-hidden="true" />{t('copy')}</button>
    <button type="button" data-button="quiet" onClick={() => setNotice(true)}><Pencil aria-hidden="true" />{t('revise')}</button>
  </div><p className="ds-notice" role="status">{notice ? t('sampleAction') : '\u00a0'}</p></>;
}

function ConversationSpecimen({ t, language }: { t: Translate; language: Language }) {
  const labels = language === 'zh' ? zh : en;
  const editorId = useId(), listId = useId();
  const editor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [highlights, setHighlights] = useState(false);
  const [mode, setMode] = useState('highlight.modeRead');
  const [saved, setSaved] = useState({ title: '', summary: '' });
  const [draft, setDraft] = useState(saved);
  const discard = () => { setDraft(saved); setOpen(false); };
  const dismiss = useInlineEditDismiss({ ref: editor, active: open, restoreFocusRef: trigger,
    onOutside: () => setOpen(false), onCancel: discard });
  const changed = saved.title !== draft.title || saved.summary !== draft.summary;
  const shell = useRef<HTMLElement>(null);
  useEffect(() => {
    const card = shell.current;
    if (!card) return;
    const measure = () => {
      for (const [name, value] of Object.entries(nodeShellMetrics(card.offsetWidth, card.offsetHeight))) {
        card.style.setProperty(name, String(value ?? ''));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card, { box: 'border-box' });
    return () => observer.disconnect();
  }, []);
  return <article ref={shell} className="thought-node conversation-node" data-type-surface="canvas-geometry" data-node-detail-level="full" data-specimen="conversation" aria-label={t('conversation')}>
    <div className="conversation-node-content" data-type-surface="conversation" data-disclosure-viewport>
      <header className="thought-node-header border-b border-line">
        <div className="node-header-main">
          <div className="node-header-identity">
            <span className="ds-node-icon" data-node-header-fold><ChevronDown aria-hidden="true" /></span>
          </div>
          <div className="node-header-author">
            <span className="shrink-0 text-ink" data-execution-mode="chat">{t('executionSource')}</span>
            <span className="text-meta text-ink-muted" aria-hidden="true">·</span>
            <span className="text-meta font-mono font-medium text-ink flex items-center min-w-0 gap-1.5" data-node-header-model>
              <span className="truncate">deepseek-v4-pro</span>
              <span className="shrink-0 font-sans text-ink-muted" data-node-header-effort>· High</span>
            </span>
          </div>
          <span className="node-token-usage">
            <span className="node-token-heading">
              <span className="node-token-total">≈ <span className="node-token-amount">1,280</span> tokens</span>
              <span className="node-tool-marks"><Wrench aria-hidden="true" />2</span>
            </span>
            <span aria-hidden="true" className="node-token-bar" style={nodeTokenBarStyle([
              { key: 'question', value: 256 }, { key: 'answer', value: 576 },
              { key: 'tool', value: 192 }, { key: 'think', value: 256 },
            ])} />
          </span>
          <div className="node-header-actions">
            <span className="ds-node-icon" data-node-header-menu><NodeMenuIcon /></span>
            <span className="ds-node-icon" data-node-header-delete><Trash2 aria-hidden="true" /></span>
          </div>
        </div>
      </header>
      <div ref={editor} className={`node-metadata node-metadata--canvas${open ? ' node-metadata--editing' : ''}`}
        data-disclosure-layout={open ? 'form' : undefined} onBlur={dismiss.onBlur}>
        <button type="button" ref={trigger} data-disclosure="section" className="node-metadata-toggle"
          aria-expanded={open} aria-controls={open ? editorId : undefined} onClick={() => setOpen(!open)}>
          <ChevronRight data-disclosure-indicator aria-hidden />
          <span data-disclosure-label>{labels['node.metadata']}</span>
          {!open && changed && <span data-disclosure-meta>{labels['node.metadataDraft']}</span>}
        </button>
        {open && <MetadataFields editorId={editorId} t={key => labels[key]}
          title={draft.title} summary={draft.summary} canGenerate
          writeTitle={title => setDraft({ ...draft, title })} writeSummary={summary => setDraft({ ...draft, summary })}
          generate={() => setDraft({ title: t('answerHeading'), summary: t('answerIntro') })}
          cancel={discard} save={() => { setSaved(draft); setOpen(false); }} />}
      </div>
      <div className="node-highlights">
        <div data-disclosure-row className="node-highlights-header">
          <button type="button" data-disclosure="section" className="node-metadata-toggle"
            aria-expanded={highlights} aria-controls={listId} onClick={() => setHighlights(!highlights)}>
            <ChevronRight data-disclosure-indicator aria-hidden />
            <span data-disclosure-label>{labels['highlight.title']}</span>
          </button>
          <span className="inline-grid place-items-center w-8 h-8 text-ink-muted"><Highlighter aria-hidden /></span>
        </div>
        <div className="node-highlights-content" id={listId} hidden={!highlights}>
          <div className="node-highlight-modes" data-action-group="tool">
            {(['highlight.modeRead', 'highlight.modeTag', 'highlight.modeFilter'] as const).map(key =>
              <button key={key} type="button" data-button="quiet" aria-pressed={key === mode}
                onClick={() => setMode(key)}>{labels[key]}</button>)}
          </div>
        </div>
      </div>
      <div data-thought-body>
        <div className="conversation-question"><Prose text={t('question')} className="conversation-user-message" /></div>
        <AnswerProse t={t} className="conversation-answer" />
        <AnswerActions t={t} />
      </div>
    </div>
  </article>;
}

function ReaderSpecimen({ t }: { t: Translate }) {
  return <article className="focus-panel-shell ds-reader" data-specimen="reader" aria-label={t('reader')}>
    <header className="focus-panel-header ds-reader-heading"><h4 className="focus-panel-title">{t('titleSample')}</h4><span className="ds-caption">{t('example')}</span></header>
    <div className="focus-panel-content">
      <div className="focus-question-section"><div className="focus-user-turn"><Prose text={t('question')} className="focus-user-message" /></div></div>
      <div className="focus-response-section"><AnswerProse t={t} className="focus-assistant-message" /><div className="focus-response-actions"><AnswerActions t={t} /></div></div>
    </div>
  </article>;
}

function EditingSpecimen({ t }: { t: Translate }) {
  const id = useId();
  const [kind, setKind] = useState('body');
  const [state, setState] = useState('writable');
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState('');
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState(true);
  const [action, setAction] = useState(false);
  const sample = {
    'data-sample-input': true, value: draft, placeholder: t('textareaPlaceholder'),
    readOnly: state === 'readonly', disabled: state === 'disabled',
    'aria-describedby': `${id}-hint${error ? ` ${id}-error` : ''}`, 'aria-invalid': error || undefined,
  };
  const changeDraft = (value: string) => { setDraft(value); setError(false); };
  return <div className="ds-editor" data-specimen="editing">
    <div className="ds-editor-options">
      <label>{t('editorKind')}<select data-editor="field" value={kind} onChange={event => setKind(event.target.value)}>
        {(['field', 'body', 'prose', 'composer'] as const).map(role => <option key={role} value={role}>{t(role)}</option>)}
      </select></label>
      <label>{t('editorState')}<select data-editor="field" value={state} onChange={event => setState(event.target.value)}>
        {(['writable', 'readonly', 'disabled'] as const).map(item => <option key={item} value={item}>{t(item)}</option>)}
      </select></label>
    </div>
    <label htmlFor={id} className="ds-field-label">{t('textareaLabel')}</label>
    <div data-editor-frame={kind === 'composer' ? 'composer' : undefined}
      data-cursor={kind === 'composer' && state === 'writable' ? 'text' : 'native'}
      onMouseDown={kind === 'composer' ? focusComposerBackground : undefined}>
      {kind === 'field'
        ? <input id={id} {...sample} data-editor="field" className="w-full" onChange={event => changeDraft(event.target.value)} />
        : <textarea id={id} {...sample} data-editor={kind === 'composer' ? 'embedded' : kind === 'prose' ? 'prose' : 'body'}
            data-editor-border={kind === 'body' ? 'line' : kind === 'prose' ? 'none' : undefined}
            rows={4} onChange={event => changeDraft(event.target.value)} />}
    </div>
    <p className="editor-hint" id={`${id}-hint`}>{t('textareaHint')}</p>
    {error && <p className="editor-error" role="alert" id={`${id}-error`}>{t('error')}</p>}
    <div data-action-group="form">
      <button type="button" data-button="quiet" onClick={() => { setDraft(''); setPreview(''); setError(false); }}>
        <RotateCcw aria-hidden />{t('reset')}
      </button>
      <button type="button" data-button="primary" data-sample-preview
        onClick={() => { setError(!draft.trim()); if (draft.trim()) setPreview(draft); }}>{t('render')}</button>
    </div>
    <div className="ds-input-preview" aria-live="polite">{preview ? <Prose text={preview} /> : <p className="ds-caption">{t('empty')}</p>}</div>
    <fieldset className="canvas-layout-field ds-state-field"><legend>{t('stateLabel')}</legend><div className="ds-action-row">
      <button type="button" data-button="quiet" onClick={() => setAction(true)}>{t('normal')}</button>
      <button type="button" className="canvas-toolbar-button canvas-toolbar-icon" aria-pressed={selected} onClick={() => setSelected(value => !value)}><Check aria-hidden="true" />{t('active')}</button>
      <button type="button" data-button="quiet" disabled>{t('disabled')}</button>
      <button type="button" data-button="quiet" disabled aria-busy="true">
        <span data-button-label>{t('busy')}</span>
        <LoaderCircle size={16} aria-hidden="true" data-button-progress className="motion-safe:animate-spin" />
      </button>
      <button type="button" data-button="quiet" className="object-action-danger" onClick={() => setAction(true)}><Trash2 aria-hidden="true" />{t('danger')}</button>
    </div></fieldset>
    <p className="ds-notice" role="status">{action ? t('sampleAction') : '\u00a0'}</p>
  </div>;
}

export function StyleGuide() {
  const [language, setLanguage] = useState<Language>('zh');
  const messages = language === 'zh' ? zh : en;
  const [theme, setTheme] = useState('light');
  const [width, setWidth] = useState('380');
  const t: Translate = key => wording[key][language === 'zh' ? 0 : 1];
  useEffect(() => {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
    document.documentElement.dataset.theme = theme;
    document.title = `ThoughtDAG · ${wording.title[language === 'zh' ? 0 : 1]}`;
  }, [language, theme]);
  return <main className="ds-page" data-design-system data-language={language} data-preview-width={width} style={{ '--specimen-width': `${width}px` } as CSSProperties}>
    <header className="ds-page-header"><h1>{t('title')}</h1><p>{t('intro')}</p><p className="ds-caption">{t('local')}</p></header>
    <div className="ds-controls">
      <Choice label={t('language')} name="language" value={language} onChange={value => setLanguage(value as Language)} options={[{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }]} />
      <Choice label={t('theme')} name="theme" value={theme} onChange={setTheme} options={[{ value: 'light', label: t('light') }, { value: 'dark', label: t('dark') }]} />
      <Choice label={t('width')} name="preview-width" value={width} onChange={setWidth} options={['320', '380', '520'].map(value => ({ value, label: `${value}px` }))} />
    </div>
    <section className="ds-section" aria-labelledby="surfaces-title"><h2 id="surfaces-title">{t('surfaces')}</h2><p className="ds-section-note">{t('surfaceNote')}</p><div className="ds-specimens">
      <Sample name="tools" title={t('tools')}><ToolSpecimen t={t} /></Sample>
      <Sample name="conversation" title={t('conversation')}><ConversationSpecimen t={t} language={language} /></Sample>
      <Sample name="reader" title={t('reader')}><ReaderSpecimen t={t} /></Sample>
      <Sample name="editing" title={t('editing')}><EditingSpecimen t={t} /></Sample>
    </div></section>
    <section className="ds-section" aria-labelledby="type-title">
      <h2 id="type-title">{t('typography')}</h2><p className="ds-section-note">{t('typographyNote')}</p>
      <div className="ds-table-scroll"><table className="ds-type-table">
        <thead><tr><th scope="col">{t('token')}</th><th scope="col">{t('role')}</th><th scope="col">{t('specimen')}</th></tr></thead>
        <tbody>{typeRoles.map(item => <tr key={item.role}>
          <th scope="row"><code>--text-{item.role}</code></th>
          <td>{item.purpose[language === 'zh' ? 0 : 1]}</td>
          <td data-type-role={item.role} className={item.className} style={{ fontWeight: item.weight }}>
            {item.role === 'compact-action' ? <span className="inline-flex items-center rounded-content border border-line bg-card text-ink">
              <span className="inline-flex h-7 items-center gap-control-gap px-tight">
                <SideCardIcon {...sideChatIconProps} className="text-accent-strong" />{messages['cards.create']}
              </span>
              <span aria-hidden="true" className="h-control-icon w-px bg-line" />
              <span className="inline-flex h-7 items-center gap-control-gap px-tight">
                <SideBranchIcon {...sideChatIconProps} className="text-accent-strong" />{messages['discussion.organize']}
              </span>
            </span> : language === 'zh' ? '让思考清晰可见 Aa 0123' : 'Make thinking visible Aa 0123'}
          </td>
        </tr>)}</tbody>
      </table></div>
    </section>
    <section className="ds-section" aria-labelledby="colors-title"><h2 id="colors-title">{t('color')}</h2><p className="ds-section-note">{t('colorNote')}</p><div className="ds-token-grid">{colors.map(color => <figure className="ds-color-token" key={color}><div aria-hidden="true" style={{ background: `var(--color-${color})` }} /><figcaption><code>--color-{color}</code></figcaption></figure>)}</div></section>
    <section className="ds-section" aria-labelledby="geometry-title"><h2 id="geometry-title">{t('geometry')}</h2><p className="ds-section-note">{t('geometryNote')}</p><div className="ds-geometry"><div className="ds-space-list">{spaces.map(space => <figure className="ds-space-token" key={space}><span aria-hidden="true" style={{ width: `var(--spacing-${space})` }} /><figcaption><code>--spacing-{space}</code></figcaption></figure>)}</div><div className="ds-radius-grid">{radii.map(radius => <figure key={radius}><span aria-hidden="true" style={{ borderRadius: `var(--radius-${radius})` }} /><figcaption><code>--radius-{radius}</code></figcaption></figure>)}</div></div></section>
  </main>;
}
