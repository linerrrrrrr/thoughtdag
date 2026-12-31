import files from './canvas-files.cjs';

// RPC's input envelope carries a private extension request. PiProcess
// intercepts it before the ordinary dialog path, including on cancellation.
export default function registerFiles(pi) {
  const { name, description, inputSchema } = files.fileTool;
  pi.registerTool({
    name, label: name, description, parameters: inputSchema,
    async execute(_callId, args, signal, _update, ctx) {
      const result = await ctx.ui.input(files.piFileRequest, JSON.stringify(args), { signal });
      if (!result) throw new Error('File call cancelled.');
      const { success, text } = JSON.parse(result);
      if (!success) throw new Error(text);
      return { content: [{ type: 'text', text }], details: {} };
    },
  });
}
