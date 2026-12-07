import type { SuperDoc as CjkEditor } from 'superdoc-legacy';
import type { DocxParagraphAdapter } from './docx-paragraph';

type Editor = NonNullable<CjkEditor['activeEditor']>;
type ParagraphNode = Editor['state']['doc'];

export function activeCjkStory(host: CjkEditor) {
  return host.activeEditor?.presentationEditor?.getActiveEditor() ?? host.activeEditor;
}

export function cjkParagraphProperties(node: ParagraphNode) {
  return node.attrs.paragraphProperties as {
    styleId?: string;
    spacing?: Record<string, unknown>;
    indent?: Record<string, unknown>;
  } | undefined;
}

function cjkStyleCatalog(editor: Editor | null) {
  const root = editor?.converter.convertedXml['word/styles.xml']?.elements?.find(node => node.name === 'w:styles');
  let paragraphStyleId = 'Normal';
  const styles = (root?.elements ?? []).flatMap(node => {
    const id = node.attributes?.['w:styleId'];
    if (node.name !== 'w:style' || node.attributes?.['w:type'] !== 'paragraph' || typeof id !== 'string') return [];
    const name = node.elements?.find(element => element.name === 'w:name')?.attributes?.['w:val'];
    const locked = node.elements?.find(element => element.name === 'w:locked');
    if (['1', 'true', 'on'].includes(String(node.attributes['w:default']))) paragraphStyleId = id;
    return [{ id, name: typeof name === 'string' ? name : id,
      locked: !!locked && !['0', 'false', 'off'].includes(String(locked.attributes?.['w:val'])), provenance: 'authored' }];
  });
  if (!styles.some(style => style.id === paragraphStyleId)) {
    styles.unshift({ id: paragraphStyleId, name: paragraphStyleId, locked: false, provenance: 'default' });
  }
  return { styles, defaults: { paragraphStyleId } };
}

export function cjkParagraphAdapter(host: CjkEditor): DocxParagraphAdapter {
  let stylePart: unknown;
  let catalog: ReturnType<typeof cjkStyleCatalog> | undefined;
  return {
    styleCatalog() {
      // The imported style part is shared by every selection. Applying a
      // paragraph style changes the document, not its style definitions.
      const part = host.activeEditor?.converter.convertedXml['word/styles.xml'];
      if (!catalog || stylePart !== part) {
        stylePart = part;
        catalog = cjkStyleCatalog(host.activeEditor);
      }
      return catalog;
    },
    applyBatches(batches) {
      const editor = activeCjkStory(host);
      if (!editor?.isEditable) return false;
      const { state } = editor;
      const positions = new Map<string, number>();
      state.doc.descendants((node, pos) => {
        if (node.type.name !== 'paragraph') return;
        for (const id of [node.attrs.sdBlockId, node.attrs.paraId]) {
          if (typeof id === 'string') positions.set(id, pos);
        }
      });
      // Resolve all targets first. Keep the entire formatting action in the
      // native undo history as one transaction, including a multi-block range.
      const transaction = state.tr;
      for (const { targets, operations } of batches) {
        for (const target of targets) {
          const pos = positions.get(target.nodeId);
          const node = pos === undefined ? null : transaction.doc.nodeAt(pos);
          if (pos === undefined || !node) return false;
          const previous = cjkParagraphProperties(node);
          const next = { ...previous };
          for (const operation of operations) {
            switch (operation.operationId) {
              case 'styles.paragraph.setStyleRef': next.styleId = operation.input.styleId; break;
              case 'styles.paragraph.clearStyle': delete next.styleId; break;
              case 'format.paragraph.setSpacing': next.spacing = { ...next.spacing, ...operation.input }; break;
              case 'format.paragraph.setIndentation': {
                const { firstLine, hanging } = operation.input;
                const indent = { ...next.indent, ...operation.input };
                if (firstLine !== undefined && hanging === undefined) delete indent.hanging;
                if (hanging !== undefined && firstLine === undefined) delete indent.firstLine;
                next.indent = indent;
                break;
              }
              default: return false;
            }
          }
          if (JSON.stringify(previous ?? {}) !== JSON.stringify(next)) transaction.setNodeAttribute(pos, 'paragraphProperties', next);
        }
      }
      if (transaction.docChanged) editor.dispatch(transaction);
      return true;
    },
  };
}
