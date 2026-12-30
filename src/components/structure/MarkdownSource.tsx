import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useStore } from '../../store';
import { conversationHighlights, visibleHighlights } from '../../lib/highlight-match';
import { markdownSurface, type MarkdownSource as Source } from '../../lib/structure/markdown-surface';
import type { ReadingSurface } from '../../lib/structure/surface';
import { Markdown } from '../Markdown';

export type Measurement = { source: Source; view: ReadingSurface };
type Props = { source: Source; measure?: (result: Measurement) => void };

// A passive reading copy must not initiate another image download.
const imageText = ({ alt }: { alt?: string }) => <>{alt}</>;

export const MarkdownSource = memo(function MarkdownSource({ source, measure }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const { body, questionEnd, answerStart, nodeId } = source;
  const data = useStore(s => s.nodes.find(n => n.id === nodeId)?.data);
  const conversation = !data?.stepKind;
  const marks = useMemo(() => {
    const all = data ? visibleHighlights(data) : [];
    return {
      question: conversation ? conversationHighlights(all, 'question') : all.filter(item => !item.attachmentId),
      response: conversationHighlights(all, 'response'),
    };
  }, [data, conversation]);
  useLayoutEffect(() => {
    const element = root.current;
    if (!measure || !element) return;
    let observed = '';
    const read = () => {
      const size = element.offsetWidth + '/' + element.offsetHeight;
      if (observed === size) return;
      observed = size;
      const view = markdownSurface(element, source);
      if (view) measure({ source, view });
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure, source, marks]);
  return <div ref={root} inert className="st-markdown text-body">
    {questionEnd > 0 && <div className="markdown-body" data-md-base={0} data-md-limit={questionEnd}>
      <Markdown image={imageText} diagrams="placeholder" preserveQuestionLayout={conversation} preserveLineBreaks={data?.stepKind === 'markdown'}
        highlights={marks.question}>{body.slice(0, questionEnd)}</Markdown>
    </div>}
    {answerStart < body.length && <div className="markdown-body" data-md-base={answerStart} data-md-limit={body.length}>
      <Markdown image={imageText} diagrams="placeholder" highlights={marks.response}>{body.slice(answerStart)}</Markdown>
    </div>}
  </div>;
});
