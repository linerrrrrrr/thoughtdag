import { createElement } from 'react';
import { MoonIcon, SunIcon } from '@storybook/icons';
import { Button } from 'storybook/internal/components';
import { CURRENT_STORY_WAS_SET } from 'storybook/internal/core-events';
import { addons, types, useGlobals } from 'storybook/manager-api';
import { create } from 'storybook/theming';

const desktop = window.matchMedia('(min-width: 600px)');

addons.setConfig({
  layout: { showNav: !desktop.matches, showPanel: false },
  theme: create({
    base: 'light',
    brandTitle: 'ThoughtDAG · 组件目录',
    brandUrl: '?path=/story/component-directory--all',
    brandTarget: '_self',
    colorPrimary: '#6b5ce7',
    colorSecondary: '#574ac9',
  }),
});

addons.register('workbench/catalog-navigation', api => {
  // On mobile the manager needs a visible nav size to mount its drawer.
  // The drawer's open state is independent of that size.
  const resetNavigation = () => {
    api.setOptions({layout:{showNav:!desktop.matches}});
    api.setMobileNavigation(false);
  };
  resetNavigation();
  desktop.addEventListener('change',resetNavigation);
  let currentStory = api.getUrlState().storyId;
  api.on(CURRENT_STORY_WAS_SET, ({storyId}: {storyId:string}) => {
    if (storyId === currentStory || storyId !== api.getUrlState().storyId) return;
    currentStory = storyId;
    api.toggleNav(false);
  });
});

function ThemeToggle() {
  const [{ theme }, updateGlobals, storyGlobals] = useGlobals();
  const dark = theme === 'dark';
  const label = dark ? '深色' : '浅色';
  return createElement(Button, {
    variant: 'ghost',
    padding: 'small',
    ariaLabel: `当前为${label}，切换为${dark ? '浅色' : '深色'}`,
    disabled: !theme || 'theme' in storyGlobals,
    onClick: () => updateGlobals({ theme: dark ? 'light' : 'dark' }),
  }, createElement(dark ? MoonIcon : SunIcon), label);
}

addons.register('workbench/theme', () => {
  addons.add('workbench/theme/toggle', {
    type: types.TOOL,
    title: '组件主题',
    match: ({ tabId }) => !tabId,
    render: ThemeToggle,
  });
});
