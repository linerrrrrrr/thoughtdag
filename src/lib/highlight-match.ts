import { compile, parse, postprocess, preprocess } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';
import type { Highlight, ThoughtData } from '../types';
import { activeAgentActivity, canonicalQuestionPassages, currentHighlights } from './question-passages';

export function conversationHighlights(highlights: Highlight[] | undefined, turn: 'question' | 'response', guidanceId?: string): Highlight[] {
  return (highlights ?? []).filter(mark => !mark.attachmentId && (mark.source ?? 'response') === turn && mark.guidanceId === guidanceId);
}

type SourceLocations = { inline: [number, number][]; openFence?: boolean };

/** Match what was rendered. Only ordinary Markdown text tokens are safe
 * inline destinations. A selection spanning syntax gets a separate quote. */
export function renderedHighlightText(source: string, locations?: SourceLocations) {
  const entities: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
  const options = { allowDangerousHtml: true, extensions: [gfm()], htmlExtensions: [gfmHtml()] };
  const events = postprocess(parse(options).document().write(preprocess()(source, undefined, true)));
  if (locations) {
    // The tokenizer skips a leading BOM. Ignore data tokens inside links,
    // image alt text, definitions, code info strings and literal HTML.
    const offset = source.charCodeAt(0) === 0xfeff ? 1 : 0;
    let protectedUntil = 0;
    for (const [phase, token] of events) {
      if (phase !== 'enter') continue;
      if (token.type === 'codeFenced') locations.openFence = false;
      if (token.type === 'codeFencedFence') locations.openFence = !locations.openFence;
      if (token.start.offset < protectedUntil) continue;
      if (token.type === 'data') {
        locations.inline.push([offset + token.start.offset, offset + token.end.offset]);
      } else if (/^(codeFenced|codeIndented|codeText|link|image|resource|definition|autolink|literalAutolink|htmlFlow|htmlText)$/.test(token.type)) {
        protectedUntil = token.end.offset;
      }
    }
  }
  const html = compile(options)(events)
    .replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  let text = '';
  const codeBlocks: [number, number][] = [];
  for (const part of html.split(/(<pre\b[^>]*>[\s\S]*?<\/pre>)/gi)) {
    const visible = part.replace(/<\/?(?:p|div|blockquote|li|pre|table|tr|td|th|h[1-6]|br)\b[^>]*>/gi, ' ')
      .replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, entity => entities[entity])
      .replace(/\s+/g, ' ').trim();
    if (!visible) continue;
    if (text) text += ' ';
    const start = text.length;
    text += visible;
    if (/^<pre\b/i.test(part)) codeBlocks.push([start, text.length]);
  }
  return { text, codeBlocks };
}

/** Keep code-only marks independent of matching prose. DOM navigation counts
 * every occurrence, while saved handles count matches in their own scope. */
export function* highlightOccurrences({ text, codeBlocks }: ReturnType<typeof renderedHighlightText>, needle: string, codeBlock = false) {
  if (!needle) return;
  let occurrence = 0, block = 0;
  for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + needle.length)) {
    while (block < codeBlocks.length && codeBlocks[block][1] <= index) block++;
    const inside = block < codeBlocks.length && codeBlocks[block][0] <= index && index + needle.length <= codeBlocks[block][1];
    if (inside === codeBlock) yield { index, occurrence };
    occurrence++;
  }
}

const attachmentCandidates = new WeakMap<ThoughtData, Highlight[]>();

/** Legacy materials and attachment-only selections can have no file ID.
 * On a conversation, a passage present in the answer belongs to that turn. */
export function attachmentHighlights(data: ThoughtData, attachmentId: string): Highlight[] {
  let candidates = attachmentCandidates.get(data);
  if (!candidates) {
    const material = ['file', 'markdown', 'link'].includes(data.stepKind ?? '');
    let answer: ReturnType<typeof renderedHighlightText> | undefined;
    candidates = (data.highlights ?? []).filter(mark => {
      if (mark.source) return false;
      if (mark.attachmentId || material || !data.response) return true;
      answer ??= renderedHighlightText(data.response);
      return highlightOccurrences(answer, mark.text.replace(/\s+/g, ' ').trim(), mark.codeBlock).next().done === true;
    });
    attachmentCandidates.set(data, candidates);
  }
  return candidates.filter(mark => !mark.attachmentId || mark.attachmentId === attachmentId);
}

export function highlightFoundIn(haystack: string, text: string, codeBlock?: boolean): boolean {
  const needle = text.replace(/\s+/g, ' ').trim();
  if (!needle) return false;
  const content = renderedHighlightText(haystack);
  return codeBlock === undefined ? content.text.includes(needle) : !highlightOccurrences(content, needle, codeBlock).next().done;
}

/** Tag safe source ranges once. Literal code, URLs and mixed selections
 * remain intact and receive a separate quote when no inline range is safe. */
export function tagHighlights(source: string, marks: Highlight[]): string {
  if (!marks.length) return source;
  const locations: SourceLocations = { inline: [] };
  const content = renderedHighlightText(source, locations);
  const ranges: [number, number][] = [];
  const quotes = new Set<string>();
  for (const mark of marks) {
    const text = mark.text.replace(/\s+/g, ' ').trim();
    if (highlightOccurrences(content, text, mark.codeBlock).next().done) continue;
    const before = ranges.length;
    if (!mark.codeBlock && !/<(?:pre|script|style)\b/i.test(source)) {
      let token = 0;
      // Searching literal passages keeps a long directory or row of dashes
      // linear even when an earlier near-match differs at its last character.
      for (let start = source.indexOf(text); start !== -1; start = source.indexOf(text, start + text.length)) {
        while (token < locations.inline.length && locations.inline[token][1] <= start) token++;
        if (token === locations.inline.length) break;
        const end = start + text.length;
        if (locations.inline[token][0] <= start && locations.inline[token][1] >= end) ranges.push([start, end]);
      }
    }
    if (ranges.length === before) quotes.add(text);
  }
  const wrap = (text: string) => `[Important] ${text} [/Important]`;
  const merged: [number, number][] = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const previous = merged.at(-1);
    if (previous && start < previous[1]) previous[1] = Math.max(previous[1], end);
    else merged.push([start, end]);
  }
  let result = '', at = 0;
  for (const [start, end] of merged) {
    result += source.slice(at, start) + wrap(source.slice(start, end));
    at = end;
  }
  result += source.slice(at);
  if (!quotes.size) return result;
  const excerpt = [...quotes].map(wrap).join('\n');
  return locations.openFence ? `${excerpt}\n\n${result}` : `${result}\n\n${excerpt}`;
}

type PassageMark = Pick<Highlight, 'text' | 'source' | 'attachmentId' | 'codeBlock' | 'guidanceId'>;

/** Resolve each source once, even when it carries many marks. A word
 * present only inside a code block cannot keep a prose mark alive. */
function passageMatcher() {
  const rendered = new Map<string, ReturnType<typeof renderedHighlightText>>();
  return (source: string, mark: PassageMark) => {
    if (!rendered.has(source)) rendered.set(source, renderedHighlightText(source));
    const content = rendered.get(source)!;
    return !highlightOccurrences(content, mark.text.replace(/\s+/g, ' ').trim(), !!mark.codeBlock).next().done;
  };
}

/** Old records did not distinguish a manual instruction from the first
 * question. Recover an unambiguous owner without mutating a saved graph. */
export function resolvedHighlights(data: ThoughtData): Highlight[] {
  const marks = data.highlights ?? [];
  if (!marks.some(mark => mark.source === 'question' && !mark.guidanceId)) return marks;
  const [first, ...instructions] = canonicalQuestionPassages(data.question ?? '', activeAgentActivity(data));
  if (!instructions.length) return marks;
  const matches = passageMatcher();
  let changed = false;
  const resolved = marks.map(mark => {
    if (mark.source !== 'question' || mark.guidanceId || matches(first.text, mark)) return mark;
    const owners = instructions.filter(part => matches(part.text, mark));
    if (owners.length !== 1) return mark;
    changed = true;
    return { ...mark, guidanceId: owners[0].guidanceId };
  });
  return changed ? resolved : marks;
}

const displayCache = new WeakMap<ThoughtData, Highlight[]>();

export function visibleHighlights(data: ThoughtData): Highlight[] {
  const interrupted = !data.isLoading && data.interruptedResponses?.[data.responseIndex];
  if (!data.highlights?.length || (!interrupted && !data.promptGuidance?.length && !data.agentActivities?.length && !data.agentActivity?.length
    && !data.highlights.some(mark => mark.guidanceId))) return data.highlights ?? [];
  const cached = displayCache.get(data);
  if (cached) return cached;
  const current = currentHighlights(data, resolvedHighlights(data));
  // Recovery snapshots are taken on every stream update. Check the partial
  // answer on display, keeping the old version's marks in the saved graph.
  const marks = interrupted ? pruneHighlights(current, data.response) : current;
  displayCache.set(data, marks);
  return marks;
}

type TurnVersions = Pick<ThoughtData, 'responseIndex' | 'questions' | 'agentActivities' | 'promptVersions' | 'promptGuidance'>;

/** Revalidate only changed parts. A scoped instruction survives a version
 * switch while its owner is present in any retained version. */
export function pruneHighlights<T extends PassageMark>(
  highlights: T[] | undefined, response?: string, question?: string, versions?: TurnVersions,
): T[] {
  const list = highlights ?? [];
  if (!list.length) return list;
  const matches = passageMatcher();
  const instructions = new Map<string, string>();
  let initial = question;
  if (versions && question !== undefined && list.some(mark => mark.source === 'question')) {
    const keys = new Set(versions.promptVersions);
    for (const record of versions.promptGuidance ?? []) {
      if (keys.has(record.target.versionKey)) instructions.set(record.id, record.text);
    }
    versions.agentActivities?.forEach((entries, index) => {
      if (!entries?.length) return;
      const [first, ...parts] = canonicalQuestionPassages(versions.questions?.[index] ?? question, entries);
      if (index === versions.responseIndex) initial = first.text;
      for (const part of parts) if (part.guidanceId) instructions.set(part.guidanceId, part.text);
    });
  }
  const kept = list.filter(mark => {
    const source = mark.source === 'question' ? initial : response;
    if (mark.attachmentId || source === undefined) return true;
    if (mark.guidanceId) return !versions || matches(instructions.get(mark.guidanceId) ?? '', mark);
    return matches(source, mark);
  });
  return kept.length === list.length ? list : kept;
}
