import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Loader2, Redo2, Trash2, Undo2, X } from 'lucide-react';
import { useT } from '../i18n';
import { useUiStore } from '../lib/ui-store';
import {
  createOmml, insertOmmlTemplate, leaveOmmlStructure, materializeOmmlNavigation, ommlFields, ommlInputFields, ommlPlacement, ommlPreview, ommlStructure, parseOmml,
  removeOmmlStructure, resizeOmmlMatrix, serializeOmml, setOmmlField, setOmmlPlacement, setOmmlProperty,
  type OmmlDraft, type OmmlField, type OmmlTemplate,
} from '../lib/docx-omml';
import { commitDocxEquation, type DocxEquationCapture } from '../lib/docx-equation-native';
import { equationDraftConflicts, equationDraftOrigin, readEquationDraft } from '../lib/docx-equation-draft';
import { attachInlineEquation, docxEquationInlineHost } from '../lib/docx-equation-inline';
import { expandOmmlShortcut } from '../lib/docx-equation-shortcuts';
import DocxEquationSurface from './DocxEquationSurface';
import './DocxEquationEditor.css';

type EditingState = { draft: OmmlDraft; fieldId: string; content?: { draft: OmmlDraft; fieldId: string } };
type EditHistory = { past: EditingState[]; future: EditingState[]; fieldId?: string; at: number };
type Props = {
  capture: DocxEquationCapture;
  draftKey: string;
  disabled: boolean;
  onApplied: (capture: DocxEquationCapture | null) => void;
  onClose: () => void;
  onUnavailable: () => void;
  inlineRef: RefObject<HTMLElement | null>;
  entryPoint?: { x: number; y: number };
  onStateChange: (state: { dirty: boolean; applying: boolean }) => void;
};

const templates: readonly [OmmlTemplate, string][] = [
  ['fraction', 'a⁄b'], ['superscript', 'xⁿ'], ['subscript', 'xₙ'], ['subsup', 'xₙⁿ'],
  ['radical', '√'], ['root', 'ⁿ√'], ['sum', '∑'], ['integral', '∫'], ['product', '∏'],
  ['delimiter', '( )'], ['matrix', '[▦]'], ['function', 'f( )'], ['accent', 'x̂'],
  ['bar', 'x̅'], ['limit', 'lim'], ['aligned', '≡'],
];
const symbols = ['±', '×', '÷', '≠', '≈', '≤', '≥', '∞', 'α', 'β', 'γ', 'θ', 'λ', 'π', 'σ', 'φ', 'ω', '∑', '∫'] as const;

/** Resolve the clicked character across the number/operator/identifier
 * tokens that the MathML projection may create for one editable run. */
function equationOffsetAtPoint(element: Element, x: number, y: number): number {
  if (element.hasAttribute('data-omml-empty')) return 0;
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let best = 0, distance = Infinity, offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    for (let index = 0; index <= text.length; index++) {
      // Do not place a caret inside a UTF-16 surrogate pair.
      if (index > 0 && index < text.length && /[\uDC00-\uDFFF]/.test(text[index])) continue;
      const range = element.ownerDocument.createRange();
      range.setStart(node, index); range.collapse(true);
      const rect = range.getBoundingClientRect();
      const candidate = Math.abs(rect.left - x) + Math.max(rect.top - y, y - rect.bottom, 0) * 2;
      if (candidate < distance) { distance = candidate; best = offset + index; }
    }
    offset += text.length;
  }
  return best;
}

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
  const fields = ommlInputFields(draft);
  const fieldId = fields.some(field => field.id === stored?.fieldId) ? stored!.fieldId : fields[0]?.id ?? '';
  return {
    state: { draft, fieldId },
    origin: stored ? { baseXml: stored.baseXml, baseVersion: stored.baseVersion, instanceToken: stored.instanceToken }
      : equationDraftOrigin(capture),
  };
}

/** The editable model is the original OMML tree. Only explicit completion touches
 * the document; all typing, structure changes and local history stay here. */
export default function DocxEquationEditor({ capture, draftKey, disabled, onApplied, onClose, onUnavailable, onStateChange, inlineRef, entryPoint }: Props) {
  const t = useT();
  const id = useId();
  const key = `${draftKey}:equation:${capture.key}`;
  const [initial] = useState(() => initialDraft(capture, key));
  const [state, setState] = useState<EditingState>(initial.state);
  const current = useRef(state);
  const [applying, setApplying] = useState(false);
  const commitInFlight = useRef(false);
  const [failed, setFailed] = useState(false);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [origin, setOrigin] = useState(initial.origin);
  const conflict = equationDraftConflicts(origin, capture);
  const input = useRef<HTMLInputElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const unavailable = useRef(onUnavailable);
  useLayoutEffect(() => { unavailable.current = onUnavailable; });
  const host = useMemo(() => docxEquationInlineHost(capture), [capture]);
  const composing = useRef(false);
  const compositionStart = useRef<EditingState | null>(null);
  const alive = useRef(false);
  const focusRequest = useRef<{ id: string; edge?: 'start' | 'end' | 'all'; start?: number; end?: number } | null>({ id: state.fieldId, edge: 'end' });
  const history = useRef<EditHistory>({ past: [], future: [], at: 0 });
  const [historyVersion, setHistoryVersion] = useState(0);
  const fields = useMemo(() => ommlInputFields(state.draft), [state.draft]);
  const field = fields.find(item => item.id === state.fieldId) ?? fields[0];
  const structure = useMemo(() => field ? ommlStructure(state.draft, field.id) : null, [state.draft, field]);
  const xml = useMemo(() => serializeOmml(state.content?.draft ?? state.draft), [state.content, state.draft]);
  const preview = useMemo(() => ommlPreview(state.draft, field?.id), [state.draft, field?.id]);
  // A bounded preview may only paint the active slot. Its other parameters
  // must remain reachable; only explicitly hidden OMML slots are skipped.
  const visibleFields = fields;
  const fieldIndex = field ? visibleFields.indexOf(field) : -1;
  const sourceXml = useMemo(() => capture.sourceXml ? serializeOmml(parseOmml(capture.sourceXml)) : null, [capture.sourceXml]);
  const dirty = sourceXml === null || xml !== sourceXml;
  const locked = disabled || applying;
  const canUndo = historyVersion >= 0 && history.current.past.length > 0;
  const canRedo = historyVersion >= 0 && history.current.future.length > 0;

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onStateChange({ dirty, applying }); }, [dirty, applying, onStateChange]);
  useLayoutEffect(() => {
    if (!host || !inlineRef.current) { unavailable.current(); return; }
    return attachInlineEquation(capture, inlineRef.current, () => {
      if (!commitInFlight.current) unavailable.current();
    });
  }, [capture, host, inlineRef]);
  useLayoutEffect(() => { if (disabled && !commitInFlight.current) unavailable.current(); }, [disabled]);
  useLayoutEffect(() => {
    const requested = focusRequest.current;
    if (!requested || requested.id !== field?.id || !input.current) return;
    focusRequest.current = null;
    input.current.focus({ preventScroll: true });
    const end = input.current.value.length;
    input.current.setSelectionRange(requested.start ?? (requested.edge === 'end' ? end : 0),
      requested.end ?? (requested.edge === 'start' ? 0 : end));
  }, [field?.id, state]);

  const persist = (next: EditingState, source = origin) => {
    const content = next.content ?? next;
    useUiStore.getState().setDraft(key, JSON.stringify({ ...source, xml: serializeOmml(content.draft), fieldId: content.fieldId }), true);
  };
  const update = (next: EditingState, typing = false, navigation = false) => {
    const previous = current.current;
    if (next.draft !== previous.draft && !composing.current && !navigation
      && serializeOmml(next.content?.draft ?? next.draft) !== serializeOmml(previous.content?.draft ?? previous.draft)) {
      const at = performance.now();
      if (!typing || history.current.fieldId !== next.fieldId || at - history.current.at > 650) {
        history.current.past.push(previous.content ?? previous);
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
  const editText = (value: string, start = value.length, end = start) => {
    const heldFields = ommlFields(current.current.draft);
    const heldField = heldFields.find(item => item.id === current.current.fieldId);
    if (!heldField || locked) return;
    // Deleting an already empty slot or receiving an unchanged IME value is
    // navigation, including when its insertion point only exists on screen.
    if (heldField.value === value) return;
    try {
      const target = materializeOmmlNavigation(current.current.draft, heldField.id);
      const editableFields = ommlFields(target.draft);
      const editableField = editableFields.find(item => item.id === target.fieldId)!;
      const draft = setOmmlField(target.draft, target.fieldId, value);
      const nextFields = ommlFields(draft);
      const next = nextFields.find(item => item.id === target.fieldId)
        ?? nextFields.find(item => item.id.startsWith(`${target.fieldId}.`)) ?? nextFields[editableFields.indexOf(editableField)] ?? nextFields[0];
      if (!composing.current && next) focusRequest.current = { id: next.id, start, end };
      update({ draft, fieldId: next?.id ?? '' }, true);
    } catch { setFailed(true); }
  };
  const changeShape = (edit: (draft: OmmlDraft, structureId: string) => OmmlDraft) => {
    const target = materializeOmmlNavigation(current.current.draft, current.current.fieldId, false);
    const draft = edit(target.draft, target.structureId ?? target.fieldId);
    const nextFields = ommlInputFields(draft);
    const next = nextFields.find(item => item.id === target.fieldId)
      ?? nextFields[Math.max(0, Math.min(fieldIndex, nextFields.length - 1))] ?? nextFields[0];
    if (next) focusRequest.current = { id: next.id, edge: 'end' };
    update({ draft, fieldId: next?.id ?? '' });
  };
  const selectField = (next: OmmlField, edge: 'start' | 'end' | 'all' = 'all') => {
    if (composing.current) return;
    focusRequest.current = { id: next.id, edge };
    history.current.fieldId = undefined;
    update({ ...current.current, fieldId: next.id });
  };
  const moveField = (direction: number, edge: 'start' | 'end' | 'all' = 'all') => {
    const next = visibleFields[fieldIndex + direction];
    if (!next) return false;
    selectField(next, edge);
    return true;
  };
  const moveAcrossBoundary = (direction: -1 | 1) => {
    if (!field || composing.current) return false;
    const path = field.structure?.path;
    const siblings = path && fields.filter(item => path.every((part, index) => item.path[index] === part));
    const edge = direction > 0 ? siblings?.at(-1) : siblings?.[0];
    if (edge?.id === field.id) {
      try {
        const result = leaveOmmlStructure(current.current.draft, field.id, direction);
        if (result) {
          focusRequest.current = { id: result.fieldId, start: result.selectionStart, end: result.selectionEnd };
          // An empty insertion point beside a structure is a caret, not an
          // edit. Keep it in the projection until typing supplies content.
          // Merely moving out and pressing Enter must not create history or
          // rewrite the imported equation with extra empty runs.
          update({ draft: result.draft, fieldId: result.fieldId, content: current.current.content ?? current.current }, false, true);
          return true;
        }
      } catch { setFailed(true); return true; }
    }
    return moveField(direction, direction > 0 ? 'start' : 'end');
  };
  const entered = useRef(false);
  useLayoutEffect(() => {
    if (entered.current || !surface.current) return;
    entered.current = true;
    if (!entryPoint) return;
    const targets = Array.from(surface.current.querySelectorAll('[data-omml-field]'));
    let nearest: Element | undefined, distance = Infinity;
    for (const target of targets) {
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const value = Math.max(rect.left - entryPoint.x, entryPoint.x - rect.right, 0)
        + Math.max(rect.top - entryPoint.y, entryPoint.y - rect.bottom, 0) * 2;
      if (value < distance) { nearest = target; distance = value; }
    }
    const chosen = fields.find(item => item.id === nearest?.getAttribute('data-omml-field'));
    if (chosen && nearest) {
      const offset = Math.min(chosen.value.length, equationOffsetAtPoint(nearest, entryPoint.x, entryPoint.y));
      focusRequest.current = { id: chosen.id, start: offset, end: offset };
      const next = { ...current.current, fieldId: chosen.id };
      current.current = next;
      setState(next);
    }
  }, [entryPoint, fields]);
  const undo = (redo = false) => {
    if (locked || composing.current) return;
    const from = redo ? history.current.future : history.current.past;
    const to = redo ? history.current.past : history.current.future;
    const next = from.pop();
    if (!next) return;
    to.push(current.current.content ?? current.current);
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
      const target = materializeOmmlNavigation(current.current.draft, field.id);
      const result = insertOmmlTemplate(target.draft, target.fieldId, template,
        value?.selectionStart ?? undefined, value?.selectionEnd ?? undefined);
      focusRequest.current = { id: result.fieldId, edge: 'end' };
      update({ draft: result.draft, fieldId: result.fieldId });
    } catch { setFailed(true); }
  };
  const removeStructure = () => {
    if (!field || locked || composing.current) return;
    try {
      const target = materializeOmmlNavigation(current.current.draft, field.id, false);
      const result = removeOmmlStructure(target.draft, target.structureId ?? target.fieldId);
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
      const applied = await commitDocxEquation(capture, remove ? null : serializeOmml(current.current.content?.draft ?? current.current.draft));
      // A host can move while the native operation settles. Its new editor
      // may already hold another draft under the same document identity.
      if (useUiStore.getState().drafts[key] === submittedDraft) useUiStore.getState().setDraft(key, '');
      if (alive.current) onApplied(applied);
    } catch { if (alive.current) setFailed(true); }
    finally { commitInFlight.current = false; if (alive.current) setApplying(false); }
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'enter') { event.preventDefault(); if (dirty) void apply(); else onApplied(capture); }
      else if (key === 'z' || (key === 'y' && !event.shiftKey)) {
        event.preventDefault();
        undo(key === 'y' || event.shiftKey);
      }
    }
  };
  const roleLabel = (item: OmmlField) => t(`docxEquation.field.${item.role}`);
  const property = (name: string, value: string) => {
    if (!field || locked) return;
    try { changeShape((draft, structureId) => setOmmlProperty(draft, structureId, name, value)); }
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
    const nextState = { draft: next, fieldId: ommlInputFields(next)[0]?.id ?? '' };
    setOrigin(equationDraftOrigin(capture));
    setFailed(false);
    history.current = { past: [], future: [], at: 0 };
    current.current = nextState;
    focusRequest.current = { id: nextState.fieldId, edge: 'end' };
    setState(nextState);
    useUiStore.getState().setDraft(key, '');
    setHistoryVersion(value => value + 1);
  };

  const inlineInput = <span className="docx-equation-input-wrap">
    <span className="docx-equation-input-sizer" aria-hidden="true">{field?.value || '□'}</span>
    <input ref={input} id={`${id}-input`} type="text" size={1} className="docx-equation-inline-input" data-docx-equation-input
      aria-label={field ? roleLabel(field) : t('docxEquation.fields')} aria-describedby={`${id}-hint`}
      autoComplete="off" autoCapitalize="off" spellCheck={false} value={field?.value ?? ''} disabled={locked}
      placeholder="□" onChange={event => editText(event.target.value,
        event.target.selectionStart ?? event.target.value.length, event.target.selectionEnd ?? event.target.value.length)}
      onCompositionStart={() => { composing.current = true; compositionStart.current = current.current; }}
      onCompositionEnd={event => {
        const start = compositionStart.current;
        const startField = start && ommlFields(start.draft).find(item => item.id === start.fieldId);
        const finalValue = event.currentTarget.value;
        const selectionStart = event.currentTarget.selectionStart ?? finalValue.length;
        const selectionEnd = event.currentTarget.selectionEnd ?? selectionStart;
        const unchanged = start && startField?.value === finalValue;
        // Browsers can deliver the final input event after compositionend.
        // Capture it while composition still groups this as one history step.
        if (!unchanged) editText(finalValue, selectionStart, selectionEnd);
        composing.current = false;
        compositionStart.current = null;
        // Cancelling an IME candidate restores the exact pre-composition
        // tree, including a transient caret and an originally empty slot.
        if (unchanged) {
          current.current = start;
          persist(start);
        } else if (start && start.draft !== current.current.draft) {
          history.current.past.push(start.content ?? start);
          history.current.future = [];
          trimHistory(history.current);
          history.current.fieldId = undefined;
          setHistoryVersion(value => value + 1);
        }
        focusRequest.current = { id: current.current.fieldId, start: selectionStart, end: selectionEnd };
        // Leave the stable composition projection only after the IME has
        // finished. Empty slots may have acquired a new run/field identity.
        setState({ ...current.current });
      }}
      onKeyDown={event => {
        if (!field || locked || event.nativeEvent.isComposing || event.keyCode === 229 || composing.current
          || event.ctrlKey || event.metaKey || event.altKey) return;
        const element = event.currentTarget;
        if (event.key === ' ' && !event.shiftKey) {
          try {
            const target = materializeOmmlNavigation(current.current.draft, field.id);
            const result = expandOmmlShortcut(target.draft, target.fieldId,
              element.selectionStart ?? field.value.length, element.selectionEnd ?? field.value.length);
            if (result) {
              event.preventDefault();
              focusRequest.current = { id: result.fieldId, start: result.selectionStart, end: result.selectionEnd };
              update({ draft: result.draft, fieldId: result.fieldId });
            }
          } catch { event.preventDefault(); setFailed(true); }
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (dirty) void apply(); else onApplied(capture);
        } else if (event.key === 'Tab') {
          event.preventDefault();
          if (!moveField(event.shiftKey ? -1 : 1) && visibleFields.length) selectField(visibleFields[event.shiftKey ? visibleFields.length - 1 : 0]);
        } else if (event.key === 'ArrowLeft' && !event.shiftKey && element.selectionStart === 0 && element.selectionEnd === 0
          && moveAcrossBoundary(-1)) event.preventDefault();
        else if (event.key === 'ArrowRight' && !event.shiftKey && element.selectionStart === field.value.length
          && element.selectionEnd === field.value.length && moveAcrossBoundary(1)) event.preventDefault();
        else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey
          && moveField(event.key === 'ArrowUp' ? -1 : 1)) event.preventDefault();
      }} />
  </span>;

  return <>
    {host && createPortal(<section ref={inlineRef} className="docx-equation-inline nodrag nopan nowheel"
      data-docx-equation-editor data-docx-equation-inline data-type-surface="native-document"
      aria-label={t(capture.sourceXml ? 'docxEquation.edit' : 'docxEquation.insert')}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => { keyDown(event); if (event.key !== 'Escape') event.stopPropagation(); }}>
      <div ref={surface} className="docx-equation-preview" data-docx-equation-preview data-cursor="text"
        role="group" aria-label={t('docxEquation.preview')}
        onPointerDown={event => {
          // A second click inside the active input keeps the browser's own
          // character placement and drag selection. Other slots move this
          // same native input into the selected numerator, script or cell.
          if (event.target instanceof Element && event.target.closest('input')) return;
          const target = (event.target as Element).closest('[data-omml-field]');
          const chosen = visibleFields.find(item => item.id === target?.getAttribute('data-omml-field'));
          if (chosen && target && !locked && !composing.current) {
            event.preventDefault();
            const offset = equationOffsetAtPoint(target, event.clientX, event.clientY);
            focusRequest.current = { id: chosen.id, start: offset, end: offset };
            history.current.fieldId = undefined;
            update({ ...current.current, fieldId: chosen.id });
          }
        }}>
        <DocxEquationSurface
          mathml={composing.current && compositionStart.current
            ? ommlPreview(compositionStart.current.draft, compositionStart.current.fieldId).mathml : preview.mathml}
          fieldId={composing.current && compositionStart.current ? compositionStart.current.fieldId : field?.id ?? ''}
          input={inlineInput} />
      </div>
    </section>, host)}
    <section className="docx-equation-editor" data-docx-equation-tools aria-labelledby={`${id}-title`} onKeyDown={keyDown}>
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
    {field && <div className="docx-equation-field-navigation" role="group" aria-label={t('docxEquation.fields')}>
      <span className="text-meta">{roleLabel(field)}</span>
      <button type="button" className="native-document-tool" aria-label={t('docxEquation.previousField')} disabled={locked || fieldIndex < 1}
        onPointerDown={event => event.preventDefault()} onClick={() => moveField(-1)}><ChevronLeft size={16} /></button>
      <span className="text-meta">{fieldIndex + 1} / {visibleFields.length}</span>
      <button type="button" className="native-document-tool" aria-label={t('docxEquation.nextField')} disabled={locked || fieldIndex >= visibleFields.length - 1}
        onPointerDown={event => event.preventDefault()} onClick={() => moveField(1)}><ChevronRight size={16} /></button>
    </div>}
    <details className="docx-equation-options">
      <summary>{t('docxEquation.options')}</summary>
    <div className="docx-equation-properties">
      <label>{t('docxEquation.placement')}<select className="native-document-select" data-docx-equation-placement disabled={locked}
        value={ommlPlacement(state.draft)} onChange={event => {
          try { changeShape(draft => setOmmlPlacement(draft, event.target.value as 'inline' | 'display')); }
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
            try { changeShape((draft, structureId) => resizeOmmlMatrix(draft, structureId,
              name === 'rows' ? value : structure?.rows ?? 1, name === 'columns' ? value : structure?.columns ?? 1)); }
            catch { setFailed(true); }
          }} /></label>)}</>}
      {structure && <button type="button" className="native-document-text-action" data-docx-remove-structure disabled={locked}
        data-tooltip={t('docxEquation.removeStructureHint')}
        onPointerDown={event => event.preventDefault()} onClick={removeStructure}>{t('docxEquation.removeStructure')}</button>}
    </div>
    </details>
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
    </section>
  </>;
}
