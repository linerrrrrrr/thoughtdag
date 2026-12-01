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

  const closeNavigation = () => {
    const sidebar = document.getElementById('storybook-sidebar-region');
    const restoreFocus = desktop.matches && sidebar?.contains(document.activeElement);
    api.toggleNav(false);
    if (restoreFocus) void api.focusOnUIElement('storybook-show-sidebar', {poll:true});
  };

  // Selecting the active story does not change the URL or emit a story-set
  // event. Treat that selection like any other page navigation.
  const selectsCurrentStory = (item: Element) => {
    const storyId = api.getUrlState().storyId;
    if (!storyId) return false;
    if (item.getAttribute('data-nodetype') === 'component') {
      const firstChild = item.querySelector(':scope > button')?.getAttribute('aria-controls')?.split(/\s+/)[0];
      return firstChild === storyId;
    }
    return item.getAttribute('data-item-id') === storyId;
  };
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const result = event.target.closest('.search-result-item[role="option"][data-id]');
    if (result && result.getAttribute('data-id') === api.getUrlState().storyId) {
      queueMicrotask(closeNavigation);
      return;
    }
    const control = event.target.closest('#storybook-explorer-tree [data-item-id] > a[id], #storybook-explorer-tree [data-item-id] > button[aria-expanded]');
    const item = control?.parentElement;
    const type = item?.getAttribute('data-nodetype');
    if (!control || !item || control.id !== item.getAttribute('data-item-id') || !selectsCurrentStory(item)) return;
    const selectsStory = type === 'story' || type === 'document' || type === 'test';
    // On desktop, opening a component also selects its first story. Closing an
    // already expanded component only changes the tree and must keep it open.
    const selectsComponent = type === 'component' && desktop.matches && control.getAttribute('aria-expanded') === 'false';
    if (selectsStory || selectsComponent) queueMicrotask(closeNavigation);
  }, true);
  document.addEventListener('keydown', event => {
    if ((event.key !== 'Enter' && event.key !== ' ') || event.isComposing || event.keyCode === 229 ||
        event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target instanceof HTMLInputElement && event.target.id === 'storybook-explorer-searchfield') {
      const result = document.getElementById(event.target.getAttribute('aria-activedescendant') ?? '');
      if (event.key === 'Enter' && result?.matches('.search-result-item[role="option"]') &&
          result.getAttribute('data-id') === api.getUrlState().storyId) queueMicrotask(closeNavigation);
      return;
    }
    if (event.target !== document.getElementById('storybook-explorer-menu')) return;
    const tree = document.getElementById('storybook-explorer-tree');
    if (!tree || tree.hidden || tree.getAttribute('aria-hidden') === 'true' || tree.classList.contains('sb-sr-only')) return;
    const item = Array.from(tree.querySelectorAll('[data-item-id]')).find(candidate =>
      candidate.getAttribute('data-item-id') === tree.dataset.highlightedItemId &&
      candidate.getAttribute('data-ref-id') === tree.dataset.highlightedRefId);
    if (item && ['component','story','document','test'].includes(item.getAttribute('data-nodetype') ?? '') && selectsCurrentStory(item)) {
      queueMicrotask(closeNavigation);
    }
  }, true);

  let currentStory = api.getUrlState().storyId;
  api.on(CURRENT_STORY_WAS_SET, ({storyId}: {storyId:string}) => {
    if (storyId === currentStory || storyId !== api.getUrlState().storyId) return;
    currentStory = storyId;
    closeNavigation();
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
