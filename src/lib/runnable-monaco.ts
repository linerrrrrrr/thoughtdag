import * as monaco from 'monaco-editor/editor/editor.api.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/editor/contrib/snippet/browser/snippetController2.js';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/indentation/browser/indentation.js';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js';
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js';
import 'monaco-editor/editor/contrib/tokenization/browser/tokenization.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/shell/register.js';

globalThis.MonacoEnvironment = {
  ...globalThis.MonacoEnvironment,
  getWorker: () => new EditorWorker(),
};

/** This module is imported only by an active editor. The core, syntax
 * grammars and worker stay out of resting cards and the initial bundle. */
export { monaco };

let themeSignature = '';
const fontSignatures = new WeakMap<monaco.editor.IStandaloneCodeEditor, string>();

export function syncCodeEditorAppearance(host: HTMLElement, instance: monaco.editor.IStandaloneCodeEditor) {
  const style = getComputedStyle(host);
  const color = (name: string, fallback: string) => {
    const value = style.getPropertyValue(name).trim();
    if (/^#[\da-f]{3,8}$/i.test(value)) return value;
    const rgb = value.match(/^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/);
    return rgb ? '#' + rgb.slice(1).map(item => Number(item).toString(16).padStart(2, '0')).join('') : fallback;
  };
  const dark = document.documentElement.dataset.theme === 'dark';
  const ink = color('--color-ink', dark ? '#E9EDF4' : '#202632');
  const muted = color('--color-ink-muted', dark ? '#BAC3D2' : '#515E70');
  const background = color('--color-wash', dark ? '#2B3240' : '#EBEEF3');
  const accent = color('--color-accent', dark ? '#A79FF4' : '#6B5CE7');
  const warm = color('--color-warm', dark ? '#E3A45E' : '#E08A3C');
  const line = color('--color-line', dark ? '#465164' : '#CDD3DD');
  const card = color('--color-card', dark ? '#222833' : '#FFFFFF');
  const danger = color('--color-danger', dark ? '#E0796F' : '#DC2626');
  const signature = [dark, ink, muted, background, accent, warm, line, card, danger].join('|');
  if (themeSignature !== signature) {
    themeSignature = signature;
    monaco.editor.defineTheme('thoughtdag-code', {
    base: dark ? 'vs-dark' : 'vs', inherit: true,
    rules: [
      { token: '', foreground: ink.slice(1) },
      { token: 'comment', foreground: muted.slice(1), fontStyle: 'italic' },
      { token: 'keyword', foreground: accent.slice(1) },
      { token: 'string', foreground: warm.slice(1) },
      { token: 'number', foreground: accent.slice(1) },
    ],
    colors: {
      'editor.background': background, 'editor.foreground': ink,
      'editorLineNumber.foreground': muted, 'editorLineNumber.activeForeground': ink,
      'editorCursor.foreground': accent, 'editor.selectionBackground': accent + '35',
      'editor.inactiveSelectionBackground': accent + '20',
      'editor.lineHighlightBorder': '#00000000', 'editor.lineHighlightBackground': accent + '08',
      'editorWidget.background': card,
      'editorWidget.border': line, 'editorError.foreground': danger,
      'editorWarning.foreground': warm, 'focusBorder': accent,
    },
    });
    monaco.editor.setTheme('thoughtdag-code');
  }
  const fontSize = Number.parseFloat(style.fontSize) || 16;
  const font = {
    fontFamily: style.getPropertyValue('--font-mono').trim() || style.fontFamily,
    fontSize, lineHeight: Number.parseFloat(style.lineHeight) || Math.round(fontSize * 1.75),
  };
  const fontSignature = JSON.stringify(font);
  if (fontSignatures.get(instance) !== fontSignature) {
    fontSignatures.set(instance, fontSignature);
    instance.updateOptions(font);
    monaco.editor.remeasureFonts();
  }
  instance.layout();
}
