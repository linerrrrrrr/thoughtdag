'use strict';

const nodeNumber = { type: 'integer', minimum: 1, description: 'The stable number shown on the node, for example 6 for #6.' };
const source = { type: 'string', description: 'The full node body. For a runnable node, supply the exact program as plain text.' };
const displayName = { type: 'string', description: 'Optional label on the canvas.' };

function tool(name, description, properties, required) {
  return { type: 'function', name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

const canvasTools = [
  tool('canvas_list_nodes', 'List the nodes available to this turn, including connected context, explicit # references and nodes created during the turn.', {}, []),
  tool('canvas_read_node', 'Read a node by number and get its current body and revision for editing.', { nodeNumber }, ['nodeNumber']),
  tool('canvas_create_node', 'Create a node on the active canvas. Returns its assigned number and revision. Saving code does not run it.', {
    kind: { type: 'string', enum: ['markdown', 'python', 'notebook-cell', 'cli'] }, source, displayName,
  }, ['kind', 'source']),
  tool('canvas_edit_node', 'Edit an existing node in place. Supply at least one of source and displayName. If the revision changed, read it again and incorporate the newer edits before retrying.', {
    nodeNumber, revision: { type: 'string', description: 'Revision returned by reading, creating or editing this node.' }, source, displayName,
  }, ['nodeNumber', 'revision']),
];

const canvasToolInstructions = [
  'When the user asks to create or edit a canvas node, perform the change with the canvas tools. A reference such as #6 identifies a node on this canvas.',
  'Read the target with canvas_read_node before editing it. Use the returned revision and keep unrelated code and existing content intact. Use canvas_create_node for new nodes.',
  'These tools update the open canvas and return its actual result. Report success only after the tool confirms it. If an operation fails, use its error to resolve the issue.',
  'The application owns canvas storage. Never edit its database, backups or persisted graph files directly. An ordinary workspace file cannot change a canvas node. For an attached document, use its supplied native file path.',
].join(' ');

module.exports = { canvasTools, canvasToolInstructions };
