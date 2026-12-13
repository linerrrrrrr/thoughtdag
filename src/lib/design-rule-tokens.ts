import { uiDensity } from './ui-scale';
import settingsSpacing from '../design-system/settings-spacing.json';

export const typeRoles = {
  body: ['正文', 'body'], control: ['控件', 'control'], meta: ['元信息', 'metadata'],
  title: ['标题', 'title'], heading: ['小标题', 'heading'], section: ['分区标题', 'section heading'],
  page: ['页面标题', 'page heading'],
} as const;

export type TypeRole = keyof typeof typeRoles;

const lengths = {
  surfaceInset: '--spacing-surface-inset', canvasInset: '--spacing-canvas-inset',
  toolbarInset: '--spacing-toolbar-inset', controlGap: '--spacing-control-gap',
  sectionGap: '--spacing-section-gap', related: '--spacing-related', controlSize: '--spacing-control-size',
  overviewControlMin: '--overview-control-min-size', overviewIconMin: '--overview-icon-min-size', overviewIcon: '--overview-icon-size',
  port: '--port-diameter', overviewPort: '--overview-port-diameter',
  portHit: '--port-hit-width', overviewPortHit: '--overview-port-hit-width',
  collectionGroup: '--collection-group-gap', collectionHeading: '--collection-heading-gap', collectionDetail: '--collection-detail-gap',
  nodeRadius: '--radius-node', controlRadius: '--radius-control', tagRadius: '--radius-tag',
  portRadius: '--radius-port', contentRadius: '--radius-content', panelRadius: '--radius-panel',
  overlayRadius: '--radius-overlay', toolbarRadius: '--radius-toolbar',
} as const;

export interface DesignRuleTokens {
  rootSize: number;
  density: number;
  type: Record<TypeRole, { size: number; line: number }>;
  length: Record<keyof typeof lengths, number>;
  settingsGap: Record<keyof typeof settingsSpacing.roles, number>;
  pageInset: number;
  borderStep: number;
}

/** Resolve rem, calc and container units in the mounted settings surface.
 * Insert the measuring boxes together, then take one layout snapshot. */
export function readDesignRuleTokens(element: HTMLElement): DesignRuleTokens {
  const settings = element.closest<HTMLElement>('.workspace-settings') ?? document.querySelector<HTMLElement>('.workspace-settings');
  const host = settings?.querySelector<HTMLElement>('.settings-page-scroll') ?? element;
  const probe = document.createElement('div');
  probe.ariaHidden = 'true';
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:0;height:0;overflow:hidden;contain:strict';
  function box(width: string) {
    const child = document.createElement('div');
    child.style.width = width;
    probe.append(child);
    return child;
  }

  const roles = Object.keys(typeRoles) as TypeRole[];
  const samples = roles.map(role => [role, box('var(--text-' + role + ')'),
    box('calc(var(--text-' + role + ') * var(--text-' + role + '--line-height))')] as const);
  const dimensions = Object.entries(lengths).map(([key, token]) => [key, box('var(' + token + ')')] as const);
  const hairline = box('0px');
  hairline.style.borderLeft = '0.001px solid transparent';
  host.append(probe);
  try {
    const px = (target: HTMLElement) => parseFloat(getComputedStyle(target).width);
    const css = getComputedStyle(host);
    const gaps = Object.entries(settingsSpacing.roles).map(([key, role]) => {
      const value = parseFloat(css.getPropertyValue('--settings-space-' + key));
      return [key, Number.isFinite(value) ? value : role.px];
    });
    return {
      rootSize: parseFloat(getComputedStyle(document.documentElement).fontSize),
      density: uiDensity(),
      type: Object.fromEntries(samples.map(([role, size, line]) => [role, { size: px(size), line: px(line) }])) as DesignRuleTokens['type'],
      length: Object.fromEntries(dimensions.map(([name, item]) => [name, px(item)])) as DesignRuleTokens['length'],
      settingsGap: Object.fromEntries(gaps) as DesignRuleTokens['settingsGap'],
      pageInset: parseFloat(css.paddingInlineStart),
      borderStep: hairline.getBoundingClientRect().width || 1,
    };
  } finally {
    probe.remove();
  }
}

/** Root font transitions can finish after the style mutation that started them. */
export function observeDesignRuleTokens(root: HTMLElement, refresh: () => void) {
  const observer = new MutationObserver(refresh);
  observer.observe(root, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
  const onFontTransition = (event: TransitionEvent) => {
    if (event.target === root && event.propertyName === 'font-size') refresh();
  };
  root.addEventListener('transitionend', onFontTransition);
  root.addEventListener('transitioncancel', onFontTransition);
  return () => {
    observer.disconnect();
    root.removeEventListener('transitionend', onFontTransition);
    root.removeEventListener('transitioncancel', onFontTransition);
  };
}
