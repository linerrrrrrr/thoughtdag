import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { canvasFunctionAdapter } from '../lib/canvas-function-styles';
import type { DesignRule, RuleContext } from '../lib/design-rule-catalog';
import type { CanvasFunctionDocument } from '../lib/function-preferences';
import FunctionCurveEditor from './FunctionCurveEditor.tsx';
import type { FunctionCurveEditorLabels, FunctionCurveEditorView } from './FunctionCurveEditor.tsx';
import PropertyPreview from './ui/PropertyPreview';
import {
  activeDefinition, evaluateDefinition, functionChart, functionHandles, functionSource,
  isFunctionDirty, reduceFunctionSession, refreshFunctionSession, restoreFunctionDraft, serializeFunctionDraft,
} from '../lib/function-editor-model.ts';
import type { EditorProblem, FunctionDefinition, FunctionEditAction, FunctionRuleProfile } from '../lib/function-editor-model.ts';

export interface FunctionEditorControllerCopy {
  applied: string;
  externalChange: string;
  failed: (message: string) => string;
  problem: (problem: EditorProblem) => string;
  handle: (key: string) => string;
}
export interface FunctionEditorControllerProps {
  profile: FunctionRuleProfile;
  title: string;
  selector?: ReactNode;
  controls?: ReactNode;
  renderMeasurement?: (context: RuleContext) => ReactNode;
  applied: FunctionDefinition | null;
  baseline: string;
  initialDraft?: string;
  labels: FunctionCurveEditorLabels;
  copy: FunctionEditorControllerCopy;
  onDraftChange: (raw: string) => void;
  /** Synchronously commit the current rule to appSettings/store; the existing host owns async disk flushing. */
  onApply: (next: FunctionDefinition | null, expectedSource: string, zoom: number) => string;
  onRecenterPreview: () => void;
  onResetPreview: () => void;
  canResetPreview: boolean;
  preview: {
    rule: DesignRule;
    document: CanvasFunctionDocument;
    context: RuleContext;
    pan: { x: number; y: number };
    onPan: (pan: { x: number; y: number }) => void;
    onSelectRule: (id: string) => void;
  };
}

/** Mount with key=profile.id; the host retains per-rule drafts when navigating or closing settings. */
export default function FunctionEditorController(props: FunctionEditorControllerProps) {
  const { profile, title, applied, baseline, initialDraft, labels, copy, onDraftChange, onApply, preview } = props;
  const [saved, setSaved] = useState(() => restoreFunctionDraft(profile, initialDraft, applied, baseline));
  const latest = useRef(saved);
  const [notice, setNotice] = useState('');
  const [playing, setPlaying] = useState(false);
  const session = refreshFunctionSession(profile, saved, applied, baseline);
  const dispatch = (action: FunctionEditAction) => {
    const before = refreshFunctionSession(profile, latest.current, applied, baseline);
    const next = reduceFunctionSession(profile, before, action);
    latest.current = next;
    // Capture cancellation and navigation can occur before React renders again.
    onDraftChange(serializeFunctionDraft(next));
    setSaved(next);
  };

  const currentProfile = session.gesture?.profile ?? profile;
  const definition = activeDefinition(currentProfile, session);
  const chart = functionChart(currentProfile, session);
  const dirty = isFunctionDirty(session);
  const externalChange = baseline !== session.baseline;
  const appliedText = `f(z) = ${functionSource(session.applied ?? currentProfile.defaultDefinition)}`;
  const canRevert = dirty || !!session.error || session.text !== appliedText || externalChange;
  const previewValue = evaluateDefinition(currentProfile, definition, session.zoom);
  const fallback = evaluateDefinition(currentProfile, currentProfile.fallbackDefinition ?? currentProfile.defaultDefinition, session.zoom);
  const value = previewValue.ok ? previewValue.value : fallback.ok ? fallback.value : currentProfile.minOutput;
  const { context, document, ...previewProps } = preview;
  const adapters = new Map([[session.zoom, canvasFunctionAdapter(document, context, { id: profile.id, value, zoom: session.zoom })]]);
  const resolve = (id: string, zoom: number) => {
    let adapter = adapters.get(zoom);
    if (!adapter) {
      const evaluated = evaluateDefinition(currentProfile, definition, zoom);
      const defaultValue = evaluateDefinition(currentProfile, currentProfile.fallbackDefinition ?? currentProfile.defaultDefinition, zoom);
      const sampled = evaluated.ok ? evaluated.value : defaultValue.ok ? defaultValue.value : currentProfile.minOutput;
      adapter = canvasFunctionAdapter(document, context, { id: profile.id, value: sampled, zoom });
      adapters.set(zoom, adapter);
    }
    return adapter.resolve(id, zoom);
  };
  const previewContext = { ...context, zoom: session.zoom, resolve };
  const view: FunctionCurveEditorView = {
    expressionText: session.text,
    error: session.error ? copy.problem(session.error) : null,
    previewError: previewValue.ok ? null : copy.problem({ code: 'expression', message: previewValue.error.message,
      reason: previewValue.error.code, position: previewValue.error.position }),
    previewValue: value,
    formulaOpen: session.formulaOpen,
    controlPoints: functionHandles(currentProfile, definition, session.zoom).map(point => ({ ...point, label: copy.handle(point.label) })),
    samples: chart.samples,
    domain: chart.domain,
    zoom: session.zoom,
    dirty,
    canApply: dirty && !session.error && previewValue.ok && !session.gesture && !externalChange,
    canRevert,
    status: externalChange ? copy.externalChange :
      (dirty && notice === copy.applied ? undefined : notice || undefined),
  };
  const apply = () => {
    if (!view.canApply) return;
    const next = structuredClone(session.draft);
    const text = session.text;
    setNotice('');
    try {
      const appliedBaseline = onApply(next, baseline, session.zoom);
      dispatch({ type: 'acknowledge', definition: next, baseline: appliedBaseline, capturedText: text, capturedDraft: next });
      setNotice(copy.applied);
    } catch (error) {
      setNotice(copy.failed(error instanceof Error ? error.message : String(error)));
    }
  };
  return <FunctionCurveEditor propertyId={profile.id} capability="source"
    title={title} selector={props.selector} controls={props.controls} measurement={props.renderMeasurement?.(previewContext)}
    view={view} labels={labels}
    preview={<PropertyPreview {...previewProps} context={previewContext} zoom={session.zoom * 100}
      onZoom={percent => { setPlaying(false); dispatch({ type: 'zoom', zoom: percent / 100 }); }} />}
    playing={playing} onPlayingChange={setPlaying} onRecenterPreview={props.onRecenterPreview}
    onResetPreview={() => { props.onResetPreview(); dispatch({ type: 'zoom', zoom: 1 }); }}
    canResetPreview={props.canResetPreview || session.zoom !== 1}
    onFormulaOpen={open => dispatch({ type: 'formula', open })}
    editing={{
      onTextChange: text => { setNotice(''); dispatch({ type: 'text', text }); },
      onGestureStart: handleId => { setPlaying(false); setNotice(''); dispatch({ type: 'begin', handleId }); },
      onHandleChange: (handleId, point) => dispatch({ type: 'move', handleId, point }),
      onHandleNudge: (handleId, command) => dispatch({ type: 'nudge', handleId, command }),
      onGestureEnd: () => dispatch({ type: 'end' }),
      onGestureCancel: () => dispatch({ type: 'cancel' }),
      onReset: () => { setNotice(''); dispatch({ type: 'reset' }); },
      onRevert: () => { setNotice(''); dispatch({ type: 'acknowledge', definition: applied, baseline }); },
      onApply: apply,
    }}
    onZoomChange={zoom => { setPlaying(false); dispatch({ type: 'zoom', zoom }); }}
    onPlaybackZoom={zoom => dispatch({ type: 'zoom', zoom })} />;
}
