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
    theme: {
      description: '组件主题',
      toolbar: {
        icon: 'paintbrush',
        items: [{ value: 'light', title: '浅色' }, { value: 'dark', title: '深色' }],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'light' },
  decorators: [function WithTheme(Story, { globals }) {
    useLayoutEffect(() => {
      document.documentElement.dataset.theme = globals.theme === 'dark' ? 'dark' : 'light';
    }, [globals.theme]);
    return <Story />;
  }],
};

export default preview;
