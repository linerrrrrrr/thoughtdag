import type { Plugin } from 'vite';

/** The pinned legacy API checks hundreds of command names when it describes
 * capabilities. Its commands getter constructs transaction-bound functions,
 * so rebuilding that dictionary for every name stalls selection updates.
 * Keep only names for this synchronous read; command execution stays native. */
export function docxCapabilities(): Plugin {
  const commandCheck = 'function hasCommand(editor, command$1) {\n\treturn typeof editor.commands?.[command$1] === "function";\n}';
  const start = 'function getDocumentApiCapabilities(editor) {';
  const end = '\nfunction isDocumentEmpty(editor) {';
  return {
    name: 'thoughtdag-docx-capabilities',
    enforce: 'pre',
    transform(source, id) {
      if (!id.replaceAll('\\', '/').includes('/superdoc-legacy/dist/chunks/') || !source.includes(start)) return;
      if ([commandCheck, start, end].some(marker => source.split(marker).length !== 2)
        || source.includes('thoughtdagCapabilityRead')) {
        this.error('The pinned DOCX capability reader changed. Check command availability before updating it.');
      }
      const from = source.indexOf(start), to = source.indexOf(end, from);
      const body = source.slice(from + start.length, to).trimEnd();
      if (!body.endsWith('}')) this.error('The pinned DOCX capability reader has an unexpected boundary.');
      const replacement = `${start}
  const previousRead = thoughtdagCapabilityRead;
  const commands = editor.commands;
  thoughtdagCapabilityRead = {
    editor,
    names: new Set(Object.keys(commands ?? {}).filter(name => typeof commands[name] === "function")),
  };
  try {${body.slice(0, -1)}
  } finally {
    thoughtdagCapabilityRead = previousRead;
  }
}
`;
      return {
        code: (source.slice(0, from) + replacement + source.slice(to)).replace(commandCheck, `let thoughtdagCapabilityRead;
function hasCommand(editor, command$1) {
  const read = thoughtdagCapabilityRead;
  return read?.editor === editor ? read.names.has(command$1) : typeof editor.commands?.[command$1] === "function";
}`),
        map: null,
      };
    },
  };
}
