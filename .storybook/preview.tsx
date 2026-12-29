import './offline-preview';
import { useLayoutEffect } from 'react';
import type { Preview } from '@storybook/react-vite';
import '../src/index.css';
import './preview.css';
import { bindDocumentLanguage, useI18n } from '../src/i18n';
import { useAppearance } from '../src/lib/appearance';
import { CatalogCardDismissal } from '../workbench/page-inspector/CatalogCardLink';

document.body.dataset.typeSurface = 'screen';
useI18n.setState({ lang: 'zh' });

// Storybook owns iframe.html. Keep the story route, but boot the product in the nested canvas.
const visualFrame = window.frameElement?.hasAttribute('data-visual-frame');
if (!visualFrame) Object.assign(window, {
  launchPreviewFrame(frame: HTMLIFrameElement) {
    const url = new URL(location.href);
    url.searchParams.set('wb-example', 'VisualWorkspace');
    frame.src = url.href;
  },
});

// Keyboard events stay in the focused frame, including a card's live example.
function enclosingCatalogDialog() {
  for (let frame = window.frameElement; frame; frame = frame.ownerDocument.defaultView?.frameElement ?? null) {
    const dialog = frame.closest<HTMLDialogElement>('.pi-catalog-dialog');
    if (dialog) return dialog;
  }
  return null;
}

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
    useLayoutEffect(bindDocumentLanguage, []);
    useLayoutEffect(() => {
      if (visualFrame) {
        void import('../src/main');
        return;
      }
      // Embedded examples follow the preview in place. Standalone links use their own globals.
      const host = new URLSearchParams(location.search).has('wb-example')
        ? window.frameElement?.ownerDocument.documentElement : null;
      const apply = () => {
        const lighting = (host?.dataset.theme ?? globals.theme) === 'dark' ? 'dark' : 'light';
        useAppearance.getState().setLighting(lighting, { persist: false });
      };
      apply();
      if (!host) return;
      const observer = new MutationObserver(apply);
      observer.observe(host, { attributes: true, attributeFilter: ['data-theme'] });
      return () => observer.disconnect();
    }, [globals.theme]);
    if (visualFrame) return <div id="root" style={{ position: 'fixed', inset: 0 }} />;
    const dialog = enclosingCatalogDialog();
    return <>{dialog && <CatalogCardDismissal dialog={dialog}/>}<Story /></>;
  }],
};

export default preview;
