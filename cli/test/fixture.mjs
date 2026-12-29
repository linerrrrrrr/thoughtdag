import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

export const CLI = fileURLToPath(new URL('../dist/thoughtdag.mjs', import.meta.url));
export const tmp = mkdtempSync(join(tmpdir(), 'td-cli-'));
export const home = join(tmp, '.thoughtdag');
after(() => rmSync(tmp, { recursive: true, force: true }));

// Each test file runs in its own process. Isolate both the desktop import and CLI children.
Object.assign(process.env, {
  HOME: tmp, USERPROFILE: tmp, CODEX_HOME: join(tmp, '.codex'),
  THOUGHTDAG_HOME: home, THOUGHTDAG_SESSION_ROOTS: join(tmp, 'sessions'),
});
delete process.env.THOUGHTDAG_MEMORY_ROOTS;
delete process.env.THOUGHTDAG_CANVAS_ROOTS;

export function openTarget(link) {
  assert.match(link, /^thoughtdag:\/\/open\?/);
  return Object.fromEntries(new URL(link).searchParams);
}
