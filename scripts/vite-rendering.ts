import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export function renderingPlugins(reactOptions?: Parameters<typeof react>[0]) {
  return [react(reactOptions), tailwindcss()];
}

// The document package resolves its ZIP worker relative to the module.
// Prebundling relocates that module without its adjacent assets directory.
export const renderingOptimizeDeps = { exclude: ['superdoc', '@superdoc/docx-engine'] };
