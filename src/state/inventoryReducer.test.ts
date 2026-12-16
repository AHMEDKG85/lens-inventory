import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialInventory } from '../utils/inventoryLogic';
import { createInventoryStoreState, inventoryReducer } from './inventoryReducer';

test('inventoryReducer applies sequential rapid DELTA_QUANTITY calls without stale state loss', () => {
  let state = createInventoryStoreState(createInitialInventory());
  state = inventoryReducer(state, {
    type: 'SET_QUANTITY',
    sheetId: 'minus',
    sph: '1.25',
    cyl: '0.50',
    rawVal: '5',
    nowMs: 1000,
  });

  // Two rapid consecutive -1 sales dispatched back-to-back
  state = inventoryReducer(state, {
    type: 'DELTA_QUANTITY',
    sheetId: 'minus',
    sph: '1.25',
    cyl: '0.50',
    delta: -1,
    movementKind: 'sale',
    nowMs: 1001,
  });
  state = inventoryReducer(state, {
    type: 'DELTA_QUANTITY',
    sheetId: 'minus',
    sph: '1.25',
    cyl: '0.50',
    delta: -1,
    movementKind: 'sale',
    nowMs: 1002,
  });

  assert.equal(state.data.sheets.minus.q['1.25|0.50'], 3);
  assert.equal(state.data.sales.length, 2);
  assert.ok(state.data.sales[0].id);
  assert.ok(state.data.sales[1].id);
  assert.equal(state.pendingEffects.length, 3);
});

test('inventoryReducer UNDO_LAST reverses quantity, sale record, finished list, and emits undo cloud effect', () => {
  let state = createInventoryStoreState(createInitialInventory());
  state = inventoryReducer(state, {
    type: 'SET_QUANTITY',
    sheetId: 'minus',
    sph: '2.00',
    cyl: '0.25',
    rawVal: '1',
    nowMs: 1000,
  });

  // Sell last item -> qty becomes 0, sale recorded, moved to finished
  state = inventoryReducer(state, {
    type: 'SET_QUANTITY',
    sheetId: 'minus',
    sph: '2.00',
    cyl: '0.25',
    rawVal: '0',
    movementKind: 'sale',
    nowMs: 2000,
  });
  assert.equal(state.data.sheets.minus.q['2.00|0.25'], undefined);
  assert.equal(state.data.sales.length, 1);
  assert.equal(state.data.finished.length, 1);
  assert.ok(state.undoEntry);
  const saleId = state.data.sales[0].id;
  const finishedId = state.data.finished[0].id;

  // Undo restores qty=1, deletes sale, removes finished item
  state = inventoryReducer(state, { type: 'UNDO_LAST', nowMs: 3000 });
  assert.equal(state.data.sheets.minus.q['2.00|0.25'], 1);
  assert.equal(state.data.sales.length, 0);
  assert.equal(state.data.finished.length, 0);
  assert.equal(state.undoEntry, null);

  const lastEffect = state.pendingEffects.at(-1);
  assert.equal(lastEffect?.type, 'undo');
  if (lastEffect?.type === 'undo') {
    assert.equal(lastEffect.saleIdToDelete, saleId);
    assert.equal(lastEffect.finishedIdToDelete, finishedId);
    assert.equal(lastEffect.restoreQty, 1);
  }
});

test('inventoryReducer UNDO_LAST reverses receive on a finished lens by restoring finished entry', () => {
  let state = createInventoryStoreState(createInitialInventory());
  state = inventoryReducer(state, {
    type: 'SET_QUANTITY',
    sheetId: 'plus',
    sph: '1.00',
    cyl: 'plano',
    rawVal: '1',
    nowMs: 1000,
  });
  state = inventoryReducer(state, {
    type: 'SET_QUANTITY',
    sheetId: 'plus',
    sph: '1.00',
    cyl: 'plano',
    rawVal: '0',
    movementKind: 'sale',
    nowMs: 2000,
  });
  assert.equal(state.data.finished.length, 1);

  // Receive +4 -> qty=4, removed from finished
  state = inventoryReducer(state, {
    type: 'DELTA_QUANTITY',
    sheetId: 'plus',
    sph: '1.00',
    cyl: 'plano',
    delta: 4,
    movementKind: 'receive',
    nowMs: 3000,
  });
  assert.equal(state.data.sheets.plus.q['1.00|plano'], 4);
  assert.equal(state.data.finished.length, 0);

  // Undo restores empty qty, removes receive record, restores finished item
  state = inventoryReducer(state, { type: 'UNDO_LAST', nowMs: 4000 });
  assert.equal(state.data.sheets.plus.q['1.00|plano'], undefined);
  assert.equal(state.data.finished.length, 1);
  assert.equal(state.data.sales.length, 1); // original sale still present
});

test('inventoryReducer handles START_AUDIT, SET_AUDIT_COUNT, FINALIZE_AUDIT, and DELETE_AUDIT with cloud effects', () => {
  let state = createInventoryStoreState(createInitialInventory());
  state = inventoryReducer(state, {
    type: 'SET_QUANTITY',
    sheetId: 'minus',
    sph: '1.00',
    cyl: '0.25',
    rawVal: '6',
    nowMs: 1000,
  });

  state = inventoryReducer(state, { type: 'START_AUDIT', sheetId: 'minus', nowMs: 2000 });
  assert.equal(state.data.audits?.length, 1);
  const auditId = state.data.audits![0].id;
  assert.equal(state.pendingEffects.at(-1)?.type, 'upsertAudit');

  state = inventoryReducer(state, {
    type: 'SET_AUDIT_COUNT',
    auditId,
    sph: '1.00',
    cyl: '0.25',
    rawVal: '4',
    nowMs: 3000,
  });
  assert.equal(state.data.audits![0].counts['1.00|0.25'], 4);
  assert.equal(state.data.audits![0].variancesCount, 1);

  state = inventoryReducer(state, {
    type: 'FINALIZE_AUDIT',
    auditId,
    applyChanges: true,
    nowMs: 4000,
  });
  assert.equal(state.data.sheets.minus.q['1.00|0.25'], 4);
  assert.equal(state.data.audits![0].status, 'completed');
  const finFx = state.pendingEffects.at(-1);
  assert.equal(finFx?.type, 'finalizeAudit');

  state = inventoryReducer(state, { type: 'DELETE_AUDIT', auditId, nowMs: 5000 });
  assert.equal(state.data.audits?.length, 0);
  assert.equal(state.pendingEffects.at(-1)?.type, 'deleteAudit');
});

