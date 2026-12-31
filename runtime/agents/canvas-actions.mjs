// Shared by the native validator and the lazy renderer. Keep examples executable.
import { z } from 'zod';

export const topics = {
  read: 'Access, selection, search, text, versions, status',
  write: 'Drafts, models, content, batch, copy, archive, delete',
  layout: 'Viewport, coordinates, neighbors, align, arrange, frames',
  graph: 'Connections, traversal, context, impact, batch creation',
  review: 'Apply a preview, undo, redo, highlights, summaries',
  run: 'Send, replay, stop, execute, merge, weave, queues',
  files: 'Attachments, links, folders, Office, import',
  workspace: 'Projects, settings, export, share, backup, permissions',
  maps: 'Mind maps and research discussions',
};

/**
 * @template {z.ZodRawShape} T
 * @param {keyof typeof topics} group
 * @param {string} summary
 * @param {T} fields
 * @param {object} example
 * @param {string} [notes]
 */
function op(group, summary, fields, example, notes) {
  return { group, summary, schema: z.strictObject(fields), example, notes };
}
const n = z.number().int().positive();
const offset = z.number().int().nonnegative().optional();
const number = { nodeNumber: n };
const ref = z.union([n, z.string().regex(/^f[1-9][0-9]*$/)]);
const targets = { targets: z.array(ref).min(1).max(100) };
const numbers = z.array(n).min(1).max(100);
const flag = z.boolean().optional();
const title = z.string().max(256);
const short = z.string().trim().min(1).max(128);
const question = z.string().max(16384);
const coordinate = z.number().min(-1e7).max(1e7);
const size = z.number().positive().max(100000);
const model = z.string().min(1).max(256);
export const lane = z.enum(['chat', 'agent', 'api', 'codex', 'codex-chat']);
export const tuning = { model: model.optional(), effort: z.string().trim().max(64).optional(), fast: flag };
export const coords = { x: coordinate.optional(), y: coordinate.optional() };
const relation = z.enum(['continue', 'reference', 'association']);
const route = z.enum(['auto', 'curve', 'orthogonal']);
const temp = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/);
const endpoint = z.union([n, temp]);
const preview = 'Preview only. If requested, call canvas_apply with the returned planId. Never retry uncertain effects.';
const plan = (/** @type {string} */ extra) => preview + ' ' + extra;
const sample = { nodeNumber: 6 };
const runId = z.string().min(1).max(64);
const check = { runId: runId.optional(), nodeNumber: n.optional() };

export const actions = {
  canvas_apply: op('review', 'Commit a single live preview', { planId: z.string().min(1).max(64) }, { planId: '<planId>' },
    'One use, same turn and active canvas, expires in 2 minutes. Human review for sensitive actions. Cancellation is final.'),
  canvas_access: op('read', 'Request additional scope from the person', {
    scope: z.enum(['selection', 'canvas', 'nodes']), nodeNumbers: numbers.optional(), access: z.enum(['geometry', 'text', 'edit']),
  }, { scope: 'selection', access: 'geometry' }, 'Immediate human review. Supply nodeNumbers only for nodes. Text includes saved versions and marks. Edit grants revision-checked Markdown/code edits or reviewed Office access only.'),
  canvas_view: op('layout', 'Visible rectangle, focus and scoped selection', { offset }, {}),
  canvas_select: op('layout', 'Select, focus, fit or center the viewport', {
    mode: z.enum(['select', 'focus', 'fit', 'center', 'clear']), targets: targets.targets.optional(),
    x: coordinate.optional(), y: coordinate.optional(), zoom: z.number().positive().max(10).optional(),
  }, { mode: 'fit', targets: [6, 7] }, plan('Center uses world x,y and optional zoom. Selection grants no access.')),
  canvas_inspect: op('read', 'Node state, blockers, capabilities and staleness', { target: ref }, { target: 6 }),
  canvas_text: op('read', 'Page through authorized saved text', {
    ...number, part: z.enum(['question', 'answer', 'summary', 'output', 'draft']), version: n.optional(), offset,
    limit: z.number().int().min(1).max(4096).optional(),
  }, { ...sample, part: 'answer' }, 'Versions start at 1. Default 1000 characters. Saved drafts this turn wrote can be re-read until changed. No editor drafts.'),
  canvas_search: op('read', 'Search scoped text, return short extracts', {
    query: z.string().min(1).max(200), selection: flag, nodeNumbers: numbers.optional(), offset,
  }, { query: 'result', selection: true }),
  canvas_nearby: op('layout', 'Nearest boxes, gaps, alignment and overlap', {
    ...number, nodeNumbers: numbers.optional(), offset, overlapOnly: flag,
  }, sample),
  canvas_frames: op('layout', 'Frame refs, bounds and membership', { frame: ref.optional(), offset }, {},
    'Pass a frame ref such as f1 for its scoped members. Request selection or canvas geometry to include existing frames.'),
  canvas_transform: op('layout', 'Preview batch move, resize, aspect and height', {
    changes: z.array(z.strictObject({ target: ref, ...coords, dx: coordinate.optional(), dy: coordinate.optional(),
      width: size.optional(), height: size.optional(), lockAspectRatio: flag, autoHeight: flag, fitContentHeight: z.literal(true).optional() })).min(1).max(100),
  }, { changes: [{ target: 6, x: 100, width: 560 }] }, plan('World x,y or relative dx,dy. Carrying frames move members. Check applied size after editor limits.')),
  canvas_arrange: op('layout', 'Manual alignment or distribution', {
    ...targets, mode: z.enum(['left','center','right','top','middle','bottom','distribute-horizontal','distribute-vertical']),
    reference: z.enum(['selection','viewport']).optional(),
  }, { targets: [6, 7], mode: 'top' }, preview),
  canvas_layout: op('layout', 'Automatic layout in conversation order', {
    ...targets, direction: z.enum(['vertical','horizontal']), method: z.enum(['manual','chains','layers']).optional(),
    density: z.enum(['compact','standard','relaxed']).optional(), route: route.optional(),
  }, { targets: [6, 7], direction: 'vertical' }, plan('Defaults chains, standard and auto. Manual sets preferences only.')),
  canvas_layer: op('layout', 'Change stacking order', { ...targets, mode: z.enum(['forward','backward','front','back']) },
    { targets: [6], mode: 'front' }, preview),
  canvas_frame: op('layout', 'Enclose, edit, fit, select members or copy frames', {
    ...targets, mode: z.enum(['create','edit','fit','contents','copy','copyWithContents']),
    title: title.optional(), color: z.enum(['gray','violet','amber','green','sky','rose']).optional(), carry: flag,
  }, { targets: [6,7], mode: 'create' }, plan('Create from node numbers. Use frame refs for other modes. Only edit accepts title/color/carry.')),
  canvas_graph: op('graph', 'Scoped ancestors, descendants or related nodes', {
    ...number, direction: z.enum(['up','down','both']), depth: n.max(100).optional(), include: z.enum(['continue','context','all']).optional(), offset,
  }, { ...sample, direction: 'down' }, 'Default continuation paths only, up to 100 hops.'),
  canvas_preview_context: op('graph', 'Recompile incoming sources, versions and token estimates', { ...number, offset }, sample,
    'Current graph excluding old answer. Delta compares estimated incoming text to the turn that owns these tools.'),
  canvas_edges: op('graph', 'Batch connect, change, reorder or remove edges', {
    previewContext: flag,
    changes: z.array(z.strictObject({ from: n, to: n, mode: z.enum(['add','edit','remove']), relation: relation.optional(),
      route: z.enum(['inherit','auto','curve','orthogonal']).optional(), label: z.string().max(120).optional(),
      contextOrder: z.number().int().nonnegative().optional(), highlightPrompt: z.string().max(4000).optional() })).min(1).max(50),
  }, { changes: [{ from: 6, to: 7, mode: 'add', relation: 'continue' }] }, plan('Specify relation when adding. Set previewContext for incoming token/image deltas.')),
  canvas_build: op('graph', 'Create a connected batch without sending', {
    anchorNumber: n.optional(), nodes: z.array(z.strictObject({ key: temp, kind: z.enum(['markdown','python','cli','notebook-cell',...lane.options]),
      text: question, displayName: title.optional(), ...tuning, ...coords })).min(1).max(20),
    edges: z.array(z.strictObject({ from: endpoint, to: temp, relation })).max(50).optional(),
  }, { nodes: [{ key: 'a', kind: 'chat', text: 'Input' }, { key: 'b', kind: 'agent', text: 'Summarize' }],
    edges: [{ from: 'a', to: 'b', relation: 'continue' }] }, plan('Keys are local to this batch. Numbers are existing sources. Supply x and y together.')),
  canvas_nodes: op('write', 'Copy, archive, fold or delete a batch', {
    ...targets, mode: z.enum(['copy','archive','unarchive','collapse','expand','delete']),
  }, { targets: [6,7], mode: 'copy' }, preview),
  canvas_update: op('write', 'Rename, edit unsent draft or saved answer', {
    ...number, field: z.enum(['displayName','draft','answer']), text: z.string().max(262144),
  }, { ...sample, field: 'draft', text: 'Compare' }, plan('Changing a sent question requires canvas_generate mode ask.')),
  canvas_model: op('write', 'Change execution lane, model and reasoning options', {
    ...number, kind: lane.optional(), ...tuning,
  }, { ...sample, effort: 'high' }, plan('Keep the model when only changing effort. Empty effort resets to provider default.')),
  canvas_version: op('write', 'Switch or delete an answer version', {
    ...number, mode: z.enum(['prev','next','delete']), version: n.optional(),
  }, { ...sample, mode: 'prev' }, plan('Delete needs a 1-based version. The last version cannot be removed.')),
  canvas_history: op('review', 'Undo or redo a local canvas step', { mode: z.enum(['undo','redo']) }, { mode: 'undo' }, preview),
  canvas_marks: op('review', 'Read highlights or preview a highlight change', {
    ...number, mode: z.enum(['list','add','remove','off','tag','filter']), source: z.enum(['question','answer']).optional(),
    text: z.string().min(1).max(8192).optional(), index: n.optional(), offset,
  }, { ...sample, mode: 'list' }, plan('List reads immediately. Add exact text. Remove by 1-based index.')),
  canvas_summary: op('review', 'Set material or active answer summary', {
    ...number, text: question, topic: title.optional(),
  }, { ...sample, text: 'Summary' }, preview),
  canvas_generate: op('run', 'Send draft, edit and ask, regenerate, replay or stop', {
    ...number, mode: z.enum(['send','ask','regenerate','replay','stop']), question: question.optional(),
  }, { ...sample, mode: 'send' }, plan('Ask requires question. Send uses saved draft. Generation may spend credits or start tools.')),
  canvas_dispatch: op('run', 'Send a batch of unsent drafts in dependency order', {
    nodeNumbers: z.array(n).min(1).max(20), concurrency: n.max(4).optional(),
  }, { nodeNumbers: [7,8,9], concurrency: 2 },
  plan('Review the prompts, inputs and models once. Default concurrency 1. Wait by runId. Failed inputs block dependents. Keep this turn and canvas active.')),
  canvas_status: op('run', 'Inspect a dialogue or dispatched group', check, sample,
    'Use a nodeNumber or a runId from apply. Distinguish pending, running, awaiting_approval, completed, interrupted, failed and skipped.'),
  canvas_wait: op('run', 'Wait for completion or approval', {
    ...check, timeoutMs: n.max(20000).optional(),
  }, { runId: '<runId>' }, 'Use one nodeNumber or runId. Timeout returns current progress. Do not resubmit.'),
  canvas_result: op('run', 'Read one unchanged answer sent by this turn', {
    ...number, runId, offset, limit: n.max(12000).optional(),
  }, { ...sample, runId: '<runId>' }, 'Page after completion. For older answers use canvas_access with text scope and canvas_text.'),
  canvas_cancel: op('run', 'Cancel pending steps and stop active work in a group', { runId },
    { runId: '<runId>' }, plan('Only this turn’s sends. Already sent work may still incur charges.')),
  canvas_execute: op('run', 'Start or interrupt a saved code node', { ...number, mode: z.enum(['start','interrupt']) },
    { ...sample, mode: 'start' }, preview),
  canvas_combine: op('run', 'Generate a merge or weave highlights', {
    nodeNumbers: numbers, mode: z.enum(['merge','weave']), intent: question.optional(),
  }, { nodeNumbers: [6,7], mode: 'merge' }, preview),
  canvas_queue: op('run', 'Inspect or manage prompts and dispatch', {
    ...number, mode: z.enum(['status','open','hide','add','edit','delete','reorder','start','pause']),
    index: n.optional(), text: question.optional(), kind: z.enum(['queue','guide']).optional(), order: numbers.optional(), offset,
  }, { ...sample, mode: 'status' }, plan('Status reads lengths only. Pause before editing. Use 1-based indices. Opening a new queue creates one blank item.')),
  canvas_attachments: op('files', 'Inspect files or edit forwarding and rendering', {
    ...number, mode: z.enum(['list','copy','remove','exclude','include','full','text-only','forwardTools','hideTools']),
    index: n.optional(), destination: n.optional(), offset,
  }, { ...sample, mode: 'list' }, plan('List reads metadata only. Use 1-based indices. Copy a local attachment to a destination node.')),
  canvas_material: op('files', 'Fetch a link, refresh or create blank Office document', {
    kind: z.enum(['link','refresh','docx','xlsx','pptx']), url: z.string().url().max(4096).optional(), nodeNumber: n.optional(),
  }, { kind: 'docx' }, plan('For refresh supply nodeNumber. For link supply http(s) url.')),
  canvas_files: op('files', 'Browse or manage the visible canvas file tree', {
    mode: z.enum(['list','mkdir','rename','copy','move','delete','import']), path: z.string().max(1024).optional(),
    name: short.optional(), destination: z.string().max(1024).optional(), offset,
  }, { mode: 'list' }, plan('Relative paths. List requests read approval. mkdir uses parent path, rename uses name. Move/copy use destination directory.')),
  canvas_projects: op('workspace', 'Browse projects or organize the library', {
    mode: z.enum(['list','create','duplicate','switch','rename','archive','unarchive','delete','newFolder','renameFolder','move']),
    project: short.optional(), folder: short.optional(), name: short.optional(), offset,
  }, { mode: 'list' }, plan('List requests read approval. Use returned refs. Default project=current. Moving without folder moves to root.')),
  canvas_export: op('workspace', 'Export or back up the current canvas', {
    format: z.enum(['json','html','markdown','workspace','backup','events']), nodeNumbers: numbers.optional(),
  }, { format: 'markdown', nodeNumbers: [6] }, plan('Only markdown uses nodeNumbers. Other formats cover the current project.')),
  canvas_settings: op('workspace', 'Read or change non-secret preferences', {
    key: z.enum(['wheelPans','webSearchEnabled','scholarSearchEnabled','memoryEnabled','recallEnabled','annotationsHidden','explicitContextOnly','canvasDetail','selectedModel']),
    value: z.union([z.boolean(),model]).optional(),
  }, { key: 'canvasDetail' }, plan('Omit value to read. Detail: auto/compact/summary/full. Model: exact ID. Others: boolean.')),
  canvas_open: op('workspace', 'Open user controls for import, restore, share or configuration', {
    panel: z.enum(['reader','import','backup','share','files','general','nodes','edges','highlights','office','providers','agents','judge','tools','memory','condense']),
    nodeNumber: n.optional(),
  }, { panel: 'share' }, plan('Reader takes nodeNumber for native viewing or editing. Person chooses files, publishes, restores or grants permissions.')),
};
