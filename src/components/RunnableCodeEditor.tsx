import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import hljs from 'highlight.js/lib/core';
import python from 'highlight.js/lib/languages/python';
import bash from 'highlight.js/lib/languages/bash';
import { fmt, useT } from '../i18n';
import { bindPythonCompletions, diagnosePython, diagnosticMarkers } from '../lib/runnable-language';
import type { CodeDiagnostic, PythonAnalysis } from '../lib/runnable-language';
import { runnableCodePreview } from '../lib/runnable-preview';
import { handleDismissableLayerKeyDown } from '../lib/use-dismissable-layer';
import { isPlainEditorPress } from '../lib/editor-focus';
import './RunnableCodeEditor.css';

hljs.registerLanguage('python', python);
hljs.registerLanguage('bash', bash);

export interface RunnableCodeEditorProps {
  source: string;
  onChange: (source: string) => void;
  readOnly?: boolean;
  language?: 'python' | 'shell';
  pythonPath?: string;
  /** The canvas id; used only for local analysis of its workspace. */
  projectKey?: string;
  documentId?: string;
  languageContext?: 'local' | 'remote';
  onSave?: () => void;
  ariaLabel?: string;
  className?: string;
  autoFocus?: boolean;
}

interface ActiveEditor {
  monaco: typeof Monaco;
  instance: Monaco.editor.IStandaloneCodeEditor;
  model: Monaco.editor.ITextModel;
}

/** Draft ownership, save/cancel actions and outside dismissal stay in the
 * enclosing edit boundary. Mounting/unmounting never commits a source. */
export default function RunnableCodeEditor({
  source, onChange, readOnly = false, language = 'python', pythonPath, projectKey, documentId,
  languageContext = 'local', onSave, ariaLabel, className = '', autoFocus = true,
}: RunnableCodeEditorProps) {
  const t = useT();
  const reactId = useId();
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ source, onChange, onSave, autoFocus });
  latest.current = { source, onChange, onSave, autoFocus };
  const composing = useRef(false);
  const lastKeyWasComposing = useRef(false);
  const active = useRef<ActiveEditor | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [analysis, setAnalysis] = useState<PythonAnalysis | null>(null);
  const [checkState, setCheckState] = useState<'idle' | 'checking' | 'ready' | 'unavailable'>('idle');
  const label = ariaLabel ?? t(language === 'shell' ? 'runnable.command' : 'runnable.code');
  const preview = useMemo(() => readOnly ? runnableCodePreview(source) : null, [source, readOnly]);
  const code = useMemo(() => preview ? hljs.highlight(preview.source, { language: language === 'shell' ? 'bash' : 'python', ignoreIllegals: true }).value : '',
    [preview, language]);

  useEffect(() => {
    if (readOnly || !host.current) return;
    let disposed = false;
    const resources: (() => void)[] = [];
    const teardown = () => {
      for (const dispose of resources.splice(0).reverse()) {
        try { dispose(); }
        catch (reason) { if (import.meta.env.DEV) console.warn('[RunnableCodeEditor] Editor cleanup failed.', reason); }
      }
    };
    setLoadState('loading');
    void import('../lib/runnable-monaco').then(({ monaco, syncCodeEditorAppearance }) => {
      if (disposed || !host.current) return;
      const element = host.current;
      const uri = monaco.Uri.parse(`thoughtdag-editor://draft/${encodeURIComponent(reactId)}.${language === 'python' ? 'py' : 'sh'}`);
      const model = monaco.editor.createModel(latest.current.source, language, uri);
      resources.push(() => model.dispose());
      model.updateOptions({ tabSize: 4, insertSpaces: true });
      const instance = monaco.editor.create(element, {
        model, ariaLabel: label, automaticLayout: true, minimap: { enabled: false },
        lineNumbers: 'on', lineNumbersMinChars: 3, glyphMargin: false,
        scrollBeyondLastLine: false, scrollBeyondLastColumn: 4, wordWrap: 'off',
        contextmenu: false, overviewRulerLanes: 0, hideCursorInOverviewRuler: true,
        renderLineHighlight: 'line', roundedSelection: false, folding: true,
        stickyScroll: { enabled: false }, fontLigatures: false,
        tabCompletion: 'on', autoIndent: 'full', detectIndentation: false,
        largeFileOptimizations: true, maxTokenizationLineLength: 2000,
        bracketPairColorization: { enabled: false },
        fixedOverflowWidgets: false, allowOverflow: false,
        scrollbar: { alwaysConsumeMouseWheel: true },
        padding: { top: 8, bottom: 8 },
      });
      resources.push(() => instance.dispose());
      active.current = { monaco, instance, model };
      resources.push(() => {
        if (active.current?.instance === instance) active.current = null;
        monaco.editor.setModelMarkers(model, 'thoughtdag-python', []);
      });
      for (const disposable of [
        instance.onDidChangeModelContent(() => latest.current.onChange(model.getValue())),
        instance.onDidCompositionStart(() => { composing.current = true; }),
        instance.onDidCompositionEnd(() => { composing.current = false; }),
      ]) resources.push(() => disposable.dispose());
      // Inner find/suggest/snippet gestures get first refusal. With no inner
      // layer, route Escape through the app's single dismissal stack.
      instance.addCommand(monaco.KeyCode.Escape, () => {
        if (composing.current || lastKeyWasComposing.current) return;
        handleDismissableLayerKeyDown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      }, 'editorTextFocus && !findWidgetVisible && !suggestWidgetVisible && !parameterHintsVisible && !inSnippetMode && !editorHasMultipleSelections && !hoverVisible');
      syncCodeEditorAppearance(element, instance);
      const observer = new MutationObserver(() => syncCodeEditorAppearance(element, instance));
      resources.push(() => observer.disconnect());
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
      const resize = new ResizeObserver(() => syncCodeEditorAppearance(element, instance));
      resources.push(() => resize.disconnect());
      resize.observe(element);
      // Autofocus only follows this explicit editor activation. Moving or
      // resizing the node never recreates the model or steals the caret.
      if (latest.current.autoFocus) instance.focus();
      setLoadState('ready');
    }).catch(reason => {
      teardown();
      if (!disposed) {
        if (import.meta.env.DEV) console.warn('[RunnableCodeEditor] Editor initialization failed.', reason);
        setLoadState('failed');
      }
    });
    return () => { disposed = true; teardown(); };
    // Callback and draft updates must not remount a live text model.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, language, reactId]);

  useEffect(() => {
    const current = active.current;
    if (!current || current.model.isDisposed() || current.model.getValue() === source) return;
    const selection = current.instance.getSelection();
    current.model.pushEditOperations([], [{ range: current.model.getFullModelRange(), text: source }], () => selection ? [selection] : []);
  }, [source, loadState]);

  useEffect(() => { active.current?.instance.updateOptions({ ariaLabel: label }); }, [label, loadState]);

  useEffect(() => {
    const current = active.current;
    if (!current || loadState !== 'ready' || readOnly || language !== 'python' || !projectKey) return;
    return bindPythonCompletions(current.monaco, current.model, { projectKey, documentId: documentId ?? reactId, pythonPath });
  }, [loadState, readOnly, language, projectKey, documentId, reactId, pythonPath]);

  useEffect(() => {
    if (readOnly || language !== 'python' || !projectKey) { setAnalysis(null); setCheckState('idle'); return; }
    const controller = new AbortController();
    setCheckState('checking');
    setAnalysis(null);
    const current = active.current;
    if (current) current.monaco.editor.setModelMarkers(current.model, 'thoughtdag-python', []);
    const timer = window.setTimeout(() => {
      void diagnosePython(source, { projectKey, documentId: documentId ?? reactId, pythonPath }, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        setAnalysis(result); setCheckState('ready');
        const editor = active.current;
        if (editor && editor.model.getValue() === source) editor.monaco.editor.setModelMarkers(editor.model, 'thoughtdag-python', diagnosticMarkers(editor.monaco, result.diagnostics));
      }).catch(() => {
        if (!controller.signal.aborted) { setAnalysis(null); setCheckState('unavailable'); }
      });
    }, 450);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [source, readOnly, language, projectKey, documentId, reactId, pythonPath, loadState]);

  const locate = (diagnostic: CodeDiagnostic) => {
    const instance = active.current?.instance;
    if (!instance) return;
    instance.setPosition({ lineNumber: diagnostic.line, column: diagnostic.column });
    instance.revealLineInCenterIfOutsideViewport(diagnostic.line);
    instance.focus();
  };

  if (readOnly) return <div className={`runnable-code-preview nodrag nowheel nopan text-body ${className}`} data-cursor="text"
    data-runnable-source-view aria-label={label} tabIndex={0}
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
    <pre className="runnable-code-line-numbers" aria-hidden="true">{Array.from({ length: preview?.lineCount ?? 1 }, (_, index) => index + 1).join('\n')}</pre>
    <pre className="runnable-code-preview-source"><code dangerouslySetInnerHTML={{ __html: code || ' ' }} /></pre>
    {preview?.truncated && <p data-type-surface="material-control" data-node-control className="runnable-code-preview-notice text-control text-ink-muted" role="status" data-runnable-preview-truncated>{t('runnable.previewTruncated')}</p>}
  </div>;

  return <div className={`runnable-code-editor nodrag nowheel nopan text-body ${className}`} data-runnable-code-editor data-editor="body"
    data-editor-border="line" data-cursor={loadState === 'loading' ? 'neutral' : 'text'}
    onMouseDown={event => {
      if (loadState === 'loading' || event.target !== event.currentTarget || !isPlainEditorPress(event)) return;
      event.preventDefault();
      if (active.current) active.current.instance.focus();
      else event.currentTarget.querySelector<HTMLTextAreaElement>('[data-runnable-source-fallback]')?.focus({ preventScroll: true });
    }}
    onCompositionStartCapture={() => { composing.current = true; }}
    onCompositionEndCapture={() => { composing.current = false; }}
    onContextMenu={event => event.stopPropagation()}
    onKeyDownCapture={event => {
      lastKeyWasComposing.current = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
      if (lastKeyWasComposing.current || composing.current) return;
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && latest.current.onSave) {
        event.preventDefault(); event.stopPropagation(); latest.current.onSave();
      }
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !composing.current) handleDismissableLayerKeyDown(event.nativeEvent);
      // Text navigation and Delete belong to the editor, including fallback.
      event.stopPropagation();
    }}>
    <div className="runnable-code-editor-body">
      <div ref={host} data-runnable-source className="runnable-monaco-host text-body" data-cursor="text" />
      {loadState === 'loading' && <div className="runnable-code-loading text-control" role="status">{t('runnable.editorLoading')}</div>}
      {loadState === 'failed' && <textarea data-editor="prose" className="runnable-code-fallback text-body" aria-label={label} data-runnable-source-fallback
        spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" autoFocus={autoFocus}
        value={source} onChange={event => onChange(event.target.value)} />}
    </div>
    {loadState === 'failed' && <p data-type-surface="material-control" data-node-control className="runnable-code-service text-control text-ink-muted" role="status" data-cursor="native">{t('runnable.editorUnavailable')}</p>}
    {language === 'python' && <div data-type-surface="material-control" data-node-control className="runnable-code-service text-control" data-runnable-analysis={checkState} data-cursor="native">
      <p className="text-ink-muted" role="status" aria-description={t('runnable.analysisHint')}>
        {!projectKey || checkState === 'unavailable' ? t('runnable.checkUnavailable') : checkState === 'checking' ? t('runnable.checking')
          : analysis?.provider === 'python-ast' ? t('runnable.syntaxOnly') : analysis?.diagnostics.length
            ? fmt(t('runnable.checkSummary'), { count: analysis.diagnostics.length }) : t('runnable.checked')}
      </p>
      {languageContext === 'remote' && <p className="text-ink-muted" data-runnable-analysis-scope="local">{t('runnable.localAnalysis')}</p>}
      {!!analysis?.diagnostics.length && <details className="runnable-code-diagnostics" data-runnable-diagnostics>
        <summary>{t('runnable.diagnostics')}</summary>
        <ul>{analysis.diagnostics.map((diagnostic, index) => <li key={`${diagnostic.line}:${diagnostic.column}:${index}`}>
          <button type="button" onClick={() => locate(diagnostic)}
            className={diagnostic.severity === 'error' ? 'text-danger' : 'text-ink-muted'}>
            <span className="text-meta">{fmt(t('runnable.diagnosticLocation'), { line: diagnostic.line, column: diagnostic.column })}</span>
            <span>{diagnostic.message}</span>
          </button>
        </li>)}</ul>
      </details>}
    </div>}
  </div>;
}
