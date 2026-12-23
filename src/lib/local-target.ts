import type { Root, RootContent } from 'hast';

// Rewrite recognized local references before sanitization. This preserves drive
// and file URLs without allowing arbitrary protocols through the sanitizer.
export function rehypeLocalFiles() {
  return (tree: Root) => {
    const walk = (node: Root | RootContent) => {
      if (node.type === 'element' && (node.tagName === 'a' || node.tagName === 'img')) {
        const key = node.tagName === 'a' ? 'href' : 'src';
        const target = localTargetOf(typeof node.properties[key] === 'string' ? node.properties[key] as string : undefined);
        if (target) node.properties[key] = localPathHref(target.path) + targetSuffix(target);
      }
      if ('children' in node) node.children.forEach(walk);
    };
    walk(tree);
  };
}

export interface LocalTarget { path: string; line?: number; column?: number; hash?: string }

function targetSuffix(target: LocalTarget): string {
  if (!target.line) return target.hash ?? '';
  return '#L' + target.line + (target.column ? 'C' + target.column : '');
}

const decode = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
const drive = /^[a-z]:[\\/]/i;
const hasControl = (s: string): boolean => [...s].some(c => c.charCodeAt(0) < 32);
const encodedPath = (path: string): string => path.split('/').map(encodeURIComponent).join('/').replace(/^([a-z])%3A/i, '$1:');

/** Working directories and decoded URL paths are already native strings. */
function normalizePath(value: string): string | null {
  value = value.replace(/\\/g, '/');
  if (hasControl(value) || value.startsWith('//')) return null;
  if (/^\/[a-z]:\//i.test(value)) value = value.slice(1);
  const prefix = drive.test(value) ? value.slice(0, 3) : value.startsWith('~/') ? '~/' : value.startsWith('/') ? '/' : null;
  if (!prefix) return null;
  const parts: string[] = [];
  for (const part of value.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop(); else parts.push(part);
  }
  return prefix + parts.join('/');
}

/** Recognize file references before the browser can turn them into app routes.
 * Network shares and executable URL schemes are deliberately not local files. */
export function localTargetOf(href: string | undefined | null, base?: string | null): LocalTarget | null {
  if (!href || hasControl(href)) return null;
  let value = href;
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname && url.hostname !== 'localhost') return null;
      value = url.pathname + url.hash;
    } catch { return null; }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !drive.test(value)) return null;
  let line: number | undefined, column: number | undefined, hash: string | undefined;
  // Split URL location syntax before decoding; %23L12 and %3A12 can be
  // literal filename characters rather than a request for a source line.
  const location = value.match(/(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?)$/i);
  const separator = value.indexOf('#');
  // A document anchor belongs to the HTML reader. Keep it URL-encoded
  // across the sanitizer pass, including router fragments such as #/step:2.
  if (separator > 0 && separator !== location?.index && /\.html?$/i.test(decode(value.slice(0, separator)))) {
    const fragment = value.slice(separator);
    if (hasControl(decode(fragment))) return null;
    hash = new URL(fragment, 'file:///').hash;
    value = value.slice(0, separator);
  } else if (location) {
    line = Number(location[1] ?? location[3]) || undefined;
    column = Number(location[2] ?? location[4]) || undefined;
    value = value.slice(0, location.index);
  }
  if (!value || value.startsWith('#') || value.startsWith('?')) return null;
  value = decode(value).replace(/\\/g, '/');
  if (hasControl(value) || value.startsWith('//')) return null;
  if (!value.startsWith('/') && !value.startsWith('~/') && !drive.test(value)) {
    if (!base) return null;
    const root = normalizePath(base);
    if (!root) return null;
    value = `${root.replace(/\/$/, '')}/${value}`;
  }
  const path = normalizePath(value);
  return path ? { path, ...(line ? { line } : {}), ...(column ? { column } : {}), ...(hash ? { hash } : {}) } : null;
}

export const basenameOf = (path: string): string => path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? path;

/** Encode native path metadata, preserving relative paths and literal %/#/:.
 * Already encoded URLs must use the URL resolver rather than this encoder. */
export function localPathHref(path: string): string {
  const value = path.replace(/\\/g, '/');
  return `${drive.test(value) ? '/' : ''}${encodedPath(value)}`;
}

/** Keep copied/status-bar URLs local too, rather than exposing an app route. */
export function localFileHref(target: LocalTarget): string {
  const encoded = encodedPath(target.path);
  const href = target.path.startsWith('~/') ? encoded : `file://${encoded.startsWith('/') ? '' : '/'}${encoded}`;
  return href + targetSuffix(target);
}

/** Only these web schemes may reach the browser; local hrefs are intercepted. */
export function safeMarkdownUrl(url: string): string {
  if (localTargetOf(url)) return url;
  if (/^(?:https?:|mailto:)/i.test(url)) return url;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[\\]{2}/.test(url) && !hasControl(url)) return url;
  return '';
}
