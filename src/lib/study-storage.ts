import { get, updateStoredValue } from './disk-storage';
import type { Course } from './study-course';

// Study evidence belongs to the reader, not the graph. Never send these
// values through context edges, canvas shares, clipboard or undo history.
export function studyKey(canvas: string, node: string, attachment?: string) {
  return 'thoughtdag:study:v1:' + JSON.stringify([canvas, node, attachment ?? '']);
}

export class StudyConflict extends Error {}

export async function loadStudy(key: string) {
  const book = await get<Course>(key);
  if (book !== undefined && (!Number.isSafeInteger(book?.version) || !Array.isArray(book.cards)
    || !book.lessons || typeof book.revision !== 'string')) throw new Error('Invalid study record');
  return book;
}

// A second window may have reviewed a card or changed the outstanding
// question while this one waited for the model. Never overwrite its work.
export function saveStudy(key: string, book: Course, revision: string) {
  return updateStoredValue<Course>(key, previous => {
    if ((previous?.version ?? 0) !== book.version) throw new StudyConflict();
    return { ...book, revision, version: book.version + 1 };
  });
}
