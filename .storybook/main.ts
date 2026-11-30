import type { StorybookConfig } from '@storybook/react-vite';

const config: StorybookConfig = {
  framework: {
    name: '@storybook/react-vite',
    options: { builder: { viteConfigPath: '.storybook/vite.config.ts' } },
  },
  stories: ['../workbench/**/*.stories.tsx'],
  staticDirs: ['tutorial', 'whats-new', 'covers'].map(name => ({ from: '../public/' + name, to: '/' + name })),
  async viteFinal(config) {
    // The builder replaces server options when it creates its middleware server.
    const { mergeConfig } = await import('vite');
    return mergeConfig(config, {
      server: {
        fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/local-data/**'] },
        watch: { ignored: ['**/local-data/**', '**/local-tests/**', '**/storybook-static/**'] },
      },
    });
  },
  core: { disableTelemetry: true },
  // The workbench draws its own pick and area outlines. Storybook's unused
  // highlighter otherwise reads every element's overflow on subtree changes.
  features: { sidebarOnboardingChecklist: false, highlight: false },
};

export default config;
