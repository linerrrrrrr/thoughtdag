import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Keep the real study store and updateStoredValue. Only the browser's
// structured-clone get/update transaction is substituted for this test.
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/lib/study-course';
    export * from './src/lib/study-storage';
    export { buildStudySource } from './src/lib/study-source';
    export { reviewStudyCard } from './src/lib/study-cards';
    export { set } from './src/lib/disk-storage';
  ` },
  bundle: true, platform: 'node', format: 'esm', loader: { '.css': 'text' }, write: false,
  plugins: [{
    name: 'in-memory-idb',
    setup(builder) {
      builder.onResolve({ filter: /^idb-keyval$/ }, () => ({ path: 'idb-keyval', namespace: 'memory' }));
      builder.onLoad({ filter: /.*/, namespace: 'memory' }, () => ({ contents: `
        const db = new Map();
        export async function get(key) { return structuredClone(db.get(key)); }
        export async function set(key, value) { db.set(key, structuredClone(value)); }
        export async function del(key) { db.delete(key); }
        export async function keys() { return [...db.keys()]; }
        export async function update(key, apply) {
          const result = apply(structuredClone(db.get(key)));
          db.set(key, structuredClone(result));
        }
      ` }));
    },
  }],
});
const { newCourse, lessonAt, selectLesson, nextLesson, resumeCourse, tutorContext, recordTurn,
  studyKey, saveStudy, loadStudy, StudyConflict, buildStudySource, reviewStudyCard, set } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const text = '# Exponents\nPowers.\n# Derivatives\nDifferentiate.\n# Practice\nTry it.';
const { revision, sections } = buildStudySource(text);
const [first, second, third] = sections;
const context = (book, intent, answer = '') =>
  tutorContext(book, sections.find(s => s.id === book.current), 'Calculus', 'en', intent, answer, sections);
const opening = { point: 'Powers', message: 'Try a square.', question: 'What is 2²?', verdict: 'teaching' };
const card = { front: 'What is a square?', back: 'A number times itself.' };
const pass = { point: 'Powers', verdict: 'complete', message: 'Your check is correct.', question: '', card };
const fresh = { ...newCourse(revision, first.id), goal: 'Solve exercises', model: 'chat' };
const read = selectLesson(fresh, first.id, { read: true });
assert.deepEqual(fresh.lessons, {});
assert.ok(!lessonAt(read, first.id).passed);
assert.throws(() => recordTurn(read, context(read, 'answer', '4'), pass, 1));
assert.throws(() => recordTurn(read, context(read, 'teach'), pass, 1));
const taught = recordTurn(read, context(read, 'teach'), opening, 2);
assert.equal(taught.lessons[first.id].question, opening.question);
assert.deepEqual(taught.lessons[first.id].points, {});
const hinted = recordTurn(taught, context(taught, 'hint'), { ...opening, question: 'Different?' }, 3);
const asked = recordTurn(hinted, context(hinted, 'ask', 'Why square?'), { ...opening, question: '' }, 4);
assert.equal(asked.lessons[first.id].question, opening.question);
assert.equal(asked.lessons[first.id].assisted, true);

const key = studyKey('abc', 'n', 'doc');
assert.equal(await loadStudy(key), undefined);
const stored = await saveStudy(key, asked, revision);
assert.equal(stored.version, 1);
assert.equal(asked.version, 0);
for (const other of [studyKey('abc', 'n'), studyKey('abc', 'n', 'other'), studyKey('abc', 'o', 'doc'),
  studyKey('other', 'n', 'doc'), studyKey('abc:n', 'doc')]) assert.equal(await loadStudy(other), undefined);
const resumed = resumeCourse(await loadStudy(key), sections);
assert.deepEqual(resumed, stored);
const attempt = context(resumed, 'answer', '4');
assert.equal(attempt.question, opening.question);
assert.equal(attempt.assisted, true);
assert.equal(attempt.goal, fresh.goal);
assert.throws(() => recordTurn(resumed, attempt, pass, 5), /Invalid lesson transition/);
const variant = recordTurn(resumed, attempt, { ...opening, verdict: 'correct', question: 'What is 3²?', card }, 6);
assert.equal(variant.lessons[first.id].points.Powers.result, 'assisted');
assert.equal(variant.lessons[first.id].assisted, false);
assert.ok(!variant.lessons[first.id].passed);
assert.deepEqual(context(variant, 'answer', '9').weakPoints, ['Powers']);

// A later generation must not undo a review committed in a second window.
const a = await saveStudy(key, variant, revision);
const b = await loadStudy(key);
const reviewed = reviewStudyCard(b.cards[0], 'good', 10);
const winner = await saveStudy(key, { ...b, cards: [reviewed] }, revision);
await assert.rejects(saveStudy(key, recordTurn(a, context(a, 'answer', '9'), pass, 11), revision), StudyConflict);
assert.deepEqual(await loadStudy(key), winner);
const passed = recordTurn(winner, context(winner, 'answer', '9'),
  { ...pass, card: { front: '  ' + card.front, back: 'Duplicate' } }, 12);
assert.equal(passed.lessons[first.id].passed, true);
assert.equal(passed.lessons[first.id].read, true);
assert.equal(passed.lessons[first.id].question, undefined);
assert.equal(passed.lessons[first.id].points.Powers.result, 'independent');
assert.equal(passed.lessons[first.id].turns.at(-1).reply.card, undefined);
assert.deepEqual(passed.cards, [reviewed]);
assert.deepEqual(context(passed, 'teach').weakPoints, []);
assert.equal(nextLesson(passed, sections).id, second.id);

assert.deepEqual(context(passed, 'teach').course.demonstratedHere, ['Powers']);
const next = selectLesson(passed, second.id);
assert.deepEqual(context(next, 'teach').course, { position: 2, total: 3, passed: 1,
  demonstratedHere: [], demonstratedElsewhere: ['Powers'] });
let practicing = recordTurn(next, context(next, 'teach'), opening, 13);
for (let i = 1; i <= 7; i++) {
  const attempt = context(practicing, 'answer', 'a'.repeat(12_000));
  assert.equal(attempt.answer.length, 12_000, 'never truncate a pending answer before assessment');
  practicing = recordTurn(practicing, attempt, {
    ...opening, point: 'Step ' + i, verdict: 'retry', card, message: 'm'.repeat(1700), question: 'Retry ' + i,
  }, 13 + i);
}
assert.equal(practicing.cards.length, 2, 'identical fronts from distinct sections retain their sources');
assert.equal(practicing.cards[1].sectionId, second.id);
assert.equal(practicing.lessons[second.id].turns.length, 8);
assert.equal(practicing.lessons[second.id].turns.at(-1).answer.length, 12_000);
const retry = context(practicing, 'answer', 'Next attempt');
assert.deepEqual(retry.weakPoints, ['Step 7', 'Step 6', 'Step 5', 'Step 4', 'Step 3']);
assert.equal(retry.history.length, 10);
assert.equal(retry.history[0].text.length, 1200);
assert.equal(retry.history.at(-1).text, 'm'.repeat(1600) + '\nRetry 7');
assert.ok(!JSON.stringify(retry).includes(card.back));
const corrected = recordTurn(practicing, retry, { ...opening, point: 'Step 7', verdict: 'correct' }, 22);
assert.deepEqual(context(corrected, 'answer').weakPoints, ['Step 6', 'Step 5', 'Step 4', 'Step 3', 'Step 2']);
assert.equal(context(selectLesson(corrected, third.id), 'teach').history.length, 0);

// A changed passage loses its credit. Unchanged material keeps its place
// even when the source gained a preface or a different lesson was deleted.
const edited = buildStudySource('# Preface\nNotes.\n' + text.replace('Powers.', 'Edited.'));
const saved = await saveStudy(key, practicing, revision);
assert.equal(resumeCourse(saved, edited.sections).current, second.id);
const moved = resumeCourse(selectLesson(saved, first.id), edited.sections);
assert.equal(moved.current, second.id, 'resume a pending question before untouched material');
assert.equal(lessonAt(moved, moved.current).question, 'Retry 7');
assert.ok(!lessonAt(moved, edited.sections[1].id).passed);
assert.equal(lessonAt(moved, first.id).passed, true, 'undoing the edit can recover old evidence');
const changed = await saveStudy(key, moved, edited.revision);
assert.equal((await loadStudy(key)).revision, edited.revision);
assert.deepEqual(changed.cards, saved.cards);
const removed = resumeCourse(changed, [first, third]);
assert.equal(removed.current, third.id);
assert.deepEqual(tutorContext(removed, third, 'Calculus', 'en', 'teach', '', [first, third]).weakPoints, []);
assert.equal(nextLesson(selectLesson(removed, third.id, { passed: true }), sections).id, second.id);
assert.equal(nextLesson(selectLesson(removed, third.id, { passed: true }), [first, third]), undefined);
assert.equal(resumeCourse(removed, []).current, '');
await set(key, { version: 'bad' });
await assert.rejects(loadStudy(key), /Invalid study record/);
console.log('Study course: lesson continuity, evidence, source revisions, cards and concurrent writes passed.');
