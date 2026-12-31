'use strict';
const { randomUUID } = require('node:crypto');

// One schema and one short policy for all four transports. No folder names,
// grants, attachment paths or node IDs belong in the session instructions.
const fileRules = 'Use canvas_files. Resolve inputs without copying. Prepare outputs, scratch in cwd. Edit originals or publish only on request. Office via review. No other writes.';
const fileTool = {
  name: 'canvas_files',
  description: 'roots(offset), list(root=canvas,path=relative,offset), resolve(nodeNumber,index from 1). prepare(type,name) gives a free path. publish(name) binds your saved deliverable.',
  inputSchema: {
    type: 'object', required: ['action'], additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['roots', 'list', 'resolve', 'prepare', 'publish'] },
      root: { type: 'string' }, path: { type: 'string' }, offset: { type: 'integer', minimum: 0 },
      nodeNumber: { type: 'integer', minimum: 1 }, index: { type: 'integer', minimum: 1 },
      type: { type: 'string', enum: ['deliverable', 'draft', 'script'] }, name: { type: 'string' },
    },
  },
};

// The separate canvas_call action named canvas_files uses mode and review
// plans. It must not be reachable via a grant to the direct file tool.
function isFileAction(args) {
  return !!args && typeof args === 'object' && !Array.isArray(args) &&
    fileTool.inputSchema.properties.action.enum.includes(args.action) && !Object.hasOwn(args, 'mode');
}

// The canvas owns the per-turn grants. The host forwards exactly one tool
// through the existing run-scoped request/reply channel, never a raw tree op.
function fileChannel(emit) {
  const pending = new Map();
  const cancelled = { success: false, text: 'File call cancelled.' };
  let closed = false;
  return {
    call(args) {
      if (closed || !isFileAction(args)) return Promise.resolve(cancelled);
      const id = 'files-' + randomUUID();
      return new Promise(resolve => {
        pending.set(id, resolve);
        emit({ type: 'canvas_tool_call', tool: fileTool.name, id, callId: id, arguments: args });
      });
    },
    answer(id, reply) {
      const resolve = pending.get(id);
      if (!resolve) return false;
      pending.delete(id);
      resolve(typeof reply?.success === 'boolean' && typeof reply.text === 'string' ? reply : cancelled);
      return true;
    },
    close() {
      closed = true;
      for (const resolve of pending.values()) resolve(cancelled);
      pending.clear();
    },
  };
}

module.exports = { fileRules, fileTool, fileChannel, isFileAction, piFileRequest: 'thoughtdag:canvas_files:v1' };
