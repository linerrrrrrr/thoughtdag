import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyLibraryOrganizationUndo, applyProjectFolderMove, applyProjectFolderOrder, applyProjectPlacement,
  LibraryOrganizationError, orderLibraryProjects,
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

function cardCatalog() {
  return {
    ...catalog(),
    projects: [
      { id: 'p1', name: 'First A', folderId: 'a', createdAt: 10, updatedAt: 100, archived: false },
      { id: 'p2', name: 'Second A', folderId: 'a', createdAt: 20, updatedAt: 400, archived: false },
      { id: 'p3', name: 'First B', folderId: 'b', createdAt: 30, updatedAt: 300, archived: false },
      { id: 'p4', name: 'Unfiled', folderId: undefined, createdAt: 40, updatedAt: 200, archived: true },
    ],
    projectOrder: undefined as string[] | undefined,
    projectOrderRevision: undefined as string | undefined,
  };
}

const cardIds = (index: ReturnType<typeof cardCatalog>) => orderLibraryProjects(index.projects, index.projectOrder).map(project => project.id);

test('legacy custom order reads as recent without migrating or mutating the catalog', () => {
  const before = cardCatalog();
  assert.deepEqual(cardIds(before), ['p2', 'p3', 'p4', 'p1']);
  assert.equal(before.projectOrder, undefined);
  assert.deepEqual(before.projects.map(project => project.id), ['p1', 'p2', 'p3', 'p4']);
  const tied = [{ id: 'one', updatedAt: 1 }, { id: 'two', updatedAt: 1 }, { id: 'old' }];
  assert.deepEqual(orderLibraryProjects(tied).map(project => project.id), ['one', 'two', 'old']);
});

test('saved UUID order tolerates stale and duplicate entries and includes canvases from older writers', () => {
  const before = cardCatalog();
  const saved = ['missing', 'p3', 'p3', 'p1'];
  assert.deepEqual(orderLibraryProjects(before.projects, saved).map(project => project.id), ['p3', 'p1', 'p2', 'p4']);
  assert.deepEqual(saved, ['missing', 'p3', 'p3', 'p1']);
  assert.deepEqual(orderLibraryProjects([], saved), []);
});

test('custom card sorting survives serialization and later content timestamps without changing graph identity', () => {
  const before = cardCatalog();
  const result = applyProjectPlacement(before, 'p1', undefined, 'p2', 'before', 'order-1');
  assert.deepEqual(cardIds(result.index), ['p1', 'p2', 'p3', 'p4']);
  assert.equal(result.undo?.kind, 'project-reorder');
  for (const original of before.projects) {
    const current = result.index.projects.find(project => project.id === original.id)!;
    assert.equal(current.createdAt, original.createdAt);
    assert.equal(current.updatedAt, original.updatedAt);
    assert.equal(current.folderId, original.folderId);
    assert.equal(current.archived, original.archived);
  }
  assert.equal(result.index.activeId, before.activeId);
  assert.equal(result.index.extraCatalogField, before.extraCatalogField);
  const reloaded = JSON.parse(JSON.stringify(result.index));
  reloaded.projects.find(project => project.id === 'p4').updatedAt = 999;
  assert.deepEqual(cardIds(reloaded), ['p1', 'p2', 'p3', 'p4']);
});

test('card placement supports before, after and the end of its own group', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'] };
  const after = applyProjectPlacement(before, 'p1', 'a', 'p2', 'after', 'r1');
  assert.deepEqual(cardIds(after.index), ['p2', 'p1', 'p3', 'p4']);
  const front = applyProjectPlacement(after.index, 'p1', 'a', 'p2', 'before', 'r2');
  assert.deepEqual(cardIds(front.index), ['p1', 'p2', 'p3', 'p4']);
  const end = applyProjectPlacement(front.index, 'p1', 'a', null, 'end', 'r3');
  assert.deepEqual(cardIds(end.index), ['p2', 'p1', 'p3', 'p4']);
  assert.equal(end.index.projects[0].folderId, 'a');
});

test('cross-folder card placement commits the destination and position together', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'] };
  const result = applyProjectPlacement(before, 'p1', 'b', 'p3', 'after', 'cross-1');
  assert.deepEqual(cardIds(result.index), ['p2', 'p3', 'p1', 'p4']);
  assert.equal(result.index.projects[0].folderId, 'b');
  assert.equal(result.index.projects[0].createdAt, 10);
  assert.equal(result.index.projects[0].updatedAt, 100);
  assert.equal(result.index.projectOrderRevision, 'cross-1');
  assert.equal(result.undo?.kind, 'project-move');
  assert.equal(before.projects[0].folderId, 'a');
  assert.deepEqual(before.projectOrder, ['p1', 'p2', 'p3', 'p4']);
});

test('folder drops append after existing members and support an empty or unfiled destination', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'] };
  const populated = applyProjectPlacement(before, 'p1', 'b', null, 'end', 'r1');
  assert.deepEqual(cardIds(populated.index), ['p2', 'p3', 'p1', 'p4']);
  const empty = applyProjectPlacement(populated.index, 'p1', 'c', null, 'end', 'r2');
  assert.deepEqual(cardIds(empty.index), ['p2', 'p3', 'p4', 'p1']);
  assert.equal(empty.index.projects[0].folderId, 'c');
  const unfiled = applyProjectPlacement(before, 'p1', null, 'p4', 'before', 'r3');
  assert.deepEqual(cardIds(unfiled.index), ['p2', 'p3', 'p1', 'p4']);
  assert.equal(Object.hasOwn(unfiled.index.projects[0], 'folderId'), false);
});

test('undefined destination reorders the flat view without adopting the target canvas folder', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'] };
  const result = applyProjectPlacement(before, 'p1', undefined, 'p3', 'after', 'flat-1');
  assert.deepEqual(cardIds(result.index), ['p2', 'p3', 'p1', 'p4']);
  assert.equal(result.index.projects[0].folderId, 'a');
  assert.equal(result.undo?.kind, 'project-reorder');
  const end = applyProjectPlacement(result.index, 'p1', undefined, null, 'end', 'flat-2');
  assert.deepEqual(cardIds(end.index), ['p2', 'p3', 'p4', 'p1']);
  assert.equal(end.index.projects[0].folderId, 'a');
});

test('stale target membership, missing targets and invalid end targets fail without changing the catalog', () => {
  const before = cardCatalog();
  const invalidTarget = error => error instanceof LibraryOrganizationError && error.reason === 'invalid-target';
  assert.throws(() => applyProjectPlacement(before, 'p1', 'a', 'p3', 'after', 'r1'), invalidTarget);
  assert.throws(() => applyProjectPlacement(before, 'p1', null, 'p3', 'before', 'r1'), invalidTarget);
  assert.throws(() => applyProjectPlacement(before, 'p1', 'b', 'p3', 'end', 'r1'), invalidTarget);
  assert.throws(() => applyProjectPlacement(before, 'p1', 'a', null, 'before', 'r1'), LibraryOrganizationError);
  assert.throws(() => applyProjectPlacement(before, 'p1', undefined, 'missing', 'after', 'r1'), LibraryOrganizationError);
  assert.throws(() => applyProjectPlacement(before, 'p1', 'missing', null, 'end', 'r1'), LibraryOrganizationError);
  assert.throws(() => applyProjectPlacement(before, 'missing', null, null, 'end', 'r1'), LibraryOrganizationError);
  assert.throws(() => applyProjectPlacement(before, 'p1', undefined, 'p2', 'before', ''), LibraryOrganizationError);
  assert.equal(before.projectOrder, undefined);
  assert.equal(before.projects[0].folderId, 'a');
});

test('self drops and existing relative positions are no-ops and do not invalidate the prior receipt', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'], projectOrderRevision: 'previous' };
  for (const [id, target, placement] of [['p1', 'p1', 'before'], ['p1', 'p2', 'before'], ['p2', 'p1', 'after']] as const) {
    const result = applyProjectPlacement(before, id, undefined, target, placement, 'noop');
    assert.equal(result.index, before);
    assert.equal(result.undo, null);
    assert.equal(result.index.projectOrderRevision, 'previous');
  }
  assert.equal(applyProjectPlacement(before, 'p2', 'a', null, 'end', 'noop').index, before);
  assert.equal(applyProjectPlacement(before, 'p3', 'b', null, 'end', 'noop').index, before);
  assert.equal(applyProjectFolderMove(before, 'p1', 'a', 'noop').index, before);
});

test('card undo restores membership and position while preserving concurrent content, archive and creation changes', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'] };
  const moved = applyProjectPlacement(before, 'p1', 'b', 'p3', 'after', 'r1');
  assert.ok(moved.undo);
  const concurrent = {
    ...moved.index,
    projects: [
      ...moved.index.projects.map(project => project.id === 'p1' ? { ...project, name: 'Changed elsewhere', updatedAt: 888, archived: true } : project),
      { id: 'p5', name: 'New elsewhere', folderId: 'a', createdAt: 50, updatedAt: 500, archived: false },
    ],
    projectOrder: [...moved.index.projectOrder!, 'p5'],
  };
  const restored = applyLibraryOrganizationUndo(concurrent, moved.undo, 'u1');
  assert.equal(restored.status, 'undone');
  assert.deepEqual(cardIds(restored.index), ['p1', 'p2', 'p3', 'p4', 'p5']);
  assert.equal(restored.index.projects[0].folderId, 'a');
  assert.equal(restored.index.projects[0].name, 'Changed elsewhere');
  assert.equal(restored.index.projects[0].updatedAt, 888);
  assert.equal(restored.index.projects[0].createdAt, 10);
  assert.equal(restored.index.projects[0].archived, true);
  assert.equal(restored.index.projects[4], concurrent.projects[4]);
});

test('card undo rejects intervening card ordering, ABA movement and replay without reverting the newer catalog', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'] };
  const first = applyProjectPlacement(before, 'p1', undefined, 'p3', 'after', 'r1');
  assert.ok(first.undo);
  const other = applyProjectPlacement(first.index, 'p4', undefined, 'p2', 'before', 'r2');
  const conflict = applyLibraryOrganizationUndo(other.index, first.undo, 'u1');
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.index, other.index);
  const away = applyProjectPlacement(first.index, 'p1', 'c', null, 'end', 'r3');
  const back = applyProjectPlacement(away.index, 'p1', 'a', 'p2', 'after', 'r4');
  const sameSpot = applyProjectPlacement(back.index, 'p1', undefined, 'p3', 'after', 'r5');
  assert.deepEqual(cardIds(sameSpot.index), cardIds(first.index));
  assert.equal(applyLibraryOrganizationUndo(sameSpot.index, first.undo, 'u2').status, 'conflict');
  const restored = applyLibraryOrganizationUndo(first.index, first.undo, 'u3');
  assert.equal(restored.status, 'undone');
  assert.equal(applyLibraryOrganizationUndo(restored.index, first.undo, 'u4').status, 'conflict');
});

test('card undo reports a missing original neighbor rather than replacing the whole saved order', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'] };
  const moved = applyProjectPlacement(before, 'p2', undefined, 'p4', 'after', 'r1');
  assert.ok(moved.undo);
  const deleted = { ...moved.index, projects: moved.index.projects.filter(project => project.id !== 'p1') };
  const restored = applyLibraryOrganizationUndo(deleted, moved.undo, 'u1');
  assert.equal(restored.status, 'missing');
  assert.equal(restored.index, deleted);
});

test('placement retries resolve current target IDs and build undo from the winning catalog', () => {
  const before = { ...cardCatalog(), projectOrder: ['p1', 'p2', 'p3', 'p4'] };
  const firstAttempt = applyProjectPlacement(before, 'p1', 'b', 'p3', 'after', 'r1');
  const concurrent = applyProjectPlacement(before, 'p1', 'c', null, 'end', 'other-window');
  const retry = applyProjectPlacement(concurrent.index, 'p1', 'b', 'p3', 'after', 'r1');
  assert.ok(firstAttempt.undo?.kind === 'project-move');
  assert.ok(retry.undo?.kind === 'project-move');
  assert.equal(firstAttempt.undo.fromFolderId, 'a');
  assert.equal(retry.undo.fromFolderId, 'c');
  const restored = applyLibraryOrganizationUndo(retry.index, retry.undo, 'u1');
  assert.equal(restored.index.projects[0].folderId, 'c');
  assert.deepEqual(cardIds(restored.index), ['p2', 'p3', 'p4', 'p1']);
  const targetMoved = applyProjectPlacement(before, 'p3', 'c', null, 'end', 'target-moved');
  assert.throws(() => applyProjectPlacement(targetMoved.index, 'p1', 'b', 'p3', 'after', 'retry'),
    error => error instanceof LibraryOrganizationError && error.reason === 'invalid-target');
});

test('legacy move receipts still undo without removing a newer custom-order field', () => {
  const before = { ...cardCatalog(), projectOrder: ['p2', 'p3', 'p4', 'p1'] };
  const current = {
    ...before,
    projects: before.projects.map(project => project.id === 'p1' ? { ...project, folderId: 'b', folderPlacementRevision: 'legacy-move' } : project),
  };
  const result = applyLibraryOrganizationUndo(current, {
    kind: 'project-move', projectId: 'p1', fromFolderId: 'a', toFolderId: 'b', revision: 'legacy-move',
  }, 'undo-legacy');
  assert.equal(result.status, 'undone');
  assert.equal(result.index.projects[0].folderId, 'a');
  assert.deepEqual(cardIds(result.index), before.projectOrder);
});
