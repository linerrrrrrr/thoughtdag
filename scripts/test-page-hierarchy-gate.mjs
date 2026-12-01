import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkPageHierarchy } from './check-page-hierarchy.mjs';
import { testRegistrationGate } from './fixtures/design-registry-gate.mjs';

await testRegistrationGate({
  name: 'hierarchy',
  sourceFile: 'src/components/CanvasLibrary.tsx',
  marker: 'data-collection-part="title"',
  expected: /CanvasLibrary\.tsx:\d+: the collection h1 must have data-collection-part="title"/,
  check: checkPageHierarchy,
  async extraBuildTest(fixture) {
    async function regression(file, pattern, replacement, expected) {
      const target = path.join(fixture, file);
      const original = await fs.readFile(target, 'utf8');
      const changed = original.replace(pattern, replacement);
      assert.notEqual(changed, original, 'the regression must change the live source in ' + file);
      try {
        await fs.writeFile(target, changed);
        assert.match(checkPageHierarchy(fixture).join('\n'), expected);
      } finally { await fs.writeFile(target, original); }
    }

    // Synchronizing a token snapshot must never legitimize a flattened scale.
    await regression('src/index.css', /(--text-page:\s*)[^;]+/, '$1var(--text-section)', /expected --text-page > --text-section/);
    const css = 'src/design-system/collection-page.css';
    await regression(css, /(--collection-group-gap:\s*)[^;]+/, '$1var(--collection-heading-gap)', /expected --collection-group-gap > --collection-heading-gap/);
    await regression('src/index.css', /@import\s+["']\.\/design-system\/collection-page\.css["'];/, '', /import the shared collection-page\.css/);
    await regression('src/components/CanvasLibraryCard.tsx', 'data-collection-part="item-title"', '', /item-copy requires its own visible item-title/);
    await regression('src/components/CanvasLibraryCard.tsx', '</article>', '<div data-collection-part="metadata">ID</div></article>', /all metadata rows inside item-copy/);
    await regression('src/components/CanvasLibrary.tsx', 'data-collection-part="section-title"', 'hidden data-collection-part="section-title"', /section requires its own visible h2 section-title/);
    await regression('src/components/CanvasLibrary.tsx', 'data-page-profile="collection"', 'data-page-profile="entry"', /an entry main requires its visible h1/);
    for (const override of ['className="lg:text-meta"', 'style={{ fontSize: 12 }}']) {
      await regression('src/components/CanvasLibrary.tsx', 'data-collection-part="section-title"', override + ' data-collection-part="section-title"', /competing size or line-height override/);
    }
    await regression(css, 'background: transparent;', 'background: var(--color-action);', /utility.*must set background to transparent/);

    const future = path.join(fixture, 'src/components/FuturePage.tsx');
    await fs.writeFile(future, 'export const NewPage = () => <main><h1>New page</h1></main>;');
    assert.match(checkPageHierarchy(fixture).join('\n'), /FuturePage\.tsx:1: classify the main landmark/);
    await fs.writeFile(future, 'export const ToolPanel = () => <aside><h2>Object properties</h2></aside>;');
    assert.ok(checkPageHierarchy(fixture).every(message => !message.includes('FuturePage.tsx')), 'compact tool panels keep their own profile');
    const heading = path.join(fixture, 'src/components/FutureHeading.tsx');
    await fs.writeFile(heading, 'export const Title = () => <h1 data-collection-part="title">Recent documents</h1>;');
    await fs.writeFile(future, [
      'import { Title as Heading } from "./FutureHeading";',
      'const Groups = ({ children }) => <div data-collection-part="groups">{children}</div>;',
      'const Section = () => <section data-collection-part="section"><h2 data-collection-part="section-title">Documents</h2></section>;',
      'export const Page = () => <main data-page-profile="collection"><Groups><Heading/><Section/></Groups></main>;',
    ].join('\n'));
    assert.ok(checkPageHierarchy(fixture).every(message => !message.includes('Future')), 'imported headings and composed layouts preserve their hierarchy');
    await fs.writeFile(heading, 'export function Title() { const unused = <h1 data-collection-part="title">Recent documents</h1>; return <span>Recent documents</span>; }');
    assert.match(checkPageHierarchy(fixture).join('\n'), /FuturePage\.tsx:\d+: a collection main requires one visible title/, 'unrendered headings cannot register a page');
    await fs.unlink(heading);
    await fs.unlink(future);
    console.log('PASS independent role, visible heading, stylesheet, relative scale and new landmark regressions');
  },
});
