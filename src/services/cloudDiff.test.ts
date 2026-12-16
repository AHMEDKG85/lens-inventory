import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCloudSyncDiff } from './cloudDiff';
import {
  addCustomSheet,
  applyQuantityChange,
  barcodeDocId,
  createInitialInventory,
  finishedDocId,
  linkBarcodeToLens,
} from '../utils/inventoryLogic';

test('computeCloudSyncDiff diffs only changed cells, keeps unchanged cells, and appends sales additively', () => {
  let cloud = createInitialInventory();
  cloud = applyQuantityChange(cloud, 'minus', '1.00', '0.25', '8', 1000).nextData;
  cloud = applyQuantityChange(cloud, 'minus', '1.50', '0.50', '4', 1000).nextData;
  cloud = applyQuantityChange(cloud, 'minus', '1.50', '0.50', '2', 2000).nextData; // adds sale1
  cloud = linkBarcodeToLens(cloud, '111222333', 'minus', '1.00', '0.25', 2500).nextData;

  let local = structuredClone(cloud);
  // Change 1.00|0.25 -> 6 (creates sale2) and clear 1.50|0.50 (deleted key)
  local = applyQuantityChange(local, 'minus', '1.00', '0.25', '6', 3000).nextData;
  local = applyQuantityChange(local, 'minus', '1.50', '0.50', '', 4000).nextData;
  // Add a custom sheet locally
  const addedSheet = addCustomSheet(local, { name: 'BlueCut', template: 'minimal', lowThreshold: 2 }, 5000);
  assert.equal(addedSheet.ok, true);
  local = addedSheet.nextData;
  const customId = addedSheet.newSheetId!;
  local = applyQuantityChange(local, customId, 'plano', '0.25', '5', 5500).nextData;
  // Add a finished item locally by selling a lens down to 0
  local = applyQuantityChange(local, 'plus', '2.00', '0.25', '1', 5600).nextData;
  local = applyQuantityChange(local, 'plus', '2.00', '0.25', '0', 5700).nextData;

  const cloudSaleIds = cloud.sales.map((s) => s.id!).filter(Boolean);
  const diff = computeCloudSyncDiff(
    local,
    cloud,
    ['minus', 'plus', 'mix'],
    [],
    cloudSaleIds,
    [barcodeDocId('111222333')],
  );

  // Custom sheet created, core sheets updated only on changed cells
  assert.equal(diff.sheetsToCreate.length, 1);
  assert.equal(diff.sheetsToCreate[0].sheetId, customId);
  assert.deepEqual(diff.sheetsToDelete, []);

  const minusDiff = diff.sheetsToUpdate.find((u) => u.sheetId === 'minus');
  assert.ok(minusDiff);
  assert.equal(minusDiff.metaChanged, false);
  assert.deepEqual(minusDiff.upsertedCells, [{ key: '1.00|0.25', qty: 6 }]);
  assert.deepEqual(minusDiff.deletedCellKeys, ['1.50|0.50']);

  // Existing sale1 in cloud was NOT duplicated; only new sales are added
  assert.ok(diff.salesToCreate.length >= 2);
  assert.equal(diff.salesToCreate.some((s) => s.id === cloudSaleIds[0]), false);

  // Finished item created
  assert.deepEqual(diff.finishedToCreate.map((f) => f.id), [finishedDocId('plus', '2.00', '0.25')]);
  assert.deepEqual(diff.finishedToDelete, []);

  // Existing unchanged barcode is not re-written
  assert.deepEqual(diff.barcodesToUpsert, []);
  assert.deepEqual(diff.barcodesToDelete, []);
});

test('computeCloudSyncDiff preserves historical cloud sales missing from local memory', () => {
  let cloud = createInitialInventory();
  cloud = applyQuantityChange(cloud, 'minus', '1.00', '0.25', '5', 1000).nextData;
  cloud = applyQuantityChange(cloud, 'minus', '1.00', '0.25', '3', 2000).nextData; // historical sale id
  const cloudSaleId = cloud.sales[0].id!;

  // Suppose local compacted/cleared sales and added a newer sale
  let local = createInitialInventory();
  local = applyQuantityChange(local, 'minus', '1.00', '0.25', '3', 3000).nextData;
  local = applyQuantityChange(local, 'minus', '1.00', '0.25', '1', 4000).nextData;

  const diff = computeCloudSyncDiff(
    local,
    cloud,
    ['minus', 'plus', 'mix'],
    [],
    [cloudSaleId],
    [],
  );

  // Diff output has no salesToDelete property and only creates local missing sales
  assert.equal('salesToDelete' in diff, false);
  assert.equal(diff.salesToCreate.length, 1);
  assert.notEqual(diff.salesToCreate[0].id, cloudSaleId);
});
