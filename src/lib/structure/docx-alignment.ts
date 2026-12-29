import { diffChars } from 'diff';
import { normalizeOfficePreviewText } from '../office-preview-navigation';
import type { PaperLine } from './model';
import type { PdfRow } from './pdf-layout';

/** Normalize runs together. Only expansions such as a ligature require a
 * per-glyph mapping. All indices in the document and PDF runs are UTF-16. */
function normalized(text: string) {
  let value = '';
  const offsets: number[] = [];
  for (const match of text.matchAll(/[^\s\u00ad]+/gu)) {
    const run = match[0];
    let at = match.index;
    const part = normalizeOfficePreviewText(run);
    if (part.length === run.length && !/[\uD800-\uDFFF]/.test(run)) {
      value += part;
      for (let i = 0; i < run.length; i++) offsets.push(at + i);
    } else {
      for (const glyph of run) {
        const expanded = normalizeOfficePreviewText(glyph);
        value += expanded;
        for (let i = 0; i < expanded.length; i++) offsets.push(at);
        at += glyph.length;
      }
    }
  }
  return { value, offsets };
}

const mismatch = () => new Error('Could not reliably map the DOCX text to its reading pages');

// Repeated rows are common in reports. Walk both streams in order and prefer
// the first matching occurrence near the cursor, even for non-unique rows.
// Extra material such as a running header normally occurs on the PDF side.
function matchOffsets(body: string, text: string, starts: number[], rows: PdfRow[]) {
  const offsets = new Int32Array(text.length).fill(-1);
  const size = 12, maxEditLength = 384;
  let source = 0, printed = 0, matched = 0;
  function copy(count: number) {
    matched += count;
    while (count--) offsets[printed++] = source++;
  }
  function skip(count: number) {
    // Multiline cells can be printed in a different order from their XML.
    // Apply the same edit budget to pure deletions as to mixed differences.
    if (count > maxEditLength) throw mismatch();
    source += count;
  }
  function align(to: number, end: number) {
    if (source === to) { printed = end; return; }
    if (printed === end) { skip(to - source); return; }
    const a = body.slice(source, to), b = text.slice(printed, end);
    if (a === b) { copy(a.length); return; }
    const changes = diffChars(a, b, { maxEditLength });
    if (!changes) throw mismatch();
    for (const part of changes) {
      const count = part.value.length;
      if (part.added) printed += count;
      else if (part.removed) skip(count);
      else copy(count);
    }
  }
  function prefix(start: number, end: number) {
    const line = text.slice(start, end);
    if (body.startsWith(line, source)) return 0;
    const label = /^(?:\(\d+\)|\d+[.)、])/.exec(line)?.[0];
    return label && label.length < line.length && body.startsWith(line.slice(label.length), source) ? label.length : -1;
  }
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i], end = starts[i + 1] ?? text.length;
    if (start < printed || end === start) continue;
    // Running titles sometimes repeat the first words of the actual text.
    // Prefer the interior row if consuming both would duplicate the title.
    const y = rows[i].line.y;
    if ((y < .08 || y > .92) && end < text.length && prefix(end, starts[i + 2] ?? text.length) >= 0
      && !body.startsWith(text.slice(start, starts[i + 2] ?? text.length), source)) continue;
    // A complete exact line at the cursor needs no diff. Ignore a printed
    // list marker only when the remaining row matches the saved text.
    const label = prefix(start, end);
    if (label >= 0) {
      printed = start + label;
      copy(end - printed);
      continue;
    }
    // A second try at the end of the row handles printed list numbering.
    for (const at of [start, end - size]) {
      if (at < start || at + size > text.length) continue;
      const key = text.slice(at, at + size);
      const expected = source + at - printed;
      // Limit both the search and the diff to the local neighbourhood. A
      // long string of repeated rows never becomes a single whole-book diff.
      const from = Math.max(source, expected - maxEditLength);
      const next = body.slice(from, expected + size * 3).indexOf(key);
      if (next < 0) continue;
      align(from + next, at);
      copy(size);
      // A repeated table row may contain the same anchor several times.
      // Finish it before looking for the next occurrence on another line.
      if (end > printed && body.startsWith(text.slice(printed, end), source)) copy(end - printed);
      break;
    }
  }
  align(body.length, text.length);
  if (!matched || matched < body.length * .8) throw mismatch();
  return offsets;
}

/** The PDF supplies geometry only. Chapter IDs, search, selections and excerpts
 * always use the DOCX body, including the paragraph breaks between table cells. */
export function docxPaperLines(body: string, rows: PdfRow[]): PaperLine[] {
  const source = normalized(body);
  const printed = rows.map(row => normalized(row.text));
  let pageText = '';
  const starts = printed.map(row => {
    const start = pageText.length;
    pageText += row.value;
    return start;
  });
  const matches = matchOffsets(source.value, pageText, starts, rows);
  const lines: PaperLine[] = [];
  let previousEnd = 0;
  for (const [i, row] of rows.entries()) {
    const { offsets } = printed[i];
    const runs = row.line.stops ?? [], stops: number[] = [];
    let start = -1, end = -1, run = 0;
    for (let n = 0; n < offsets.length; n++) {
      const at = source.offsets[matches[starts[i] + n]];
      if (at === undefined || at < previousEnd) continue;
      if (start < 0) {
        start = at;
        while (start > previousEnd && /[ \t]/.test(body[start - 1])) start--;
      }
      while (run < runs.length && runs[run] <= offsets[n]) {
        if (at > start && at - start !== stops.at(-2)) stops.push(at - start, runs[run + 1]);
        run += 2;
      }
      end = at + (body.codePointAt(at)! > 0xffff ? 2 : 1);
    }
    if (start < 0) continue;
    const continues = !!lines.length && !body.slice(previousEnd, start).includes('\n');
    lines.push({ ...row.line, start, end, continues, stops: stops.length ? stops : undefined });
    previousEnd = end;
  }
  return lines;
}
