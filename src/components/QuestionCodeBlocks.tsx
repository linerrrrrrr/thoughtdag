import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import './QuestionCodeBlocks.css';

// An unfinished fence stays editable as plain text. Avoid parsing an entire
// Markdown document (or loading its links and images) on every keystroke.
function codeBlocks(value: string) {
  const parts: ReactNode[] = [];
  if (!value.includes('```')) return parts;
  const text = value.replace(/\r\n?/g, '\n');
  let start: RegExpExecArray | undefined;
  let end = 0;
  for (const line of text.matchAll(/^ {0,3}(`{3,})([^`\n]*)$/gm)) {
    if (!start) {
      start = line;
      continue;
    }
    if (line[1].length < start[1].length || line[2].trim()) continue;
    const body = text.slice(start.index + start[0].length + 1, line.index);
    parts.push(text.slice(end, start.index),
      <pre key={start.index}>
        <span data-fence-line={start.index}>{start[0]}</span>{'\n'}
        <code>{body}</code>
        <span data-fence-line={line.index}>{line[0]}</span>
      </pre>);
    end = line.index + line[0].length + 1;
    start = undefined;
  }
  // A trailing newline in a textarea creates one final editable row.
  if (parts.length && end <= text.length) parts.push(text.slice(end), '\u200b');
  return parts;
}

function revealSelection(layer: HTMLElement, field: HTMLTextAreaElement) {
  const active = document.activeElement === field;
  const { selectionStart, selectionEnd } = field;
  for (const line of layer.querySelectorAll<HTMLElement>('[data-fence-line]')) {
    const from = Number(line.dataset.fenceLine);
    line.toggleAttribute('data-editing', active && selectionEnd >= from && selectionStart <= from + line.textContent.length);
  }
}

/** Paint behind the native field. Only delimiter ink is covered, and only
 * while the caret or selection is outside that line. */
export const QuestionCodeBlocks = memo(function QuestionCodeBlocks({ value }: { value: string }) {
  const parts = codeBlocks(value);
  const visible = parts.length > 0;
  const mirror = useRef<HTMLDivElement>(null);
  // The field stays mounted while the author adds or removes a fence.
  // Do not remeasure it or recreate observers on each keystroke.
  useLayoutEffect(() => {
    const layer = mirror.current;
    const field = layer?.parentElement?.previousElementSibling;
    if (!layer || !(field instanceof HTMLTextAreaElement)) return;
    const scroll = () => { layer.scrollTop = field.scrollTop; };
    const reveal = () => revealSelection(layer, field);
    const observer = new ResizeObserver(([{ contentRect }]) => {
      // Fractional widths matter for soft wraps at non-integral canvas zoom.
      layer.style.width = contentRect.width + 'px';
      layer.style.height = contentRect.height + 'px';
      scroll();
    });
    observer.observe(field);
    const events = new AbortController();
    const { signal } = events;
    field.addEventListener('scroll', scroll, { signal });
    for (const type of ['focus', 'blur', 'selectionchange']) field.addEventListener(type, reveal, { signal });
    return () => {
      observer.disconnect();
      events.abort();
    };
  }, [visible]);
  useLayoutEffect(() => {
    const layer = mirror.current;
    const field = layer?.parentElement?.previousElementSibling;
    if (layer && field instanceof HTMLTextAreaElement) revealSelection(layer, field);
  }, [value]);
  return visible ? <div aria-hidden="true" data-question-code-blocks data-export-omit="edit">
    <div ref={mirror}>{parts}</div>
  </div> : null;
});
