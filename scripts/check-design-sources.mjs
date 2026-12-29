import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const codeExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/;

function sourceFiles(root, directory = 'src') {
  return fs.readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const name = directory + '/' + entry.name;
    if (entry.isDirectory()) return sourceFiles(root, name);
    return entry.isFile() && (codeExtension.test(name) || name.endsWith('.css')) ? [name] : [];
  }).sort();
}

// One immutable set of syntax trees per verification. All observers see the
// same JSX during a hot update, without caching stale trees between saves.
export function readDesignSources(root, include = () => true) {
  const files = sourceFiles(root).filter(include);
  const sources = new Map();
  for (const file of files) {
    if (!codeExtension.test(file)) continue;
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    sources.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  return { files, sources };
}
