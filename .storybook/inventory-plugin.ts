import path from 'node:path';
import { normalizePath, type Plugin } from 'vite';
import { isInventoryInput, syncWorkbenchInventory } from '../scripts/workbench-inventory.mjs';
import { refreshWorkbenchOwnership } from './ownership-instrumentation';

export function workbenchInventory(): Plugin {
  let dispose: (() => void) | undefined;
  return {
    name: 'workbench-inventory',
    configureServer(server) {
      const root = server.config.root;
      const cache = new Map();
      const generated = 'workbench/generated/inventory.json';
      let timer: ReturnType<typeof setTimeout> | undefined;
      let failed = false;

      function refreshOwnership() {
        // A source can have already been transformed before the debounced scan,
        // or an independent build can publish the same catalog first.
        let invalidated = false;
        for (const file of refreshWorkbenchOwnership(root)) {
          const modules = server.moduleGraph.getModulesByFile(normalizePath(path.join(root, file)));
          if (!modules) continue;
          for (const mod of modules) server.moduleGraph.invalidateModule(mod);
          invalidated = true;
        }
        return invalidated;
      }
      function refresh(regenerate: boolean) {
        try {
          if (regenerate) syncWorkbenchInventory(root, { cache });
          const invalidated = refreshOwnership();
          if (failed || invalidated) server.ws.send({ type:'full-reload' });
          failed = false;
        } catch (cause) {
          const error = cause instanceof Error ? cause : new Error(String(cause));
          server.config.logger.error('[workbench-inventory] ' + error.message);
          server.ws.send({ type:'error', err:{ message:error.message, stack:error.stack ?? '', plugin:'workbench-inventory' } });
          failed = true;
        }
      }
      const onFile = (event: string, absolute: string) => {
        if (event !== 'add' && event !== 'change' && event !== 'unlink') return;
        const file = normalizePath(path.relative(root, absolute));
        if (file === generated && event !== 'unlink') {
          refresh(false);
        } else if (isInventoryInput(file)) {
          clearTimeout(timer);
          timer = setTimeout(() => refresh(true), 75);
        }
      };
      server.watcher.on('all', onFile);
      server.watcher.add(['src/components', 'src/App.tsx', 'src/design-system/typography-registry.json',
        'workbench/examples', 'workbench/surfaces.json'].map(file => path.join(root, file)));
      dispose = () => {
        clearTimeout(timer);
        server.watcher.off('all', onFile);
      };
      // Catch edits made between the initial Storybook index and watcher setup.
      refresh(true);
    },
    closeBundle() { dispose?.(); },
  };
}
