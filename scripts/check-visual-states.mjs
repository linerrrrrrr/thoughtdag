// Shared visual policy. Product sources are scanned even without a workbench preview.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import postcss from 'postcss';
import ts from 'typescript';
import { componentInventory } from './workbench-inventory.mjs';
import { journeys } from './rule-coverage.data.mjs';
import { externalSamples, samples, visualSample } from './visual-states.data.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixedTone = /\b(?:color|text|bg|border(?:-[trblxy])?|ring|accent|fill|stroke|outline|decoration|from|via|to|placeholder|divide|caret|shadow)-(?:slate|zinc|neutral|gray|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/;
const literal = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(\s*[\d.]/i;
const geometry = /^(?:display|position|top|right|bottom|left|inset|margin|padding|gap|flex|grid|align|justify|place|translate|transform|scale|zoom|overflow|(?:max-|min-)?(?:width|height|inline-size|block-size)|border(?:-(?:left|right|top|bottom))?-(?:width|style)|border-radius|outline-width|line-height|letter-spacing|font|stroke-width)(?:-|$)/;
const themeVariants = /(?:^|[^\w-])dark:(?:[\w-]+:)*!?(?:hidden|flex|block|grid|inline|absolute|relative|fixed|static|(?:min-|max-)?[wh]-\S+|[pm][trblxy]?-\S+|gap-\S+|rounded\S*|border(?:-\d+)?|text-(?:xs|sm|base|lg|xl|body|title|control)|font-\S+|leading-\S+)(?=[\s"'\x60}]|$)/;

// The paper, diagram and artwork colors below are content identities, never
// general-purpose foregrounds. Limit exceptions to their actual selectors.
function localPaint(file, d) {
  const owner = d.parent.selector || '';
  if (d.parent.name === 'theme' && file === 'src/index.css') return true;
  if (owner.startsWith(':root') && /^--(?:color-|canvas-|ruler-|conversation-user-|node-usage-)/.test(d.prop)) return true;
  if (d.prop === 'box-shadow' || d.prop.endsWith('mask-image')) return true;
  if (file === 'src/index.css' && owner === '.tdag-flow-ov' && d.prop === 'stroke') return true;
  if (file.endsWith('/CanvasReading.css') && owner.includes('.hljs')) return true;
  if (file.endsWith('/DocumentRichBody.css') && owner.startsWith('.document-rich-body')) return true;
  if (file.endsWith('/PdfDocumentView.css') && /^\.pdf-document-(?:mark-|region-band)/.test(owner)) return true;
  if (file.endsWith('/MindMapTopic.css') && d.value.includes('var(--topic-color)')) return true;
  return file.endsWith('/SettingsFields.css') && d.prop.startsWith('--sample-');
}

function contentIdentity(file, line) {
  if (file === 'src/components/Tutorial.tsx') return /<(?:rect|circle|line) /.test(line);
  if (file === 'src/components/PdfDocumentView.tsx') return /^const YELLOW = /.test(line);
  if (file === 'src/App.tsx') return /cs\.getPropertyValue|ordinary: resolvedTheme|sk === '(?:file|markdown)'/.test(line);
  return false;
}

// Read the actual JSX relationship. A focus boundary can deliberately leave
// its return area clear, but it must still make that choice explicit.
function checkScrims(file, content, issue, blockers) {
  if (!/aria-modal|<dialog\b/.test(content)) return;
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const attr = (tag, key) => tag?.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.text === key);
  function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.openingElement ?? node;
      const native = tag.tagName.getText() === 'dialog';
      const modal = attr(tag, 'aria-modal');
      if (native || (modal && !/^(?:"false"|'false'|\{false\})$/.test(modal.initializer?.getText()))) {
        const host = native ? tag : node.parent.openingElement;
        const scope = attr(host, 'data-scrim')?.initializer?.text;
        const line = source.getLineAndCharacterOfPosition(tag.getStart()).line + 1;
        if (!(native ? scope === 'viewport' : ['viewport', 'surface', 'none'].includes(scope))) {
          issue(line, 'Declare data-scrim on the modal blocker');
        }
        if (!native) {
          const classes = attr(host, 'className')?.initializer;
          for (const name of classes?.text?.split(/\s+/) ?? []) blockers.add('.' + name);
          if (/(?:^|[\s'"`:!])(?:bg-|backdrop-)/.test(classes?.getText()) ||
            /\b(?:background\w*|backdropFilter)\s*:/.test(attr(host, 'style')?.getText())) {
            issue(line, 'Use shared scrim paint on the modal blocker');
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

export function sourceErrors(file, content, blockers = new Set()) {
  const errors = [];
  function issue(line, message) { errors.push(file + ':' + line + ' ' + message); }
  if (file.endsWith('.css')) {
    const sheet = postcss.parse(content, { from: file });
    sheet.walkDecls(d => {
      const n = d.source.start.line;
      if (literal.test(d.value) && !localPaint(file, d)) issue(n, 'Use a theme role for ' + d.prop);
      if (fixedTone.test(d.value)) issue(n, 'Use a semantic color instead of a fixed palette');
      if (file !== 'src/design-system/scrims.css' && /^(?:background(?:-color)?|backdrop-filter|--color-scrim)$/.test(d.prop)) {
        const blocker = d.parent.selectors?.some(s => /::backdrop|\[data-scrim\b/.test(s) ||
          blockers.has(s.replace(/::?(before|after)$/, '')));
        if (blocker || (d.prop === '--color-scrim' && file !== 'src/index.css')) issue(n, 'Use shared scrim paint');
      }
      for (let owner = d.parent; owner; owner = owner.parent) {
        const themed = owner.selector?.includes('data-theme') || owner.params?.includes('prefers-color-scheme');
        if (themed && (geometry.test(d.prop) || /^(?:border|outline)(?:-(?:left|top|bottom|right))?$/.test(d.prop))) {
          issue(n, 'Theme changes geometry: ' + d.prop);
          break;
        }
      }
    });
    return errors;
  }
  checkScrims(file, content, issue, blockers);
  for (const [i, line] of content.split(/\r?\n/).entries()) {
    if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
    if (fixedTone.test(line) || (literal.test(line) && !contentIdentity(file, line))) {
      issue(i + 1, 'Use a semantic color instead of a fixed palette');
    }
    if (themeVariants.test(line)) issue(i + 1, 'Theme changes geometry');
  }
  return errors;
}

function luminance(hex) {
  if (!/^#[a-f\d]{6}$/i.test(hex)) return NaN;
  return hex.slice(1).match(/../g).reduce((sum, pair, i) => {
    const channel = Number.parseInt(pair, 16) / 255;
    const linear = channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    return sum + linear * [.2126, .7152, .0722][i];
  }, 0);
}

const status = ['danger', 'success', 'info', 'warning'];
const switched = ['card', 'wash', 'surface', 'scrim', 'line', 'line-strong', 'ink', 'ink-muted', 'ink-faint', 'accent', 'accent-strong',
  ...status, ...status.map(key => key + '-wash'), 'approval-action', 'highlight', 'highlight-ink'];
export function paletteErrors(source) {
  const errors = [];
  const light = {}, dark = {};
  postcss.parse(source).walkDecls(/^--color-/, d => {
    const key = d.prop.slice('--color-'.length);
    if (d.parent.name === 'theme') light[key] = d.value;
    if (/^:root\[data-theme=['"]dark['"]\]$/.test(d.parent.selector)) dark[key] = d.value;
  });
  for (const key of switched) {
    if (!light[key] || !dark[key] || light[key].toLowerCase() === dark[key].toLowerCase()) {
      errors.push('Missing distinct theme values for --color-' + key);
    }
  }
  for (const [theme, palette] of Object.entries({ light, dark: { ...light, ...dark } })) {
    const check = (ink, fill, minimum = 4.5) => {
      const a = luminance(ink === 'white' ? '#FFFFFF' : palette[ink]), b = luminance(palette[fill]);
      const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      if (!(ratio >= minimum)) errors.push(theme + ': ' + ink + ' on ' + fill + ' contrast ' + ratio.toFixed(2) + ' < ' + minimum);
    };
    for (const bg of ['card', 'wash', 'surface']) {
      for (const ink of ['ink', 'ink-muted', 'ink-faint', 'accent-strong', ...status]) check(ink, bg);
      check('accent', bg, 3);
    }
    for (const key of status) check(key, key + '-wash');
    for (const key of ['action', 'action-strong', 'danger-action', 'danger-action-strong']) check('white', key);
    check('approval-ink', 'approval-action');
    check('highlight-ink', 'highlight');
    check('material-markdown-ink', 'material-markdown');
    check('material-file-ink', 'material-file-wash');
  }
  return errors;
}

export function sampleErrors(rows, inventory) {
  const used = new Set(), errors = [];
  for (const row of rows) {
    if (row.cells.theme.status === 'na') {
      if (row.parts.length || row.cells.type.status !== 'na') errors.push(row.name + ': missing visual coverage');
      continue;
    }
    const { key, checks } = visualSample(row);
    if (!checks.every(check => row.cells.theme.checks.includes(check))) errors.push(row.name + ': missing visual check');
    if (Object.hasOwn(samples, key)) {
      const entry = inventory.find(item => item.key === key);
      if (!entry || (entry.preview === 'product-page' && key !== 'MindMapProperties')) {
        errors.push(key + ': no runnable component example');
      }
    }
    used.add(key);
  }
  for (const key of [...Object.keys(samples), ...Object.keys(externalSamples)]) {
    if (!used.has(key)) errors.push('Orphan visual sample: ' + key);
  }
  return errors;
}

export function checkVisualStates(inventory = componentInventory()) {
  const errors = sampleErrors(journeys, inventory);
  const blockers = new Set(), sheets = [];
  for (const dir of ['src', 'workbench']) {
    for (const f of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      if (!/\.(?:tsx|css)$/.test(f)) continue;
      const file = dir + '/' + f.replaceAll('\\', '/');
      const content = fs.readFileSync(path.join(root, file), 'utf8');
      if (dir === 'workbench' && !/<dialog\b|::backdrop/.test(content)) continue;
      if (file.endsWith('.css')) sheets.push([file, content]);
      else errors.push(...sourceErrors(file, content, blockers));
    }
  }
  for (const [file, content] of sheets) {
    errors.push(...sourceErrors(file, content, blockers));
    if (file === 'src/index.css') errors.push(...paletteErrors(content));
  }
  return errors;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const errors = checkVisualStates();
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('PASS visual roles, state contrast, theme geometry and samples for',
    Object.keys(samples).length + Object.keys(externalSamples).length, 'journeys.');
}
