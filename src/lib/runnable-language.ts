import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { diskStorageNamespace } from './disk-storage';
import { browserNamespace } from './managed-document-file';

export interface PythonLanguageContext {
  projectKey: string;
  documentId: string;
  pythonPath?: string;
}

export interface CodeDiagnostic {
  message: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  severity: 'error' | 'warning' | 'information';
  code?: string;
}

export interface PythonAnalysis {
  provider: 'pyright' | 'python-ast';
  diagnostics: CodeDiagnostic[];
  degraded?: boolean;
  scope?: 'local';
}

interface ProtocolRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

interface CompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | { kind: string; value: string };
  sortText?: string;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: { newText: string; range?: ProtocolRange; insert?: ProtocolRange; replace?: ProtocolRange };
  additionalTextEdits?: { newText: string; range: ProtocolRange }[];
}

async function requestLanguage<T>(op: 'diagnose' | 'complete', source: string, context: PythonLanguageContext,
  signal: AbortSignal, position?: { line: number; column: number }): Promise<T> {
  const namespace = diskStorageNamespace();
  const response = await fetch('/__thoughtdag_run', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json', 'x-thoughtdag-run': '1' },
    body: JSON.stringify({
      op, source, canvasId: context.projectKey, documentId: context.documentId,
      pythonPath: context.pythonPath,
      namespace: namespace === 'browser' ? browserNamespace() : namespace, ...position,
    }),
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Python language service is unavailable.');
  }
  return response.json() as Promise<T>;
}

export async function diagnosePython(source: string, context: PythonLanguageContext, signal: AbortSignal): Promise<PythonAnalysis> {
  const result = await requestLanguage<PythonAnalysis>('diagnose', source, context, signal);
  if (!['pyright', 'python-ast'].includes(result.provider) || !Array.isArray(result.diagnostics)) {
    throw new Error('Invalid Python analysis response.');
  }
  return {
    ...result,
    diagnostics: result.diagnostics.filter(item => typeof item.message === 'string'
      && Number.isInteger(item.line) && item.line > 0 && Number.isInteger(item.column) && item.column > 0
      && ['error', 'warning', 'information'].includes(item.severity)),
  };
}

export function diagnosticMarkers(monaco: typeof Monaco, diagnostics: CodeDiagnostic[]): Monaco.editor.IMarkerData[] {
  return diagnostics.map(item => ({
    message: item.message, source: 'Python', code: item.code,
    severity: item.severity === 'error' ? monaco.MarkerSeverity.Error
      : item.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
    startLineNumber: item.line, startColumn: item.column,
    endLineNumber: item.endLine ?? item.line, endColumn: item.endColumn ?? item.column + 1,
  }));
}

const contexts = new Map<string, PythonLanguageContext>();
let registered = false;

/** Bind completion to each active editor's workspace and interpreter. A
 * global language provider must never query another canvas's environment. */
export function bindPythonCompletions(monaco: typeof Monaco, model: Monaco.editor.ITextModel, context: PythonLanguageContext): () => void {
  const key = model.uri.toString();
  contexts.set(key, context);
  if (!registered) {
    registered = true;
    const kinds = monaco.languages.CompletionItemKind;
    const mappedKinds = [kinds.Text, kinds.Text, kinds.Method, kinds.Function, kinds.Constructor,
      kinds.Field, kinds.Variable, kinds.Class, kinds.Interface, kinds.Module, kinds.Property,
      kinds.Unit, kinds.Value, kinds.Enum, kinds.Keyword, kinds.Snippet, kinds.Color, kinds.File,
      kinds.Reference, kinds.Folder, kinds.EnumMember, kinds.Constant, kinds.Struct, kinds.Event,
      kinds.Operator, kinds.TypeParameter];
    const range = (value: ProtocolRange): Monaco.IRange => ({
      startLineNumber: value.start.line + 1, startColumn: value.start.character + 1,
      endLineNumber: value.end.line + 1, endColumn: value.end.character + 1,
    });
    monaco.languages.registerCompletionItemProvider('python', {
      triggerCharacters: ['.'],
      async provideCompletionItems(current, position, _request, token) {
        const context = contexts.get(current.uri.toString());
        if (!context || token.isCancellationRequested) return { suggestions: [] };
        const version = current.getVersionId();
        const controller = new AbortController();
        const cancellation = token.onCancellationRequested(() => controller.abort());
        try {
          const result = await requestLanguage<{ items: CompletionItem[]; isIncomplete?: boolean }>('complete', current.getValue(), context,
            controller.signal, { line: position.lineNumber, column: position.column });
          if (token.isCancellationRequested || current.isDisposed() || current.getVersionId() !== version) return { suggestions: [] };
          const word = current.getWordUntilPosition(position);
          const wordRange = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
            startColumn: word.startColumn, endColumn: word.endColumn };
          return {
            incomplete: Boolean(result.isIncomplete),
            suggestions: (Array.isArray(result.items) ? result.items : []).filter(item => typeof item.label === 'string').map(item => ({
              label: item.label, kind: mappedKinds[item.kind ?? 1] ?? kinds.Text,
              detail: item.detail,
              // Runtime-provided text is deliberately never trusted HTML.
              documentation: typeof item.documentation === 'string' ? item.documentation : item.documentation?.value,
              sortText: item.sortText, filterText: item.filterText,
              insertText: item.textEdit?.newText ?? item.insertText ?? item.label,
              insertTextRules: item.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              range: item.textEdit?.range ? range(item.textEdit.range)
                : item.textEdit?.replace ? range(item.textEdit.replace) : wordRange,
              additionalTextEdits: item.additionalTextEdits?.map(edit => ({ range: range(edit.range), text: edit.newText })),
            })),
          };
        } catch { return { suggestions: [] }; }
        finally { cancellation.dispose(); }
      },
    });
  }
  return () => { if (contexts.get(key) === context) contexts.delete(key); };
}
