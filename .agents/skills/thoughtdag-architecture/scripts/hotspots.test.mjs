import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./hotspots.mjs', import.meta.url))

function fixture(t) {
  const parent = resolve(tmpdir())
  const cwd = mkdtempSync(join(parent, 'thoughtdag-hotspots-'))
  t.after(() => {
    assert.equal(dirname(cwd), parent)
    rmSync(cwd, { recursive: true, force: true })
  })
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'no-config') }
  for (const key of Object.keys(env)) {
    if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|CONFIG_COUNT)$/.test(key)) delete env[key]
  }
  const run = (bin, ...args) => execFileSync(bin, args, { cwd, env, encoding: 'utf8' })
  const git = (...args) => run('git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=disabled', '-c', 'core.autocrlf=false', ...args)
  git('init', '-q', '-b', 'main')
  return {
    git,
    write(path, text) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
    },
    remove: path => unlinkSync(join(cwd, path)),
    commit(title) {
      git('add', '--all')
      git('commit', '-qm', title)
    },
    scan: (...scope) => JSON.parse(run(process.execPath, script, ...scope)),
  }
}

test('scoped co-changes exclude bulk commits and distinguish hints from touches', t => {
  const { write, scan, commit, git } = fixture(t)
  const paths = ['src/lib/a b.ts', 'src/lib/图.ts']
  for (const title of ['Add pair', '修复边界', 'Bulk change']) {
    for (const path of paths) write(path, title)
    if (title === 'Bulk change') {
      for (let i = 0; i < 14; i++) write('runtime/' + i + '.mjs', title)
    }
    commit(title)
  }
  const report = scan('.\\src\\lib\\')
  assert.equal(report.bulk, 1)
  assert.equal(report.frequent[0].touches, 3)
  assert.equal(report.together.length, 1)
  const pair = report.together[0]
  assert.deepEqual(pair.paths, paths)
  assert.equal(pair.touches, 2)
  assert.equal(pair.fixHints, 1)
  assert.equal(pair.latestFixHint, git('rev-parse', '--short', 'HEAD~1').trim())
  assert.deepEqual(scan(paths[0]).together, [])
})

test('new, deleted, mirrored and out-of-scope files do not create false evidence', t => {
  const { write, scan, commit, remove, git } = fixture(t)
  write('src/lib/old.ts', 'old')
  assert.equal(scan().sampledCommits, 0)
  write('src/i18n/zh.ts', 'translation')
  write('local-data/ignored.js', 'fixture')
  commit('Unrelated change')
  remove('src/lib/old.ts')
  write('src/lib/new.ts', 'new')
  const before = git('status', '--porcelain')
  const report = scan('.')
  assert.equal(report.scopedFiles, 1)
  assert.equal(report.outsideSample, 1)
  assert.equal(report.scopedCommits, 0)
  assert.deepEqual(report.frequent, [])
  assert.equal(scan('src/i18n').scopedCommits, 1)
  assert.equal(scan('local-data').scopedFiles, 0)
  assert.equal(git('status', '--porcelain'), before)
})
