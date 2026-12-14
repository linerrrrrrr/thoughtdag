import type { Element, Root } from 'hast';
import type { VFile } from 'vfile';

// Markdown emits both a <br> and a formatting newline for a hard break.
// With pre-line on the paragraph, only the <br> should take up a line.
function removeBreakNewlines(parent: Element) {
  for (const [index, child] of parent.children.entries()) {
    if (child.type !== 'element') continue;
    if (child.tagName === 'br') {
      const next = parent.children[index + 1];
      if (next?.type === 'text') next.value = next.value.replace(/^\n/, '');
    } else {
      removeBreakNewlines(child);
    }
  }
}

/** Restore authored question spacing after sanitization, without changing
 * the Markdown source offsets used by highlights and the editor. */
export function rehypeQuestionLines() {
  return (tree: Root, file: VFile) => {
    const source = file.toString();
    function visit(parent: Root | Element) {
      let previous: Element | undefined;
      for (const block of parent.children) {
        if (block.type !== 'element') continue;
        const end = previous?.position?.end;
        const start = block.position?.start;
        if (previous && end?.offset !== undefined && start?.offset !== undefined) {
          const blankLines = start.line - end.line - 1;
          // A hidden link definition or comment is not an empty line.
          if (blankLines > 0 && !source.slice(end.offset, start.offset).trim()) {
            previous.properties.style = `margin-bottom: ${blankLines}lh;${previous.properties.style ?? ''}`;
          }
        }
        if (block.tagName === 'p' && start?.line !== block.position?.end.line) {
          block.properties.style = 'white-space: pre-line;';
          removeBreakNewlines(block);
        } else if (['blockquote', 'ol', 'ul', 'li'].includes(block.tagName)) {
          visit(block);
        }
        previous = block;
      }
    }
    visit(tree);
  };
}
