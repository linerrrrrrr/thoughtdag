import './offline-preview';
import { useLayoutEffect } from 'react';
import type { Preview } from '@storybook/react-vite';
import '@fontsource-variable/inter/index.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import '../src/index.css';
import '../src/components/LandingPage.css';
import '../src/components/CanvasLayoutPanel.css';
import './preview.css';
import { useI18n } from '../src/i18n';
import { useAppearance } from '../src/lib/appearance';

document.documentElement.lang = 'zh-CN';
document.body.dataset.typeSurface = 'screen';
useI18n.setState({ lang: 'zh' });

const preview: Preview = {
  parameters: {
    options: {storySort:{order:['全局画布','目录','设计系统','组件','输入区','基础控件']}},
    layout: 'fullscreen',
    backgrounds: { disable: true },
  },
  globalTypes: {
    theme: { description: '组件主题' },
  },
  initialGlobals: { theme: 'light' },
  decorators: [function WithTheme(Story, { globals }) {
    useLayoutEffect(() => {
      // Embedded examples follow the preview in place. Standalone links use their own globals.
      const host = new URLSearchParams(location.search).has('wb-example')
        ? window.frameElement?.ownerDocument.documentElement : null;
      const apply = () => {
        const lighting = (host?.dataset.theme ?? globals.theme) === 'dark' ? 'dark' : 'light';
        document.documentElement.dataset.theme = lighting;
        useAppearance.setState({ lighting, resolved: lighting });
      };
      apply();
      if (!host) return;
      const observer = new MutationObserver(apply);
      observer.observe(host, { attributes: true, attributeFilter: ['data-theme'] });
      return () => observer.disconnect();
    }, [globals.theme]);
    return <Story />;
  }],
};

export default preview;
