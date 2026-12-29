import { DatabaseSync } from 'node:sqlite';
import { replayCases } from '../../src/lib/visual-cases.ts';

// Explicit live-only input. Never serialize a project or any connection settings.
export function recordings() {
  const database = new DatabaseSync('local-data/data/thoughtdag.sqlite', { readOnly: true });
  try {
    const examples = [];
    const records = database.prepare('SELECT value FROM records WHERE space = ? AND key LIKE ?');
    for (const { value } of records.iterate('kv', 'thoughtdag:project:%')) {
      const record = JSON.parse(value).value;
      const nodes = (typeof record === 'string' ? JSON.parse(record) : record)?.state?.nodes;
      if (Array.isArray(nodes)) examples.push(...replayCases(nodes));
      if (examples.length >= 48) break;
    }
    return examples.slice(0, 48);
  } finally {
    database.close();
  }
}
