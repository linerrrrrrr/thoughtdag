// src/types.ts
var RUNNABLE_KINDS = ["python", "notebook-cell", "cli"];
var isRunnableKind = (kind) => RUNNABLE_KINDS.some((candidate) => candidate === kind);

// src/lib/runnable-record.ts
function runnableRecord(data) {
  const { stepKind, question, response, runResult } = data;
  const lines = [`[${stepKind} source]`, question];
  if (!runResult) return [...lines, "[Not run]"].join("\n");
  if (runResult.source !== question) lines.push("[Source of last run]", runResult.source);
  const exit = runResult.exitCode === null ? "" : `, exit ${runResult.exitCode}`;
  lines.push(`[Recorded output: ${runResult.status}${exit}]`, response);
  return lines.join("\n");
}

// src/lib/document-copy.ts
var DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
function isDocxDocument(att) {
  return att.type === DOCX_MIME_TYPE || /\.docx$/i.test(att.name);
}
function isEditableDocument(att) {
  return att.type === "application/pdf" || isDocxDocument(att);
}
function documentCopyText(att) {
  return att.editedText ?? att.extractedText ?? (isDocxDocument(att) && att.type.startsWith("text/") ? att.content : "");
}

// src/lib/attachment-fingerprint.ts
function attachmentFingerprint(att) {
  return `${att.name}|${att.size}|${att.content?.substring(0, 100)}`;
}
function attachmentContextKey(att) {
  return JSON.stringify([
    attachmentFingerprint(att),
    att.editedText ?? null,
    att.editedHtml ?? null,
    att.editedDocxRevision ?? null,
    att.extractedBy === "manual" ? att.extractedText ?? att.content : null
  ]);
}

// src/lib/graph.ts
function isChapterRulerHandle(value) {
  return typeof value === "string" && /^ruler\/chapter\/[^/]*\/(?:question|response|attachment)\/[^/]+$/.test(value);
}
function chapterReferenceHandle(edge) {
  const handle = edge.data?.chapterHandle ?? edge.sourceHandle;
  return isChapterRulerHandle(handle) ? handle : void 0;
}
function edgeRelation(edge) {
  if (edge.data?.isAssociation) return "association";
  return edge.data?.isCrossLink || chapterReferenceHandle(edge) ? "reference" : "continue";
}
function isStructuralEdge(edge) {
  return edgeRelation(edge) === "continue";
}
function carriesContext(edge) {
  return edgeRelation(edge) !== "association";
}
function walkUpAncestors(startIds, nodes, edges) {
  const starts = Array.isArray(startIds) ? startIds : [startIds];
  const ordered = [];
  const visited = /* @__PURE__ */ new Set();
  const visitedEdgeIds = /* @__PURE__ */ new Set();
  const byId = /* @__PURE__ */ new Map();
  for (const node of nodes) if (!byId.has(node.id)) byId.set(node.id, node);
  const incomingByTarget = /* @__PURE__ */ new Map();
  for (const edge of edges) {
    if (!carriesContext(edge)) continue;
    const incoming = incomingByTarget.get(edge.target) ?? [];
    incoming.push(edge);
    incomingByTarget.set(edge.target, incoming);
  }
  function walkUp(id) {
    if (visited.has(id)) return;
    visited.add(id);
    const node = byId.get(id);
    if (!node) return;
    const incoming = incomingByTarget.get(id) ?? [];
    if (incoming.length > 1) {
      incoming.sort((a, b) => (a.data?.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data?.contextOrder ?? Number.MAX_SAFE_INTEGER));
    }
    for (const edge of incoming) {
      visitedEdgeIds.add(edge.id);
      walkUp(edge.source);
    }
    ordered.push(node);
  }
  for (const id of starts) walkUp(id);
  return { ordered, visitedEdgeIds };
}
var CONTENT_KINDS = /* @__PURE__ */ new Set(["markdown", "file", "link"]);
function isSingleNodeReference(edge) {
  return edgeRelation(edge) === "reference";
}
function partitionContext(nodeId, nodes, edges) {
  const structural = edges.filter(isStructuralEdge);
  const crossLinks = edges.filter(isSingleNodeReference);
  const ancestry = walkUpAncestors(nodeId, nodes, structural);
  const structuralOrdered = ancestry.ordered;
  const materials = [];
  const mainline = [];
  for (const n of structuralOrdered) {
    (CONTENT_KINDS.has(n.data.stepKind ?? "") ? materials : mainline).push(n);
  }
  const mainlineIds = new Set(structuralOrdered.map((n) => n.id));
  const references = [];
  const materialReferences = [];
  const seenRefSources = /* @__PURE__ */ new Set();
  const seenChapters = /* @__PURE__ */ new Set();
  for (const edge of crossLinks) {
    if (!mainlineIds.has(edge.target)) continue;
    const source = nodes.find((n) => n.id === edge.source);
    if (!source) continue;
    const chapter = chapterReferenceHandle(edge);
    if (chapter) {
      const key = JSON.stringify([source.id, chapter]);
      if (!seenChapters.has(key)) references.push({ source, edge });
      seenChapters.add(key);
      continue;
    }
    if (mainlineIds.has(edge.source) || seenRefSources.has(edge.source)) continue;
    seenRefSources.add(edge.source);
    if (CONTENT_KINDS.has(source.data.stepKind ?? "")) {
      materials.push(source);
      materialReferences.push({ source, edge });
      continue;
    }
    references.push({ source, edge });
  }
  return { structural: ancestry, materials, materialReferences, references, mainline };
}

// src/lib/highlight-match.ts
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
function conversationHighlights(highlights, turn) {
  return (highlights ?? []).filter((mark) => !mark.attachmentId && (mark.source ?? "response") === turn);
}
function conversationHighlightTexts(highlights, turn) {
  return new Set(conversationHighlights(highlights, turn).map((mark) => mark.text));
}
var MD_NOISE = "(?:\\]\\([^\\n)]*\\)|[*_`~()#>\\[\\]|-])*";
var SPACE = "(?:\\s|&nbsp;|&#0*160;|&#x0*a0;)";
var WS_GAP = `${SPACE}+(?:(?:\\d{1,3}[.)]|[-*+>|]|#{1,6}|[-:|]{3,}|[\`~]{3,}[^\\s\`~]*)${SPACE}+)*`;
var ENTITIES = {
  "&": "(?:&amp;|&#0*38;|&#x0*26;|&)",
  "<": "(?:&lt;|&#0*60;|&#x0*3c;|<)",
  ">": "(?:&gt;|&#0*62;|&#x0*3e;|>)",
  '"': '(?:&quot;|&#0*34;|&#x0*22;|")',
  "'": "(?:&apos;|&#0*39;|&#x0*27;|')"
};
function fuzzyHighlightRegex(text) {
  const chars = [...text.trim()];
  if (chars.length === 0) return null;
  const parts = [];
  let pendingWs = false;
  for (const ch of chars) {
    if (/\s/.test(ch)) {
      pendingWs = true;
      continue;
    }
    const escaped = ENTITIES[ch] ?? ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (parts.length === 0) parts.push(escaped);
    else if (pendingWs) parts.push(`${MD_NOISE}${WS_GAP}${MD_NOISE}${escaped}`);
    else parts.push(`${MD_NOISE}${escaped}`);
    pendingWs = false;
  }
  try {
    return new RegExp(MD_NOISE + parts.join("") + MD_NOISE, "g");
  } catch {
    return null;
  }
}
function renderedHighlightText(source) {
  const entities = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
  const html = micromark(source, { allowDangerousHtml: true, extensions: [gfm()], htmlExtensions: [gfmHtml()] }).replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  let text = "";
  const codeBlocks = [];
  for (const part of html.split(/(<pre\b[^>]*>[\s\S]*?<\/pre>)/gi)) {
    const visible = part.replace(/<\/?(?:p|div|blockquote|li|pre|table|tr|td|th|h[1-6]|br)\b[^>]*>/gi, " ").replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39);/g, (entity) => entities[entity]).replace(/\s+/g, " ").trim();
    if (!visible) continue;
    if (text) text += " ";
    const start = text.length;
    text += visible;
    if (/^<pre\b/i.test(part)) codeBlocks.push([start, text.length]);
  }
  return { text, codeBlocks };
}
function* proseOccurrences({ text, codeBlocks }, needle) {
  if (!needle) return;
  for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + needle.length)) {
    if (!codeBlocks.some(([start, end]) => start <= index && index + needle.length <= end)) yield index;
  }
}
var attachmentCandidates = /* @__PURE__ */ new WeakMap();
function attachmentHighlights(data, attachmentId) {
  let candidates = attachmentCandidates.get(data);
  if (!candidates) {
    const material = ["file", "markdown", "link"].includes(data.stepKind ?? "");
    let answer;
    candidates = (data.highlights ?? []).filter((mark) => {
      if (mark.source) return false;
      if (mark.attachmentId || material || !data.response) return true;
      answer ??= renderedHighlightText(data.response);
      return proseOccurrences(answer, mark.text.replace(/\s+/g, " ").trim()).next().done === true;
    });
    attachmentCandidates.set(data, candidates);
  }
  return candidates.filter((mark) => !mark.attachmentId || mark.attachmentId === attachmentId);
}
function highlightFoundIn(haystack, text) {
  const re = fuzzyHighlightRegex(text);
  if (!re) return false;
  return re.test(haystack) || renderedHighlightText(haystack).text.includes(text.replace(/\s+/g, " ").trim());
}

// src/lib/notebook.ts
var NOTEBOOK_TYPE = "application/x-ipynb+json";
var isNotebook = (att) => att.type === NOTEBOOK_TYPE;
var RECORD = "the outputs below were saved when the author last ran each cell in their own kernel. They are a record, kept for reference; this conversation cannot run code. If the question needs something run, say what to run and why; do not state results you have not seen in the context.";
var notebookContext = (att) => `[Notebook: ${att.name} \u2014 ${RECORD}]
${att.extractedText ?? ""}`;

// src/lib/pdf-mark.ts
function isPdfPointNote(mark) {
  if (mark.kind) return mark.kind === "note";
  const first = mark.rects?.[0];
  return !!first && mark.comment !== void 0 && !mark.text && Math.abs(first[2] - 0.025) < 1e-6 && Math.abs(first[3] - 0.018) < 1e-6;
}

// src/lib/ruler-chapters.ts
import { toString } from "mdast-util-to-string";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { unified } from "unified";
function isMarkdownAttachment(att) {
  return /^text\/(?:x-)?markdown(?:;|$)/i.test(att.type) || /\.(?:md|markdown)$/i.test(att.name);
}
var parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
var possibleHeading = /^ {0,3}(?:#{1,6}(?:[\t ]|$)|(?:=+|-+)[\t ]*$)/m;
function rulerHeadingTitle(heading) {
  return toString(heading, { includeHtml: false }).replace(/\s+/g, " ").trim();
}
function markdownChapterMarks(source, part, attachmentId) {
  const offset = source.charCodeAt(0) === 65279 ? 1 : 0;
  const markdown = source.slice(offset);
  if (!possibleHeading.test(markdown)) return [];
  const headings = parser.parse(markdown).children.filter((node) => node.type === "heading");
  const named = headings.map((heading) => ({ heading, title: rulerHeadingTitle(heading) }));
  const topDepth = named.reduce((depth, { heading, title }) => title ? Math.min(depth, heading.depth) : depth, 7);
  const marks = [];
  const parents = [];
  const rootChildren = /* @__PURE__ */ new Map();
  const occurrences = /* @__PURE__ */ new Map();
  const ordinals = Array(7).fill(0);
  for (const { heading, title } of named) {
    const depth = heading.depth;
    const start = heading.position.start.offset + offset;
    while (parents.length && parents[parents.length - 1].chapter.depth >= depth) {
      parents.pop().chapter.end = start;
    }
    if (!title) continue;
    const parent = parents.at(-1);
    const siblings = parent?.children ?? rootChildren;
    const name = JSON.stringify([depth, title]);
    const index = siblings.get(name) ?? 0;
    siblings.set(name, index + 1);
    const path = (parent?.path ?? "") + "/" + JSON.stringify([depth, title, index]);
    const chapter = {
      kind: depth === topDepth ? "chapter" : "section",
      depth,
      ordinal: ordinals[depth]++,
      start,
      end: source.length
    };
    parents.push({ chapter, path, children: /* @__PURE__ */ new Map() });
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    marks.push({
      id: `ruler/chapter/${encodeURIComponent(attachmentId ?? "")}/${part}/${encodeURIComponent(path)}`,
      text: title,
      chapter,
      occurrence,
      fraction: start / source.length,
      attachmentId,
      source: part === "question" ? "question" : void 0
    });
  }
  return marks;
}

// src/lib/canvas-dimensions.ts
var cornerRatio = 0.06;
var EDGE_STROKE_MIN_ZOOM = 0.32;
var EDGE_ORDER_MIN_ZOOM = 0.6;
var SELECTED_EDGE_WIDTH = 2.5;
var defaultEdgeHitWidth = 20;
var minimumEdgeHitWidth = 14;
var EDGE_HIT_MIN_ZOOM = minimumEdgeHitWidth / defaultEdgeHitWidth;
function dimensionRules(math) {
  const { divide, multiply, subtract, min, max, roundUp, scalar, zeroLength } = math;
  return {
    inset: (width, minimum, step, maximum) => max(minimum, min(maximum, roundUp(divide(width, scalar(32)), step))),
    outerRadius: (shortSide, limit) => min(limit, multiply(shortSide, cornerRatio)),
    innerRadius: (radius, stroke, scale) => max(zeroLength, divide(subtract(radius, stroke), scale)),
    edgeStroke: (zoom) => max(scalar(1), divide(scalar(EDGE_STROKE_MIN_ZOOM), zoom)),
    edgeLabel: (zoom) => divide(scalar(1), max(scalar(1), zoom)),
    edgeOrder: (zoom) => divide(scalar(1), max(scalar(EDGE_ORDER_MIN_ZOOM), zoom))
  };
}
var numbers = dimensionRules({
  divide: (a, b) => a / b,
  multiply: (a, b) => a * b,
  subtract: (a, b) => a - b,
  min: Math.min,
  max: Math.max,
  roundUp: (n, step) => Math.ceil(n / step) * step,
  scalar: (n) => n,
  zeroLength: 0
});
var css = dimensionRules({
  divide: (a, b) => `calc(${a} / ${b})`,
  multiply: (a, b) => `calc(${a} * ${b})`,
  subtract: (a, b) => `calc(${a} - ${b})`,
  min: (a, b) => `min(${a}, ${b})`,
  max: (a, b) => `max(${a}, ${b})`,
  roundUp: (n, step) => `round(up, ${n}, ${step})`,
  scalar: String,
  zeroLength: "0px"
});
var rulerGeometry = {
  inset: 8,
  axisOffset: 18,
  tickWidth: 20,
  tickHeight: 1,
  highlightHeight: SELECTED_EDGE_WIDTH,
  trackWidth: 2,
  hitWidth: 16,
  hitHeight: 14
};
var nodeInnerRadius = numbers.innerRadius;
var edgeStrokeScale = numbers.edgeStroke;
var edgeLabelScale = numbers.edgeLabel;
var edgeOrderScale = numbers.edgeOrder;
var camera = "var(--tdag-zoom, 1)";
var strokeScale = css.edgeStroke(camera);
var interior = "var(--node-interior-scale, 1)";
var shellDimensionStyles = {
  "--node-inset": css.inset("var(--node-layout-width)", "var(--spacing-toolbar-inset)", "var(--spacing-control-gap)", "var(--spacing-surface-inset)"),
  "--node-outer-radius": css.outerRadius("var(--node-short-side, 240px)", "var(--radius-node)"),
  "--node-inner-radius": css.innerRadius("var(--node-outer-radius)", "var(--node-shell-stroke, 1px)", interior)
};
var dockDimensionStyles = {
  "--dock-radius": css.outerRadius("max(0px, var(--node-content-column))", "var(--node-outer-radius, var(--radius-node))"),
  "--node-inner-radius": css.innerRadius("var(--dock-radius)", "calc(1px * var(--dock-scale, 1))", interior)
};
var edgeDimensionStyles = {
  "--edge-stroke-scale": strokeScale,
  "--edge-label-scale": css.edgeLabel(camera),
  "--edge-order-scale": css.edgeOrder(camera)
};
var rulerDimensionStyles = {
  "--ruler-tick-height": `${rulerGeometry.tickHeight}px`,
  "--ruler-highlight-height": `calc(${rulerGeometry.highlightHeight}px * ${strokeScale})`,
  "--ruler-track-width": `${rulerGeometry.trackWidth}px`,
  "--ruler-hit-width": `${rulerGeometry.hitWidth}px`,
  "--ruler-hit-height": `${rulerGeometry.hitHeight}px`
};

// src/lib/overview-ruler.ts
var PREFIX = "ruler/";
var cache = /* @__PURE__ */ new WeakMap();
var encode = encodeURIComponent;
var clamp = (n) => Math.max(0, Math.min(1, n));
function textSection(source, highlights, attachmentId, turn, chapters = [], measureUnmarked = false) {
  const applicable = highlights.filter((mark) => mark.source === turn && mark.text.trim() && (!mark.attachmentId || mark.attachmentId === attachmentId));
  if (!applicable.length && !measureUnmarked || !source.trim()) return { length: source.length, marks: chapters };
  const rendered = renderedHighlightText(source);
  const result = [...chapters];
  for (const mark of applicable) {
    const needle = mark.text.replace(/\s+/g, " ").trim();
    let occurrence = 0;
    for (const index of proseOccurrences(rendered, needle)) {
      result.push({
        id: `${PREFIX}text/${encode(attachmentId ?? "")}/${encode(mark.id)}/${occurrence}`,
        fraction: (index + needle.length / 2) / rendered.text.length,
        text: mark.text,
        source: mark.source,
        attachmentId,
        occurrence
      });
      occurrence++;
    }
  }
  return { length: rendered.text.length, marks: result };
}
function attachmentText(attachment) {
  if (isEditableDocument(attachment)) return documentCopyText(attachment);
  if (attachment.type.startsWith("image/") || attachment.type === "text/html" || isNotebook(attachment)) return attachment.extractedText ?? "";
  return attachment.content ?? "";
}
function documentMarks(att) {
  const prefix = `${PREFIX}mark/${encode(att.id)}/`;
  const marks = [];
  const strokes = /* @__PURE__ */ new Map();
  for (const mark of att.documentHighlights ?? []) {
    if (!Number.isFinite(mark.fraction)) continue;
    const earlier = mark.strokeId && strokes.get(mark.strokeId);
    if (earlier) {
      earlier.text += "\n" + mark.text;
      continue;
    }
    const tick = {
      ...mark,
      id: prefix + encode(mark.strokeId ?? mark.id),
      documentMarkId: mark.id,
      fraction: clamp(mark.fraction),
      attachmentId: att.id
    };
    marks.push(tick);
    if (mark.strokeId) strokes.set(mark.strokeId, tick);
  }
  const annotations = att.pdfAnnotations ?? [];
  const pages = annotations.reduce(
    (count, mark) => Number.isInteger(mark.page) ? Math.max(count, mark.page) : count,
    Math.max(1, att.numPages || 0, att.pageImages?.length ?? 0)
  );
  for (const mark of annotations) {
    if (isPdfPointNote(mark) || !Number.isInteger(mark.page) || mark.page < 1) continue;
    const rect = mark.rects?.find(([x, y, w, h]) => [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0);
    if (!rect) continue;
    marks.push({
      id: prefix + encode(mark.id),
      fraction: (mark.page - 1 + clamp(rect[1] + rect[3] / 2)) / pages,
      text: mark.text || mark.comment || "",
      page: mark.page,
      color: mark.color,
      attachmentId: att.id,
      documentMarkId: mark.id
    });
  }
  return marks;
}
function conversationMarks(data, highlights) {
  const q = data.question ?? "", a = data.response ?? "";
  const markdown = data.stepKind !== "frame" && !isRunnableKind(data.stepKind);
  const questionChapters = markdown ? markdownChapterMarks(q, "question") : [];
  const answerChapters = markdown ? markdownChapterMarks(a, "response") : [];
  const hasHighlights = highlights.some((mark) => !mark.attachmentId && mark.text.trim());
  if (!questionChapters.length && !answerChapters.length && !hasHighlights) return [];
  const question = textSection(q, highlights, void 0, "question", questionChapters, hasHighlights);
  const answer = textSection(a, highlights, void 0, void 0, answerChapters, hasHighlights);
  const total = question.length + answer.length;
  return [
    ...question.marks.map((mark) => ({ ...mark, fraction: mark.fraction * question.length / total })),
    ...answer.marks.map((mark) => ({ ...mark, fraction: (question.length + mark.fraction * answer.length) / total }))
  ];
}
function overviewRulerMarks(data) {
  const existing = cache.get(data);
  if (existing) return existing;
  const highlights = data.highlights ?? [];
  const sections = [];
  const material = data.stepKind === "file" || data.stepKind === "markdown" || data.stepKind === "link";
  const marks = material ? [] : conversationMarks(data, highlights);
  if (material) {
    const question = textSection(data.question ?? "", highlights, void 0, "question");
    if (question.marks.length) sections.push(question.marks);
    const primary = data.stepKind === "file" ? data.response : data.question;
    if (primary) {
      const chapters = data.stepKind === "file" ? [] : markdownChapterMarks(primary, "question");
      sections.push(textSection(primary, highlights, void 0, void 0, chapters).marks);
    }
  }
  for (const att of data.attachments ?? []) {
    const source = attachmentText(att);
    if (!source && !isEditableDocument(att)) continue;
    const chapters = isMarkdownAttachment(att) ? markdownChapterMarks(source, "attachment", att.id) : [];
    sections.push([...textSection(source, attachmentHighlights(data, att.id), att.id, void 0, chapters).marks, ...documentMarks(att)]);
  }
  sections.forEach((section, index) => {
    for (const mark of section) marks.push({ ...mark, fraction: (index + mark.fraction) / sections.length });
  });
  marks.sort((a, b) => a.fraction - b.fraction);
  cache.set(data, marks);
  return marks;
}
function rulerChapterExcerpt(data, handle) {
  if (!isChapterRulerHandle(handle)) return;
  const mark = overviewRulerMarks(data).find((mark2) => mark2.id === handle);
  if (!mark?.chapter) return;
  const attachment = mark.attachmentId && data.attachments?.find((att) => att.id === mark.attachmentId);
  const source = attachment ? attachmentText(attachment) : mark.source === "question" ? data.question : data.response;
  return source?.slice(mark.chapter.start, mark.chapter.end).trimEnd();
}

// src/utils.ts
function countTokens(text) {
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 11904 && c <= 40959 || c >= 63744 && c <= 64255 || c >= 65280 && c <= 65519 || c >= 12288 && c <= 12351) cjk++;
  }
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

// src/store/context-builder.ts
function nodeTitle(node) {
  const q = node.data.question.replace(/\s+/g, " ").trim();
  return q.length > 60 ? `${q.slice(0, 60)}\u2026` : q;
}
function renderTurnPart(node, part) {
  const mode = node.data.highlightMode || "off";
  const original = node.data[part];
  if (!original || mode === "off") return original;
  const highlights = conversationHighlightTexts(node.data.highlights, part);
  if (!highlights.size) return original;
  if (mode === "filter") return [...highlights].join("\n\n");
  let tagged = original;
  const fallback = [];
  for (const text of highlights) {
    const re = fuzzyHighlightRegex(text);
    let matched = false;
    if (re) tagged = tagged.replace(re, (m) => {
      matched = true;
      return `[Important] ${m} [/Important]`;
    });
    if (!matched && highlightFoundIn(original, text)) fallback.push(`[Important] ${text} [/Important]`);
  }
  return fallback.length ? `${tagged}

${fallback.join("\n")}` : tagged;
}
function transcriptLines(node) {
  const lines = [];
  if (node.data.question) lines.push(`Q: ${renderTurnPart(node, "question")}`);
  const a = renderTurnPart(node, "response");
  if (a) lines.push(`A: ${a}`);
  return lines;
}
function referenceBlockContent(ref) {
  const chapter = ref.edge && chapterReferenceHandle(ref.edge);
  if (chapter) {
    const text = rulerChapterExcerpt(ref.source.data, chapter);
    return text ? `[Reference]
${text}` : "";
  }
  const lines = [`[Reference: ${nodeTitle(ref.source)}]`];
  if (isRunnableKind(ref.source.data.stepKind)) lines.push(runnableRecord(ref.source.data));
  else lines.push(...transcriptLines(ref.source));
  return lines.join("\n");
}
var RECORD_HEADER = "[Execution record \u2014 an earlier agent turn already ran these tools in its own session. This is a log of what happened there, kept for reference; this conversation has no tools. If the question needs something run or checked, say what to run and why; do not write tool calls, and do not state results you have not seen in the context.]";
var isToolRecord = (att) => att.name.startsWith("tool: ") && att.content.startsWith("[call]");
function recordArgs(call) {
  let parsed;
  try {
    parsed = JSON.parse(call);
  } catch {
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return call.trim();
  const j = parsed;
  const main = j.command ?? j.cmd ?? (Array.isArray(j.queries) ? j.queries.join(" | ") : void 0) ?? j.query ?? j.path ?? j.file_path ?? j.url ?? j.pattern;
  const args = typeof main === "string" ? main : Object.entries(j).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(", ");
  return args.trim();
}
var indent = (s, n) => s.split("\n").map((l) => " ".repeat(n) + l).join("\n");
function recordItem(att) {
  const body = att.content.slice("[call]".length).replace(/^ /, "");
  const cut = body.indexOf("\n[result]\n");
  const call = cut >= 0 ? body.slice(0, cut) : body;
  const result = (cut >= 0 ? body.slice(cut + "\n[result]\n".length) : "").trimEnd() || "(no output)";
  const args = recordArgs(call);
  const head = `- ${att.name.slice("tool: ".length)}:`;
  return `${args.includes("\n") ? `${head}
${indent(args, 4)}` : `${head} ${args}`}
  result:
${indent(result, 4)}`;
}
function hashContext(messages, images = []) {
  const s = JSON.stringify(messages) + `#img:${images.map((i) => i.data.length).join(",")}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h << 5) + h + s.charCodeAt(i) | 0;
  return (h >>> 0).toString(36);
}
var STALE_MARK = "[Stale: this answer was written against an earlier version of its upstream]";
function buildContext(nodeId, nodes, edges, excludedAttachmentIds, includedAttachmentIds, staleIds) {
  return compileContext(nodeId, nodes, edges, "record", excludedAttachmentIds, includedAttachmentIds, staleIds);
}
function compileContext(nodeId, nodes, edges, toolSteps, excludedAttachmentIds, includedAttachmentIds, staleIds) {
  const messages = [];
  const images = [];
  const sources = [];
  const imageSources = [];
  const layerTokens = { material: 0, reference: 0, chain: 0 };
  let layerStart = 0;
  const closeLayer = (layer) => {
    for (let i = layerStart; i < messages.length; i++) layerTokens[layer] += countTokens(messages[i].content);
    layerStart = messages.length;
  };
  const staleSet = staleIds instanceof Set ? staleIds : new Set(staleIds ?? []);
  const { materials, references, mainline } = partitionContext(nodeId, nodes, edges);
  const excludeSet = new Set(excludedAttachmentIds || []);
  const includeOverrides = new Set(includedAttachmentIds || []);
  for (const node of [...materials, ...mainline]) {
    for (const exId of node.data.excludedAttachmentIds || []) {
      if (!includeOverrides.has(exId)) excludeSet.add(exId);
    }
  }
  const seenAttachmentFingerprints = /* @__PURE__ */ new Set();
  const pushAttachments = (node, layer) => {
    const attSource = (att) => ({ layer, nodeId: node.id, attachmentId: att.id, part: "attachment" });
    const pointers = /* @__PURE__ */ new Map();
    let pointerSource = null;
    const records = [];
    for (const att of node.data.attachments || []) {
      if (excludeSet.has(att.id)) {
        if (att.op && att.paths?.length) {
          pointerSource ??= att;
          const set = pointers.get(att.op) ?? /* @__PURE__ */ new Set();
          for (const p of att.paths) set.add(p.split("/").filter(Boolean).pop() ?? p);
          pointers.set(att.op, set);
        }
        continue;
      }
      const fp = attachmentContextKey(att);
      if (att.opaqueFile) {
        if (att.extractedText) {
          messages.push({ role: "user", content: "[File: " + att.name + "]\n" + att.extractedText });
          sources.push(attSource(att));
        }
        continue;
      }
      if (seenAttachmentFingerprints.has(fp)) continue;
      seenAttachmentFingerprints.add(fp);
      if (att.type.startsWith("image/")) {
        if (att.extractedText) {
          messages.push({ role: "user", content: `[Image: ${att.name}]
${att.extractedText}` });
          sources.push(attSource(att));
        }
        if (att.renderMode !== "text-only") {
          images.push({ data: att.content, mimeType: att.type, ...att.extractedText?.trim() ? { hasCompanion: true } : {} });
          imageSources.push({ nodeId: node.id, attachmentId: att.id });
        }
      } else if (isEditableDocument(att)) {
        const body = documentCopyText(att);
        const label = att.type === "application/pdf" ? "PDF" : "File";
        if (body || att.editedText !== void 0) {
          messages.push({ role: "user", content: `[${label}: ${att.name}]
${body}` });
        } else {
          messages.push({ role: "user", content: att.type === "application/pdf" ? `[PDF: ${att.name} \u2014 no extracted text yet (scanned or still extracting). The reader's Recognize can turn its pages into readable text.]` : `[File: ${att.name} \u2014 no extracted text yet]` });
        }
        sources.push(attSource(att));
      } else if (att.type === "text/html") {
        const body = att.extractedText?.trim();
        messages.push({
          role: "user",
          content: body ? `[File: ${att.name}]
${body}` : `[File: ${att.name} \u2014 HTML with no extractable text yet]`
        });
        sources.push(attSource(att));
      } else if (isNotebook(att)) {
        messages.push({ role: "user", content: notebookContext(att) });
        sources.push(attSource(att));
        if (att.renderMode !== "text-only") {
          for (const f of att.figures ?? []) {
            images.push({ data: f.data, mimeType: f.mimeType, hasCompanion: true });
            imageSources.push({ nodeId: node.id, attachmentId: att.id });
          }
        }
      } else if (toolSteps === "record" && isToolRecord(att)) {
        records.push(att);
      } else {
        messages.push({ role: "user", content: `[File: ${att.name}]
${att.content}` });
        sources.push(attSource(att));
      }
    }
    if (records.length > 0) {
      messages.push({ role: "user", content: `${RECORD_HEADER}
${records.map(recordItem).join("\n")}` });
      sources.push({ ...attSource(records[0]), attachmentIds: records.map((a) => a.id) });
    }
    if (pointers.size > 0 && pointerSource) {
      const parts = [...pointers.entries()].map(([op, set]) => `${op}: ${[...set].join(", ")}`);
      const where = node.data.agentSession?.cwd ?? node.data.importSource?.cwd;
      messages.push({ role: "user", content: `[Files this turn touched${where ? ` in ${where}` : ""} \u2014 contents not included] ${parts.join("; ")}` });
      sources.push(attSource(pointerSource));
    }
  };
  for (const node of materials) {
    if (node.data.archived) continue;
    pushAttachments(node, "material");
    if (node.data.question) {
      const content = node.data.stepKind === "markdown" ? `[Markdown]
${node.data.question}` : node.data.stepKind === "link" ? `[Link snapshot: ${node.data.linkUrl ?? ""} @ ${(node.data.linkFetchedAt ?? "").slice(0, 10)}]
${node.data.question}` : node.data.question;
      messages.push({ role: "user", content });
      sources.push({ layer: "material", nodeId: node.id, part: "question" });
    }
  }
  closeLayer("material");
  for (const ref of references) {
    if (ref.source.data.archived) continue;
    const content = referenceBlockContent(ref);
    if (!content) continue;
    messages.push({ role: "user", content });
    const chapterHandle = chapterReferenceHandle(ref.edge);
    sources.push({
      layer: "reference",
      refSourceId: ref.source.id,
      part: "reference",
      ...chapterHandle ? { chapterHandle } : {}
    });
  }
  closeLayer("reference");
  for (const node of mainline) {
    if (node.data.archived) continue;
    pushAttachments(node, "chain");
    if (isRunnableKind(node.data.stepKind)) {
      messages.push({ role: "user", content: runnableRecord(node.data) });
      sources.push({ layer: "chain", nodeId: node.id, part: node.data.runResult ? "response" : "question" });
      continue;
    }
    if (node.data.question) {
      messages.push({ role: "user", content: renderTurnPart(node, "question") });
      sources.push({ layer: "chain", nodeId: node.id, part: "question" });
    }
    if (node.data.response) {
      const rendered = renderTurnPart(node, "response");
      messages.push({ role: "assistant", content: staleSet.has(node.id) ? `${STALE_MARK}
${rendered}` : rendered });
      sources.push({ layer: "chain", nodeId: node.id, part: "response" });
    }
  }
  closeLayer("chain");
  return { messages: messages.map((message, i) => ({ ...message, canvasSource: sources[i] })), images: images.map((image, i) => ({ ...image, canvasSource: imageSources[i] })), layerTokens, sources, imageSources };
}
export {
  buildContext,
  countTokens,
  hashContext
};
