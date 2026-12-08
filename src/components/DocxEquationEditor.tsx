import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, Loader2, Redo2, Trash2, Undo2, X } from 'lucide-react';
import { useT } from '../i18n';
import { useUiStore } from '../lib/ui-store';
import {
  createOmml, insertOmmlTemplate, ommlFields, ommlPlacement, ommlPreview, ommlStructure, parseOmml,
  removeOmmlStructure, resizeOmmlMatrix, serializeOmml, setOmmlField, setOmmlPlacement, setOmmlProperty,
  type OmmlDraft, type OmmlField, type OmmlTemplate,
} from '../lib/docx-omml';
import { commitDocxEquation, type DocxEquationCapture } from '../lib/docx-equation-native';
import { equationDraftConflicts, equationDraftOrigin, readEquationDraft } from '../lib/docx-equation-draft';
import './DocxEquationEditor.css';

type EditingState = { draft: OmmlDraft; fieldId: string };
type EditHistory = { past: EditingState[]; future: EditingState[]; fieldId?: string; at: number };
type Props = {
  capture: DocxEquationCapture;
  draftKey: string;
  disabled: boolean;
  onApplied: () => void;
  onClose: () => void;
  onStateChange: (state: { dirty: boolean; applying: boolean }) => void;
};

const templates: readonly [OmmlTemplate, string][] = [
  ['fraction', 'a⁄b'], ['superscript', 'xⁿ'], ['subscript', 'xₙ'], ['subsup', 'xₙⁿ'],
  ['radical', '√'], ['root', 'ⁿ√'], ['sum', '∑'], ['integral', '∫'], ['product', '∏'],
  ['delimiter', '( )'], ['matrix', '[▦]'], ['function', 'f( )'], ['accent', 'x̂'],
  ['bar', 'x̅'], ['limit', 'lim'], ['aligned', '≡'],
];
const symbols = ['±', '×', '÷', '≠', '≈', '≤', '≥', '∞', 'α', 'β', 'γ', 'θ', 'λ', 'π', 'σ', 'φ', 'ω', '∑', '∫'] as const;

function trimHistory(history: EditHistory) {
  const cost = (state: EditingState) => serializeOmml(state.draft).length * 2;
  let bytes = [...history.past, ...history.future].reduce((total, state) => total + cost(state), 0);
  // Bound both directions together. Large imported equations must not turn
  // otherwise cheap local editing into an unbounded tree cache.
  while (history.past.length + history.future.length > 100 || bytes > 4 * 1024 * 1024) {
    const stack = history.past.length >= history.future.length ? history.past : history.future;
    const removed = stack.shift();
    if (!removed) break;
    bytes -= cost(removed);
  }
}

function initialDraft(capture: DocxEquationCapture, key: string) {
  const source = capture.sourceXml || null;
  let stored = readEquationDraft(useUiStore.getState().drafts[key]);
  let draft: OmmlDraft;
  try { draft = stored ? parseOmml(stored.xml) : source ? parseOmml(source) : createOmml(capture.placement); }
  catch {
    stored = undefined;
    draft = source ? parseOmml(source) : createOmml(capture.placement);
  }
  const fields = ommlFields(draft);
  const fieldId = fields.some(field => field.id === stored?.fieldId) ? stored!.fieldId : fields[0]?.id ?? '';
  return {
    state: { draft, fieldId },
    origin: stored ? { baseXml: stored.baseXml, baseVersion: stored.baseVersion, instanceToken: stored.instanceToken }
      : equationDraftOrigin(capture),
  };
}

/** The editable model is the original OMML tree. Only explicit Apply touches
 * the document; all typing, structure changes and local history stay here. */
export default function DocxEquationEditor({ capture, draftKey, disabled, onApplied, onClose, onStateChange }: Props) {
  const t = useT();
  const id = useId();
  const key = `${draftKey}:equation:${capture.key}`;
  const [initial] = useState(() => initialDraft(capture, key));
  const [state, setState] = useState(initial.state);
  const current = useRef(state);
  const [applying, setApplying] = useState(false);
  const commitInFlight = useRef(false);
  const [failed, setFailed] = useState(false);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [origin, setOrigin] = useState(initial.origin);
  const conflict = equationDraftConflicts(origin, capture);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const compositionStart = useRef<EditingState | null>(null);
  const alive = useRef(false);
  const focusRequest = useRef<{ id: string; edge?: 'start' | 'end' | 'all' } | null>({ id: state.fieldId, edge: 'end' });
  const history = useRef<EditHistory>({ past: [], future: [], at: 0 });
  const [historyVersion, setHistoryVersion] = useState(0);
  const fields = useMemo(() => ommlFields(state.draft), [state.draft]);
  const field = fields.find(item => item.id === state.fieldId) ?? fields[0];
  const fieldIndex = field ? fields.indexOf(field) : -1;
  const structure = useMemo(() => field ? ommlStructure(state.draft, field.id) : null, [state.draft, field]);
  const xml = useMemo(() => serializeOmml(state.draft), [state.draft]);
  const preview = useMemo(() => ommlPreview(state.draft, field?.id), [state.draft, field?.id]);
  const sourceXml = useMemo(() => capture.sourceXml ? serializeOmml(parseOmml(capture.sourceXml)) : null, [capture.sourceXml]);
  const dirty = sourceXml === null || xml !== sourceXml;
  const locked = disabled || applying;
  const canUndo = historyVersion >= 0 && history.current.past.length > 0;
  const canRedo = historyVersion >= 0 && history.current.future.length > 0;

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onStateChange({ dirty, applying }); }, [dirty, applying, onStateChange]);
  useLayoutEffect(() => {
    const requested = focusRequest.current;
    if (!requested || requested.id !== field?.id || !input.current) return;
    focusRequest.current = null;
    input.current.focus({ preventScroll: true });
    const end = input.current.value.length;
    input.current.setSelectionRange(requested.edge === 'end' ? end : 0, requested.edge === 'start' ? 0 : end);
  }, [field?.id, state]);

  const persist = (next: EditingState, source = origin) => {
    useUiStore.getState().setDraft(key, JSON.stringify({ ...source, xml: serializeOmml(next.draft), fieldId: next.fieldId }), true);
  };
  const update = (next: EditingState, typing = false) => {
    const previous = current.current;
    if (next.draft !== previous.draft && !composing.current) {
      const at = performance.now();
      if (!typing || history.current.fieldId !== next.fieldId || at - history.current.at > 650) {
        history.current.past.push(previous);
      }
      history.current.future = [];
      trimHistory(history.current);
      history.current.fieldId = typing ? next.fieldId : undefined;
      history.current.at = at;
      setHistoryVersion(value => value + 1);
    }
    current.current = next;
    setState(next);
    persist(next);
    setFailed(false);
  };
  const editText = (value: string) => {
    const heldFields = ommlFields(current.current.draft);
    const heldField = heldFields.find(item => item.id === current.current.fieldId);
    if (!heldField || locked) return;
    try {
      const draft = setOmmlField(current.current.draft, heldField.id, value);
      const nextFields = ommlFields(draft);
      const next = nextFields.find(item => item.id === heldField.id)
        ?? nextFields.find(item => item.id.startsWith(`${heldField.id}.`)) ?? nextFields[heldFields.indexOf(heldField)] ?? nextFields[0];
      update({ draft, fieldId: next?.id ?? '' }, true);
    } catch { setFailed(true); }
  };
  const changeShape = (draft: OmmlDraft) => {
    const nextFields = ommlFields(draft);
    update({ draft, fieldId: nextFields[Math.min(fieldIndex, nextFields.length - 1)]?.id ?? nextFields[0]?.id ?? '' });
  };
  const selectField = (next: OmmlField, edge: 'start' | 'end' | 'all' = 'all') => {
    if (composing.current) return;
    focusRequest.current = { id: next.id, edge };
    history.current.fieldId = undefined;
    update({ ...current.current, fieldId: next.id });
  };
  const moveField = (direction: number, edge: 'start' | 'end' | 'all' = 'all') => {
    const next = fields[fieldIndex + direction];
    if (!next) return false;
    selectField(next, edge);
    return true;
  };
  const undo = (redo = false) => {
    if (locked || composing.current) return;
    const from = redo ? history.current.future : history.current.past;
    const to = redo ? history.current.past : history.current.future;
    const next = from.pop();
    if (!next) return;
    to.push(current.current);
    trimHistory(history.current);
    history.current.fieldId = undefined;
    current.current = next;
    focusRequest.current = { id: next.fieldId, edge: 'end' };
    setState(next);
    persist(next);
    setHistoryVersion(value => value + 1);
    setFailed(false);
  };
  const insert = (template: OmmlTemplate) => {
    if (!field || locked || composing.current) return;
    try {
      const value = input.current;
      const result = insertOmmlTemplate(current.current.draft, field.id, template,
        value?.selectionStart ?? undefined, value?.selectionEnd ?? undefined);
      focusRequest.current = { id: result.fieldId, edge: 'end' };
      update({ draft: result.draft, fieldId: result.fieldId });
    } catch { setFailed(true); }
  };
  const removeStructure = () => {
    if (!field || locked || composing.current) return;
    try {
      const result = removeOmmlStructure(current.current.draft, field.id);
      focusRequest.current = { id: result.fieldId, edge: 'end' };
      update({ draft: result.draft, fieldId: result.fieldId });
    } catch { setFailed(true); }
  };
  const apply = async (remove = false) => {
    if (locked || commitInFlight.current || composing.current || conflict || (!remove && !dirty)) return;
    commitInFlight.current = true;
    setApplying(true);
    setFailed(false);
    const submittedDraft = useUiStore.getState().drafts[key];
    try {
      await commitDocxEquation(capture, remove ? null : serializeOmml(current.current.draft));
      // A host can move while the native operation settles. Its new editor
      // may already hold another draft under the same document identity.
      if (useUiStore.getState().drafts[key] === submittedDraft) useUiStore.getState().setDraft(key, '');
      if (alive.current) onApplied();
    } catch { if (alive.current) setFailed(true); }
    finally { commitInFlight.current = false; if (alive.current) setApplying(false); }
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'enter') { event.preventDefault(); void apply(); }
      else if (key === 'z' || (key === 'y' && !event.shiftKey)) {
        event.preventDefault();
        undo(key === 'y' || event.shiftKey);
      }
    }
  };
  const roleLabel = (item: OmmlField) => t(`docxEquation.field.${item.role}`);
  const property = (name: string, value: string) => {
    if (!field || locked) return;
    try { changeShape(setOmmlProperty(current.current.draft, field.id, name, value)); }
    catch { setFailed(true); }
  };
  const structureKind = structure?.kind.replace(/^m:/, '');
  const useForCurrentEquation = () => {
    if (locked || composing.current) return;
    // Reopening established this fresh capture. Only this explicit action
    // binds the retained draft to it; editing or closing never advances its
    // provenance to a possibly different, identical-looking native formula.
    const source = equationDraftOrigin(capture);
    setOrigin(source);
    persist(current.current, source);
    setFailed(false);
  };
  const reset = () => {
    if (locked || composing.current) return;
    const next = capture.sourceXml ? parseOmml(capture.sourceXml) : createOmml(capture.placement);
    const nextState = { draft: next, fieldId: ommlFields(next)[0]?.id ?? '' };
    setOrigin(equationDraftOrigin(capture));
    setFailed(false);
    history.current = { past: [], future: [], at: 0 };
    current.current = nextState;
    focusRequest.current = { id: nextState.fieldId, edge: 'end' };
    setState(nextState);
    useUiStore.getState().setDraft(key, '');
    setHistoryVersion(value => value + 1);
  };

  return <section className="docx-equation-editor" data-docx-equation-editor aria-labelledby={`${id}-title`} onKeyDown={keyDown}>
    <header className="docx-equation-heading">
      <h3 id={`${id}-title`}>{t(capture.sourceXml ? 'docxEquation.edit' : 'docxEquation.insert')}</h3>
      <div className="docx-equation-history">
        <button type="button" className="native-document-tool" data-docx-equation-undo aria-label={t('docxEquation.undo')} disabled={locked || !canUndo}
          onPointerDown={event => event.preventDefault()} onClick={() => undo()}><Undo2 size={16} /></button>
        <button type="button" className="native-document-tool" data-docx-equation-redo aria-label={t('docxEquation.redo')} disabled={locked || !canRedo}
          onPointerDown={event => event.preventDefault()} onClick={() => undo(true)}><Redo2 size={16} /></button>
        <button type="button" className="native-document-tool" data-docx-close-equation aria-label={t('docxEquation.close')} disabled={applying} onClick={onClose}><X size={16} /></button>
      </div>
    </header>
    <div className="docx-equation-preview" data-docx-equation-preview data-cursor="text" role="group" aria-label={t('docxEquation.preview')}
      onPointerDown={event => { if ((event.target as Element).closest('[data-omml-field]')) event.preventDefault(); }}
      onClick={event => {
        const target = (event.target as Element).closest('[data-omml-field]');
        const chosen = fields.find(item => item.id === target?.getAttribute('data-omml-field'));
        if (chosen && !locked) selectField(chosen);
      }} dangerouslySetInnerHTML={{ __html: preview.mathml }} />
    <div className="docx-equation-templates" role="group" aria-label={t('docxEquation.structures')}>
      {templates.map(([template, symbol]) => <button key={template} type="button" className="native-document-tool"
        data-docx-equation-template={template} aria-label={t(`docxEquation.template.${template}`)} disabled={locked || !field}
        onPointerDown={event => event.preventDefault()} onClick={() => insert(template)}><span aria-hidden="true">{symbol}</span></button>)}
      <button type="button" className="native-document-text-action" data-docx-equation-symbols aria-expanded={symbolsOpen}
        aria-controls={symbolsOpen ? `${id}-symbols` : undefined} onClick={() => setSymbolsOpen(value => !value)}>{t('docxEquation.symbols')}</button>
    </div>
    {symbolsOpen && <div id={`${id}-symbols`} className="docx-equation-symbols" role="group" aria-label={t('docxEquation.symbols')}>
      {symbols.map(symbol => <button key={symbol} type="button" className="native-document-tool" data-docx-equation-symbol={symbol}
        aria-label={symbol} disabled={locked || !field} onPointerDown={event => event.preventDefault()} onClick={() => {
          if (!field || composing.current) return;
          const start = input.current?.selectionStart ?? field.value.length;
          const end = input.current?.selectionEnd ?? start;
          history.current.fieldId = undefined;
          editText(field.value.slice(0, start) + symbol + field.value.slice(end));
          input.current?.focus({ preventScroll: true });
          requestAnimationFrame(() => input.current?.setSelectionRange(start + symbol.length, start + symbol.length));
        }}>{symbol}</button>)}
    </div>}
    {field && <div className="docx-equation-field-row">
      <label className="docx-equation-field" htmlFor={`${id}-input`}>
        <span>{roleLabel(field)}</span>
        <input ref={input} id={`${id}-input`} type="text" data-editor="field" data-docx-equation-input
          autoComplete="off" spellCheck={false} value={field.value} disabled={locked}
          aria-describedby={`${id}-hint`} onChange={event => editText(event.target.value)}
          onCompositionStart={() => { composing.current = true; compositionStart.current = current.current; }}
          onCompositionEnd={() => {
            composing.current = false;
            const start = compositionStart.current;
            compositionStart.current = null;
            if (start && start.draft !== current.current.draft) {
              history.current.past.push(start);
              history.current.future = [];
              trimHistory(history.current);
              history.current.fieldId = undefined;
              setHistoryVersion(value => value + 1);
            }
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current || event.ctrlKey || event.metaKey || event.altKey) return;
            const element = event.currentTarget;
            if (event.key === 'Tab' && moveField(event.shiftKey ? -1 : 1)) event.preventDefault();
            else if (event.key === 'ArrowLeft' && !event.shiftKey && element.selectionStart === 0 && element.selectionEnd === 0 && moveField(-1, 'end')) event.preventDefault();
            else if (event.key === 'ArrowRight' && !event.shiftKey && element.selectionStart === field.value.length && element.selectionEnd === field.value.length && moveField(1, 'start')) event.preventDefault();
            else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && moveField(event.key === 'ArrowUp' ? -1 : 1)) event.preventDefault();
          }} />
      </label>
      <div className="docx-equation-field-navigation" role="group" aria-label={t('docxEquation.fields')}>
        <button type="button" className="native-document-tool" aria-label={t('docxEquation.previousField')} disabled={locked || fieldIndex < 1}
          onPointerDown={event => event.preventDefault()} onClick={() => moveField(-1)}><ChevronLeft size={16} /></button>
        <span className="text-meta">{fieldIndex + 1} / {fields.length}</span>
        <button type="button" className="native-document-tool" aria-label={t('docxEquation.nextField')} disabled={locked || fieldIndex >= fields.length - 1}
          onPointerDown={event => event.preventDefault()} onClick={() => moveField(1)}><ChevronRight size={16} /></button>
      </div>
    </div>}
    <div className="docx-equation-properties">
      <label>{t('docxEquation.placement')}<select className="native-document-select" data-docx-equation-placement disabled={locked}
        value={ommlPlacement(state.draft)} onChange={event => {
          try { changeShape(setOmmlPlacement(current.current.draft, event.target.value as 'inline' | 'display')); }
          catch { setFailed(true); }
        }}>
        <option value="inline">{t('docxEquation.inline')}</option><option value="display">{t('docxEquation.display')}</option>
      </select></label>
      {structureKind === 'f' && <label>{t('docxEquation.fractionType')}<select className="native-document-select" disabled={locked}
        value={structure?.properties.type ?? 'bar'} onChange={event => property('type', event.target.value)}>
        {(['bar', 'skw', 'lin', 'noBar'] as const).map(value => <option key={value} value={value}>{t(`docxEquation.fraction.${value}`)}</option>)}
      </select></label>}
      {['sSup', 'sSub'].includes(structureKind ?? '') && <label>{t('docxEquation.scriptType')}<select className="native-document-select" disabled={locked}
        data-docx-equation-script-type value={structureKind}
        onChange={event => property('scriptType', event.target.value)}>
        <option value="sSup">{t('docxEquation.template.superscript')}</option><option value="sSub">{t('docxEquation.template.subscript')}</option>
      </select></label>}
      {structureKind === 'd' && <>{(['begChr', 'endChr'] as const).map(name => <label key={name}>{t(`docxEquation.${name}`)}
        <input data-editor="field" className="docx-equation-symbol" value={structure?.properties[name] ?? (name === 'begChr' ? '(' : ')')}
          disabled={locked} onChange={event => property(name, event.target.value)} /></label>)}</>}
      {structureKind === 'nary' && <>
        <label>{t('docxEquation.operator')}<input data-editor="field" className="docx-equation-symbol" disabled={locked}
          value={structure?.properties.chr ?? '∫'} onChange={event => property('chr', event.target.value)} /></label>
        <label>{t('docxEquation.limits')}<select className="native-document-select" disabled={locked}
          value={structure?.properties.limLoc ?? 'subSup'} onChange={event => property('limLoc', event.target.value)}>
          <option value="subSup">{t('docxEquation.limitsSide')}</option><option value="undOvr">{t('docxEquation.limitsAboveBelow')}</option>
        </select></label>
      </>}
      {structureKind === 'rad' && <label>{t('docxEquation.degreeVisibility')}<select className="native-document-select" disabled={locked}
        value={structure?.properties.degHide ?? '0'} onChange={event => property('degHide', event.target.value)}>
        <option value="0">{t('docxEquation.degreeShown')}</option><option value="1">{t('docxEquation.degreeHidden')}</option>
      </select></label>}
      {structureKind === 'acc' && <label>{t('docxEquation.accentCharacter')}<input data-editor="field" className="docx-equation-symbol" disabled={locked}
        value={structure?.properties.chr ?? '̂'} onChange={event => property('chr', event.target.value)} /></label>}
      {structureKind === 'bar' && <label>{t('docxEquation.barPosition')}<select className="native-document-select" disabled={locked}
        value={structure?.properties.pos ?? 'top'} onChange={event => property('pos', event.target.value)}>
        <option value="top">{t('docxEquation.barAbove')}</option><option value="bot">{t('docxEquation.barBelow')}</option>
      </select></label>}
      {structureKind === 'm' && <>{(['rows', 'columns'] as const).map(name => <label key={name}>{t(`nativeDocument.table${name === 'rows' ? 'Rows' : 'Columns'}`)}
        <input type="number" className="native-document-select" min={1} max={12} disabled={locked} value={structure?.[name] ?? 1}
          data-docx-equation-matrix={name} onChange={event => {
            const value = Number(event.target.value);
            if (!field || !Number.isInteger(value) || value < 1 || value > 12) return;
            try { changeShape(resizeOmmlMatrix(current.current.draft, field.id,
              name === 'rows' ? value : structure?.rows ?? 1, name === 'columns' ? value : structure?.columns ?? 1)); }
            catch { setFailed(true); }
          }} /></label>)}</>}
      {structure && <button type="button" className="native-document-text-action" data-docx-remove-structure disabled={locked}
        data-tooltip={t('docxEquation.removeStructureHint')}
        onPointerDown={event => event.preventDefault()} onClick={removeStructure}>{t('docxEquation.removeStructure')}</button>}
    </div>
    <p id={`${id}-hint`} className="editor-hint">{preview.simplified && <span data-docx-equation-preview-limited>{t('docxEquation.previewSimplified')} </span>}{t('docxEquation.hint')}</p>
    {conflict && <div className="docx-equation-feedback" data-docx-equation-conflict role="alert"><span>{t('docxEquation.conflict')}</span>
      <button type="button" className="native-document-text-action" data-docx-equation-use-draft disabled={locked}
        onClick={useForCurrentEquation}>{t('docxEquation.useDraft')}</button>
      <button type="button" className="native-document-text-action" data-docx-equation-reload disabled={locked}
        onClick={reset}>{t('docxEquation.reload')}</button></div>}
    {failed && <p className="editor-error" role="alert">{t('docxEquation.applyFailed')}</p>}
    <footer className="docx-equation-actions">
      {capture.sourceXml && <button type="button" className="native-document-text-action docx-equation-delete" data-docx-delete-equation
        disabled={locked || conflict} onClick={() => void apply(true)}><Trash2 size={15} />{t('docxEquation.delete')}</button>}
      <span className="docx-equation-actions-space" />
      <button type="button" className="native-document-text-action" data-docx-cancel-equation disabled={applying} onClick={() => {
        useUiStore.getState().setDraft(key, ''); onClose();
      }}>{t('common.cancel')}</button>
      <button type="button" className="native-document-text-action native-document-save" data-docx-apply-equation disabled={locked || conflict || !dirty}
        onClick={() => void apply()}>{applying && <Loader2 size={15} className="animate-spin" />}{t('docxEquation.apply')}</button>
    </footer>
  </section>;
}
