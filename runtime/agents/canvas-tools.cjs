'use strict';

const nodeNumber = { type: 'integer', minimum: 1, description: 'The stable number shown on the node, for example 6 for #6.' };
const source = { type: 'string', description: 'The full node body. For a runnable node, supply the exact program as plain text.' };
const displayName = { type: 'string', description: 'Optional label on the canvas.' };

function tool(name, description, properties, required) {
  return { type: 'function', name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

const canvasTools = [
  tool('canvas_list_nodes', 'List node numbers, kinds and labels available to this turn, including connected context, explicit # references and nodes created during the turn. Use canvas_read_node for current contents or file paths.', {}, []),
  tool('canvas_read_node', 'Read a node by number. Returns the current body and revision for Markdown/code, or the native file metadata, filePath and file revision for a file node.', { nodeNumber }, ['nodeNumber']),
  tool('canvas_create_node', 'Create a node on the active canvas. For kind=file, supply filePath for an existing file and omit source. For Markdown/code, supply source and omit filePath. Returns the actual node number and revision after saving. Saving code does not run it.', {
    kind: { type: 'string', enum: ['markdown', 'file', 'python', 'notebook-cell', 'cli'] }, source, displayName,
    filePath: { type: 'string', description: 'Required for kind=file: an existing file relative to the visible canvas folder, using forward slashes, for example chapters/01.docx. This is not relative to the agent working directory. From .thoughtdag/work, save the file at ../../chapters/01.docx first. Absolute paths, parent traversal and internal .thoughtdag files are not accepted.' },
  }, ['kind']),
  tool('canvas_edit_node', 'Edit an existing Markdown or code node in place. Supply at least one of source and displayName. If the revision changed, read it again and incorporate the newer edits before retrying. File contents are edited through their native files, not this tool.', {
    nodeNumber, revision: { type: 'string', description: 'Revision returned by reading, creating or editing this node.' }, source, displayName,
  }, ['nodeNumber', 'revision']),
];

const canvasToolInstructions = [
  'When the user asks to create or edit a canvas node, perform the change with the canvas tools. A reference such as #6 identifies a node on this canvas.',
  'Read the target with canvas_read_node before editing it. Use the returned revision and keep unrelated code and existing content intact. Use canvas_create_node for new nodes.',
  'When asked to put generated or split documents on the canvas, save each finished file in the visible canvas folder, then call canvas_create_node with kind=file and its canvas-relative filePath. Create one native file node per file. Use the returned node numbers to report completion. Do not substitute Markdown links for requested file nodes or use desktop automation for this operation.',
  'These tools update the open canvas and return its actual result. Report success only after the tool confirms it. If an operation fails, use its error to resolve the issue.',
  'The application owns canvas storage. Never edit its database, backups or persisted graph files directly. Saving a new workspace file does not place it on the canvas until canvas_create_node succeeds. For an attached document, edit its supplied native file path; filePath returned by canvas tools is relative to the visible canvas folder (../../filePath from .thoughtdag/work). Native file saves refresh bound file nodes.',
].join(' ');

module.exports = { canvasTools, canvasToolInstructions };
