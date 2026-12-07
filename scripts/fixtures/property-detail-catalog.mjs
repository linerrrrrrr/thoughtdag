import { build } from 'esbuild';

/** Load the production registry in Node without maintaining a second list of routes. */
export async function loadPropertyDetailCatalog() {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      export { designRules, designRuleById } from './src/lib/design-rule-catalog.ts';
      export { ruleScenes, ruleScene } from './src/lib/design-rule-families.ts';
      export * from './src/lib/property-detail-registry.ts';
      export * from './src/lib/property-preview-model.ts';
      export * from './src/lib/node-display-route.ts';
    ` },
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
}
