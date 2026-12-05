import type { StorybookConfig } from '@storybook/react-vite';
import { nativeStatusPages } from './native-status-pages.ts';
import { sidebarManagerAsset } from './manager-sidebar.ts';
import { syncWorkbenchInventory } from '../scripts/workbench-inventory.mjs';

// Storybook reads CSF files to build its index before starting the Vite preview.
syncWorkbenchInventory();

const config: StorybookConfig = {
  framework: {
    name: '@storybook/react-vite',
    options: { builder: { viteConfigPath: '.storybook/vite.config.ts' } },
  },
  stories: ['../workbench/**/*.stories.tsx'],
  staticDirs: [
    ...['tutorial', 'whats-new', 'covers'].map(name => ({ from: '../public/' + name, to: '/' + name })),
    ...sidebarManagerAsset(),
  ],
  async viteFinal(config) {
    // The builder replaces server options when it creates its middleware server.
    const { mergeConfig } = await import('vite');
    return mergeConfig(config, {
      plugins: [nativeStatusPages()],
      server: {
        fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/local-data/**', '**/Canvas Files/**'] },
        watch: { ignored: ['**/local-data/**', '**/Canvas Files/**', '**/local-tests/**', '**/storybook-static/**'] },
      },
    });
  },
  core: { disableTelemetry: true },
  // The workbench draws its own pick and area outlines. Storybook's unused
  // highlighter otherwise reads every element's overflow on subtree changes.
  features: { sidebarOnboardingChecklist: false, highlight: false },
};

export default config;
