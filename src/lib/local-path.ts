import { toast } from './ui-store';
import { t, fmt } from '../i18n';
import { localTargetOf } from './local-target';
import { localFileRequest } from './local-file-request';
import { viewableExtensions } from '../../runtime/local-file-types.json';
export { localTargetOf, basenameOf } from './local-target';

// A response from a coding agent names files and folders on THIS machine
// ("wrote docs/x.md", "the poster is at /Users/…/poster.png"). Markdown
// turns those into root-relative links, and a browser would resolve them
// against the app's own origin — a web address for a file that lives on
// disk. Here they are recognized and kept local.

/** The local path an href/src denotes, or null for a real web resource.
 *  A RELATIVE path ("./fig1.png", "assets/1.png") is local only when the
 *  writer's working directory is known — the source session's cwd —
 *  and resolves against it. */
export function localPathOf(href: string | undefined | null, base?: string | null): string | null {
  return localTargetOf(href, base)?.path ?? null;
}

type FileAction = 'open' | 'reveal' | 'read';
const viewable = new Set(viewableExtensions);

async function request(action: FileAction, path: string, format?: 'html'): Promise<LocalFileResult> {
  const bridge = window.desktopLocal;
  const operation = bridge?.[action];
  if (!operation) return { ok: false, reason: 'unavailable' };
  try {
    const result = await localFileRequest(() => operation.call(bridge, path, format));
    return result && typeof result.ok === 'boolean' ? result : { ok: false, reason: 'error' };
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') return { ok: false, reason: 'timeout' };
    return { ok: false, reason: 'error', ...(error instanceof Error && { message: error.message }) };
  }
}

function reportFailure(action: FileAction, path: string, result: LocalFileResult): void {
  const key = result.reason === 'missing' ? 'local.missing'
    : result.reason === 'permission' ? 'local.permission'
      : result.reason === 'timeout' ? 'local.timeout'
        : result.reason === 'unavailable' ? 'local.unavailable'
          : action === 'reveal' ? 'local.revealFailed' : 'local.failed';
  const message = fmt(t(key), { path });
  toast(result.reason === 'unavailable' ? 'info' : 'error', result.message ? `${message}\n${result.message}` : message, 7000);
}

/** Only an HTML page preview needs the full document. Source-line links
 * keep the text budget, and unknown binary files remain reveal-only. */
export async function openLocalPath(path: string, { preview = false }: { preview?: boolean | 'html' } = {}): Promise<{ text: string; truncated: boolean } | null> {
  const extension = path.match(/\.([^./\\]+)$/)?.[1].toLowerCase();
  if (preview && !viewable.has(extension ?? '') && window.desktopLocal?.read) {
    const result = await request('read', path, preview === 'html' ? 'html' : undefined);
    if (result.ok && typeof result.text === 'string') return { text: result.text, truncated: !!result.truncated };
    if (result.reason !== 'not-text') { reportFailure('read', path, result); return null; }
  }
  const result = await request('open', path);
  if (!result.ok) reportFailure('open', path, result);
  return null;
}

export async function revealLocalPath(path: string): Promise<void> {
  const result = await request('reveal', path);
  if (!result.ok) reportFailure('reveal', path, result);
}
