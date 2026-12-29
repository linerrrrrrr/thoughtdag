// Read local metadata only. The agent verifies each lead against the live code.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const roots = [
  'src', 'runtime', 'cli/src', 'dsh/lib', 'functions', 'server.mjs', 'worker.js',
  ':(glob)desktop/*.*js',
]
const scopes = process.argv.slice(2).map(arg =>
  arg.replaceAll('\\', '/').replace(/\/+$/, '').replace(/^\.\//, ''),
).filter(s => s !== '.')
// Translation mirrors change together by design. Keep them available for scoped scans.
const inScope = path => scopes.length
  ? scopes.some(s => path === s || path.startsWith(s + '/'))
  : !path.startsWith('src/i18n/')
const isSource = path => /\.(?:[cm]?[jt]sx?|py|css)$/.test(path)
  && !/(?:^|\/)(?:node_modules|dist|generated|vendor|__tests__)\//.test(path)
  && !/\.(?:test|spec)\.[^.]+$/.test(path)

function git(...args) {
  return execFileSync('git', ['--no-optional-locks', ...args], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  })
}

if (git('rev-parse', '--show-prefix').trim() || git('branch', '--show-current').trim() !== 'main') {
  throw new Error('Run from the repository root on main.')
}

// Include new modules in coverage, but never count local edits as historical changes.
const current = new Set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...roots)
  .split('\0').filter(path => isSource(path) && inScope(path) && existsSync(path)))
const head = git('for-each-ref', '--format=%(objectname)', 'refs/heads/main').trim()
const records = head ? git('log', '-120', '--no-merges', '--no-renames', '--no-notes',
  '--format=@%h %s', '--name-only', '-z', head, '--', ...roots).split('\0') : []
const commits = []
for (const record of records) {
  if (record.startsWith('@')) {
    const hash = record.slice(1).split(' ', 1)[0]
    const hint = /\b(?:fix(?:es|ed)?|revert|regression|hotfix)\b|修复|回滚|回退|修正/i.test(record)
    commits.push({ hash, hint, files: [] })
  } else {
    const path = record.replace(/^\n/, '')
    if (isSource(path)) commits.at(-1).files.push(path)
  }
}

const files = new Map()
const pairs = new Map()
function count(index, key, commit) {
  if (!index.has(key)) index.set(key, { paths: key.split('\0'), touches: 0, fixHints: 0, examples: [] })
  const row = index.get(key)
  row.touches++
  if (commit.hint) {
    row.fixHints++
    row.latestFixHint ??= commit.hash
  }
  if (row.examples.length < 3) row.examples.push(commit.hash)
}

// Exclude bulk edits from pair counts before narrowing to live paths or user scope.
const pairLimit = 12
let bulk = 0
let scopedCommits = 0
for (const commit of commits) {
  const paths = commit.files.filter(path => current.has(path)).sort()
  if (paths.length) scopedCommits++
  for (const path of paths) count(files, path, commit)
  if (commit.files.length > pairLimit) {
    bulk++
    continue
  }
  for (let i = 0; i < paths.length; i++) {
    for (const other of paths.slice(i + 1)) count(pairs, paths[i] + '\0' + other, commit)
  }
}

function top(index, minimum) {
  return [...index.values()].filter(row => row.touches >= minimum)
    .sort((a, b) => b.touches - a.touches || b.fixHints - a.fixHints).slice(0, 6)
}
console.log(JSON.stringify({
  sampledCommits: commits.length, pairLimit, bulk, scopedCommits, scopedFiles: current.size,
  warning: current.size ? undefined : 'No live source files matched. Check paths and supported roots.',
  outsideSample: current.size - files.size,
  frequent: top(files, 1), together: top(pairs, 2),
}, null, 2))
