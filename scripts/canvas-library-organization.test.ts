import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyLibraryOrganizationUndo, applyProjectFolderMove, applyProjectFolderOrder, LibraryOrganizationError,
} from '../src/lib/canvas-library-organization.ts';

function catalog() {
  return {
    projects: [
      { id: 'p1', name: 'Canvas one', folderId: 'a', updatedAt: 100, archived: false, kind: 'chat' },
      { id: 'p2', name: 'Canvas two', folderId: undefined, updatedAt: 200, archived: true, kind: 'paradigm' },
    ],
    folders: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
    activeId: 'p1',
    extraCatalogField: { retained: true },
  };
}

test('moving a canvas preserves timestamps, graph identity, active canvas, and all unrelated metadata', () => {
  const before = catalog();
  const result = applyProjectFolderMove(before, 'p1', 'b', 'move-1');
  assert.ok(result.undo);
  assert.equal(result.index.projects[0].folderId, 'b');
  assert.equal(result.index.projects[0].updatedAt, 100);
  assert.equal(result.index.projects[0].name, 'Canvas one');
  assert.equal(result.index.projects[0].kind, 'chat');
  assert.equal(result.index.projects[1], before.projects[1]);
  assert.equal(result.index.activeId, 'p1');
  assert.equal(result.index.extraCatalogField, before.extraCatalogField);
  assert.equal(before.projects[0].folderId, 'a');
});

test('moving to unclassified removes folderId instead of storing an empty string', () => {
  const result = applyProjectFolderMove(catalog(), 'p1', null, 'move-unfiled');
  assert.ok(!Object.hasOwn(result.index.projects[0], 'folderId'));
  assert.equal(result.undo?.kind, 'project-move');
});

test('no-op moves and reorder do not replace the current undo receipt', () => {
  const before = catalog();
  assert.equal(applyProjectFolderMove(before, 'p1', 'a', 'noop').undo, null);
  assert.equal(applyProjectFolderMove(before, 'p2', null, 'noop').index, before);
  assert.equal(applyProjectFolderOrder(before, 'a', 'b', 'before', 'noop').undo, null);
  assert.equal(applyProjectFolderOrder(before, 'b', 'b', 'after', 'noop').index, before);
});

test('unknown targets fail closed without creating implicit folders or mutating the input', () => {
  const before = catalog();
  assert.throws(() => applyProjectFolderMove(before, 'p1', 'missing', 'r1'),
    error => error instanceof LibraryOrganizationError && error.reason === 'missing-folder');
  assert.throws(() => applyProjectFolderMove(before, 'missing', 'a', 'r1'),
    error => error instanceof LibraryOrganizationError && error.reason === 'missing-project');
  assert.throws(() => applyProjectFolderOrder(before, 'a', 'missing', 'after', 'r1'),
    error => error instanceof LibraryOrganizationError && error.reason === 'missing-folder');
  assert.throws(() => applyProjectFolderOrder(before, 'missing', 'a', 'after', 'r1'),
    error => error instanceof LibraryOrganizationError && error.reason === 'missing-folder');
  assert.equal(before.projects[0].folderId, 'a');
});

test('undo retains another window’s rename, graph update, newly created canvas, and archive status', () => {
  const moved = applyProjectFolderMove(catalog(), 'p1', 'b', 'r1');
  assert.ok(moved.undo);
  const concurrent = {
    ...moved.index,
    projects: [
      { ...moved.index.projects[0], name: 'Renamed elsewhere', updatedAt: 999, archived: true },
      moved.index.projects[1],
      { id: 'p3', name: 'New elsewhere', folderId: 'c', updatedAt: 300, archived: false, kind: 'chat' },
    ],
  };
  const restored = applyLibraryOrganizationUndo(concurrent, moved.undo, 'undo-r1');
  assert.equal(restored.status, 'undone');
  assert.equal(restored.index.projects[0].folderId, 'a');
  assert.equal(restored.index.projects[0].name, 'Renamed elsewhere');
  assert.equal(restored.index.projects[0].updatedAt, 999);
  assert.equal(restored.index.projects[0].archived, true);
  assert.equal(restored.index.projects[2], concurrent.projects[2]);
  assert.equal(restored.index.projects.length, 3);
});

test('conditional undo detects a direct move and a move-away-and-back ABA sequence', () => {
  const first = applyProjectFolderMove(catalog(), 'p1', 'b', 'r1');
  assert.ok(first.undo);
  const second = applyProjectFolderMove(first.index, 'p1', 'c', 'r2');
  assert.equal(applyLibraryOrganizationUndo(second.index, first.undo, 'u1').status, 'conflict');
  const back = applyProjectFolderMove(second.index, 'p1', 'b', 'r3');
  assert.equal(applyLibraryOrganizationUndo(back.index, first.undo, 'u2').status, 'conflict');
  assert.equal(back.index.projects[0].folderId, 'b');
});

test('an undo receipt is consumed and cannot undo twice', () => {
  const moved = applyProjectFolderMove(catalog(), 'p1', 'b', 'r1');
  assert.ok(moved.undo);
  const restored = applyLibraryOrganizationUndo(moved.index, moved.undo, 'u1');
  const replayed = applyLibraryOrganizationUndo(restored.index, moved.undo, 'u2');
  assert.equal(restored.status, 'undone');
  assert.equal(replayed.status, 'conflict');
  assert.equal(replayed.index, restored.index);
});

test('undo reports missing canvases or original destination folders without recreating them', () => {
  const moved = applyProjectFolderMove(catalog(), 'p1', 'b', 'r1');
  assert.ok(moved.undo);
  const deletedProject = { ...moved.index, projects: moved.index.projects.filter(project => project.id !== 'p1') };
  assert.equal(applyLibraryOrganizationUndo(deletedProject, moved.undo, 'u1').status, 'missing');
  const deletedFolder = { ...moved.index, folders: moved.index.folders.filter(folder => folder.id !== 'a') };
  assert.equal(applyLibraryOrganizationUndo(deletedFolder, moved.undo, 'u2').status, 'missing');
  assert.equal(deletedProject.projects.length, 1);
});

test('forward reorder uses current target IDs, supports both directions, and preserves other fields', () => {
  const before = catalog();
  const front = applyProjectFolderOrder(before, 'c', 'a', 'before', 'r1');
  assert.deepEqual(front.index.folders.map(folder => folder.id), ['c', 'a', 'b']);
  assert.equal(front.index.projects, before.projects);
  const back = applyProjectFolderOrder(front.index, 'c', 'b', 'after', 'r2');
  assert.deepEqual(back.index.folders.map(folder => folder.id), ['a', 'b', 'c']);
  assert.equal(back.index.activeId, before.activeId);
});

test('folder undo restores only the moved item while preserving a rename and appended folder', () => {
  const ordered = applyProjectFolderOrder(catalog(), 'c', 'a', 'before', 'r1');
  assert.ok(ordered.undo);
  const concurrent = {
    ...ordered.index,
    folders: [...ordered.index.folders.map(folder => folder.id === 'a' ? { ...folder, name: 'Renamed A' } : folder), { id: 'd', name: 'New D' }],
  };
  const restored = applyLibraryOrganizationUndo(concurrent, ordered.undo, 'u1');
  assert.equal(restored.status, 'undone');
  assert.deepEqual(restored.index.folders.map(folder => folder.id), ['a', 'b', 'c', 'd']);
  assert.equal(restored.index.folders[0].name, 'Renamed A');
});

test('folder undo refuses any intervening reorder, including ABA', () => {
  const first = applyProjectFolderOrder(catalog(), 'c', 'a', 'before', 'r1');
  assert.ok(first.undo);
  const second = applyProjectFolderOrder(first.index, 'c', 'b', 'after', 'r2');
  const third = applyProjectFolderOrder(second.index, 'c', 'a', 'before', 'r3');
  assert.equal(applyLibraryOrganizationUndo(third.index, first.undo, 'u1').status, 'conflict');
  assert.deepEqual(third.index.folders.map(folder => folder.id), ['c', 'a', 'b']);
});

test('folder undo reports missing original neighbors rather than guessing a new position', () => {
  const ordered = applyProjectFolderOrder(catalog(), 'b', 'c', 'after', 'r1');
  assert.ok(ordered.undo);
  const deleted = { ...ordered.index, folders: ordered.index.folders.filter(folder => folder.id !== 'a') };
  const restored = applyLibraryOrganizationUndo(deleted, ordered.undo, 'u1');
  assert.equal(restored.status, 'missing');
  assert.equal(restored.index, deleted);
});

test('re-running an operation after CAS conflict derives a receipt from the newer catalog', () => {
  const original = catalog();
  const failedAttempt = applyProjectFolderMove(original, 'p1', 'b', 'r1');
  const concurrent = applyProjectFolderMove(original, 'p1', 'c', 'other-window');
  const retried = applyProjectFolderMove(concurrent.index, 'p1', 'b', 'r1');
  assert.equal(failedAttempt.undo?.kind, 'project-move');
  assert.ok(retried.undo?.kind === 'project-move');
  assert.equal(retried.undo.fromFolderId, 'c');
  const undone = applyLibraryOrganizationUndo(retried.index, retried.undo, 'u1');
  assert.equal(undone.index.projects[0].folderId, 'c');
});

test('older catalogs with no folders or revision fields still support unclassified data', () => {
  const old = { projects: [{ id: 'p', name: 'Legacy', updatedAt: 1 }], activeId: 'p' };
  assert.equal(applyProjectFolderMove(old, 'p', null, 'r1').index, old);
  assert.throws(() => applyProjectFolderMove(old, 'p', 'missing', 'r2'), LibraryOrganizationError);
});
