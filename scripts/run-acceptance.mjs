// Select the same checks for a local tree and a GitHub merge result.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { planChecks } from './acceptance-plan.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { base: { type: 'string' }, all: { type: 'boolean' }, plan: { type: 'boolean' },
    github: { type: 'boolean' }, ci: { type: 'boolean' } },
});
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const files = (...args) => git(...args).split('\0').filter(Boolean);

function select() {
  if (values.ci) return JSON.parse(process.env.THOUGHTDAG_CHECK_PLAN);
  const ci = values.github;
  let all = values.all;
  let base = values.base ?? 'HEAD';
  if (ci) {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    base = event.pull_request?.base?.sha ?? event.before;
    // Dispatch, first push, or unavailable history must not silently skip checks.
    all = !base || /^0+$/.test(base) || spawnSync('git', ['cat-file', '-e', base + '^{commit}']).status !== 0;
  }
  if (all) return planChecks([], { all: true, ci });
  if (positionals.length && !ci) return planChecks(positionals);
  const revision = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}').trim();
  // A rename affects both its old and new owner. NUL separation also keeps non-ASCII names intact.
  const changed = files('diff', '--name-only', '--no-renames', '-z', revision, ...(ci ? ['HEAD'] : []), '--');
  if (!ci) changed.push(...files('ls-files', '--others', '--exclude-standard', '-z'));
  return planChecks(changed, { ci });
}

const { jobs, checks } = select();
console.log('Checks:', checks.join(', ') || 'none');
console.log('CI groups:', Object.keys(jobs).filter(name => jobs[name]).join(', ') || 'none');
if (values.github) {
  appendFileSync(process.env.GITHUB_OUTPUT, 'plan=' + JSON.stringify({ jobs, checks, runChecks: checks.length > 0 }) + '\n');
  process.exit(0);
}
if (values.plan || !checks.length) process.exit(0);

// Only tests that read APP_URL share a server. Tests that provision a real
// filesystem, document transport or production build keep their own fixtures.
const sharedServer = new Set([
  'smoke', 'test:layout-visibility', 'test:canvas-type-ui', 'test:spacing-ui', 'test:file-links-ui',
  'test-attachment-menu-ui.mjs', 'test-question-draft-surfaces-ui.mjs', 'test-node-input-region-ui.mjs',
  'test-agent-api-connections-ui.mjs', 'test-status-typography-ui.mjs', 'test-canvas-cursor-ui.mjs',
  'test-document-cursor-ui.mjs', 'test-reader-drag-cursors-ui.mjs', 'test-document-viewport-ui.mjs',
  'test-pdf-document-ui.mjs', 'test-pdf-freeze-ui.mjs',
  'test-question-revision-execution-ui.mjs', 'test-selection-region-ui.mjs', 'test-selection-surface-ui.mjs',
  'test-tooltip-ui.mjs', 'test-selection-properties-ui.mjs', 'test:design-ui',
]);
const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
const browser = [];
delete process.env.APP_URL;
for (const name of checks) {
  if (!Object.hasOwn(scripts, name) && !/^test-[a-z0-9-]+\.mjs$/.test(name)) throw new Error('Unknown check: ' + name);
  const script = name.endsWith('.mjs') ? 'scripts/' + name : undefined;
  if (sharedServer.has(name)) {
    const path = script ?? /^node (scripts\/[\w-]+\.mjs)$/.exec(scripts[name])?.[1];
    if (!path) throw new Error('Not a browser entry point: ' + name);
    browser.push([name, path]);
    continue;
  }
  console.log('RUN', name);
  if (!script && !process.env.npm_execpath) throw new Error('Run the checks with npm run check:changed');
  const args = script ? [script] : [process.env.npm_execpath, 'run', name];
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (browser.length) {
  const { runBrowserChecks } = await import('./fixtures/browser-checks.mjs');
  await runBrowserChecks(browser);
}
