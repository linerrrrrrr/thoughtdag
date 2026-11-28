import { addons } from 'storybook/manager-api';
import { create } from 'storybook/theming';

addons.setConfig({
  showPanel: false,
  theme: create({
    base: 'light',
    brandTitle: 'ThoughtDAG · 组件目录',
    brandUrl: '?path=/story/source-picker--source-row',
    brandTarget: '_self',
    colorPrimary: '#6b5ce7',
    colorSecondary: '#574ac9',
  }),
});
