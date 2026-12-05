export interface DocxPreviewTable {
  start: number;
  end: number;
  rows: DocxPreviewCell[][];
}

interface DocxPreviewCell {
  start: number;
  end: number;
  colSpan?: number;
  rowSpan?: number;
  tables?: DocxPreviewTable[];
}

interface DocumentElement {
  type: string;
  value?: string;
  children?: DocumentElement[];
  colSpan?: number;
  rowSpan?: number;
}

/** Keep the same paragraph boundaries as Mammoth's raw-text projection. Cell
 * offsets refer to that text so a revision stores no second copy of its body. */
export async function readDocxTableProjection(bytes: ArrayBuffer) {
  const mammoth = await import('mammoth');
  let text = '';
  const tables: DocxPreviewTable[] = [];
  function visit(element: DocumentElement, destination: DocxPreviewTable[]) {
    const children = element.children ?? [];
    if (element.type === 'table' && children.every(row => row.type === 'tableRow'
      && row.children?.every(cell => cell.type === 'tableCell'))) {
      const table: DocxPreviewTable = { start: text.length, end: 0, rows: [] };
      for (const row of children) {
        const cells: DocxPreviewCell[] = [];
        for (const cell of row.children ?? []) {
          const start = text.length;
          const nested: DocxPreviewTable[] = [];
          visit(cell, nested);
          cells.push({ start, end: text.length,
            ...(cell.colSpan && cell.colSpan > 1 && { colSpan: cell.colSpan }),
            ...(cell.rowSpan && cell.rowSpan > 1 && { rowSpan: cell.rowSpan }),
            ...(nested.length && { tables: nested }) });
        }
        table.rows.push(cells);
      }
      table.end = text.length;
      destination.push(table);
      return;
    }
    if (element.type === 'text') text += element.value ?? '';
    else if (element.type === 'tab') text += '\t';
    else {
      for (const child of children) visit(child, destination);
      if (element.type === 'paragraph') text += '\n\n';
    }
  }
  await mammoth.convertToHtml({ arrayBuffer: bytes }, {
    transformDocument(document: DocumentElement) {
      visit(document, tables);
      // The semantic tree already resolves merged cells. Do not convert images
      // or build a second, full-size HTML representation after indexing it.
      return { ...document, children: [] };
    },
  });
  return { text, tables };
}
