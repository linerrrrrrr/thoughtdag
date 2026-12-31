// A fresh Pi process loads this extension only for a canvas-enabled turn.
import bridge from './canvas-tool-client.cjs';

export default function registerCanvas(pi) {
  const client = bridge.takeClient();
  if (!client) return;
  for (const { name, description, inputSchema } of client.tools) {
    pi.registerTool({
      name, label: name, description, parameters: inputSchema,
      async execute(id, args, signal) {
        signal?.throwIfAborted();
        const result = await client.call(name, args, id);
        signal?.throwIfAborted();
        if (!result.success) throw new Error(result.text);
        return { content: [{ type: 'text', text: result.text }], details: {} };
      },
    });
  }
}
