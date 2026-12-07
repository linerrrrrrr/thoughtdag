import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadPropertyDetailCatalog } from './fixtures/property-detail-catalog.mjs';
import { propertyCoveragePlan } from './fixtures/property-detail-cases.mjs';

const { propertyDetailRegistry } = await loadPropertyDetailCatalog();
const plan = propertyCoveragePlan(propertyDetailRegistry);
const output = path.resolve(process.env.THOUGHTDAG_PROPERTY_REPORT ?? 'local-tests/property-detail');
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'coverage-plan.json'), JSON.stringify(plan, null, 2) + '\n');
const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
const columns = ['id', 'family', 'capability', 'sourceId', 'previewKind', 'previewPart', 'environments', 'conditionalCases', 'execution'];
const csv = [columns, ...plan.properties.map(row => columns.map(key => key === 'conditionalCases' ? row[key].map(item => item.id).join(';') : Array.isArray(row[key]) ? row[key].join(';') : row[key]))]
  .map(row => row.map(quote).join(',')).join('\n');
await writeFile(path.join(output, 'coverage-plan.csv'), csv + '\n');
console.log(`Wrote planned coverage for ${plan.properties.length} properties to ${output}. Execution results are produced separately by test-property-detail-ui.mjs.`);
