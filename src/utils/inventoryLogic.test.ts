import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addAxisValue,
  addCustomSheet,
  applyQuantityChange,
  barcodeDocId,
  buildLensQRPayload,
  buildRedirectBlockedAuthError,
  computeDetailedInventoryReport,
  computeLast30DaysSalesTrend,
  computeLowStockAlerts,
  computeMonthlyStats,
  createInitialInventory,
  deleteCustomSheet,
  finishedDocId,
  formatFirebaseAuthError,
  getOrderedSheetIds,
  groupFinishedLensesBySheet,
  isOfflineOrNetworkError,
  linkBarcodeToLens,
  markLensArrived,
  normalizeBarcodeValue,
  normalizePower,
  parseLegacyOrCurrentBackup,
  parsePendingSyncState,
  parseStructuredLensBarcode,
  removeAxisValue,
  renameSheet,
  resolveBarcodeLookup,
  sanitizeLowThresholds,
  searchLenses,
  serializeBackup,
  serializePendingSyncState,
  shouldFlagRedirectSessionLost,
} from './inventoryLogic';

test('normalizePower handles Arabic numerals, decimal separators, and plano', () => {
  assert.equal(normalizePower('١.٢٥'), '1.25');
  assert.equal(normalizePower('٢٫٥'), '2.50');
  assert.equal(normalizePower('PLANO'), 'plano');
  assert.equal(normalizePower('0.5'), '0.50');
  assert.equal(normalizePower('  '), '');
});

test('applyQuantityChange logs sale on decrease and moves to finished at zero', () => {
  const initial = createInitialInventory();
  const step1 = applyQuantityChange(initial, 'minus', '1.00', '0.50', '5', 1000);
  assert.equal(step1.nextData.sheets.minus.q['1.00|0.50'], 5);
  assert.equal(step1.saleAdded, null);
  assert.equal(step1.nextData.finished.length, 0);

  const step2 = applyQuantityChange(step1.nextData, 'minus', '1.00', '0.50', '2', 2000);
  assert.equal(step2.nextData.sheets.minus.q['1.00|0.50'], 2);
  assert.equal(step2.saleAdded?.n, 3);
  assert.equal(step2.nextData.sales.length, 1);

  const step3 = applyQuantityChange(step2.nextData, 'minus', '1.00', '0.50', '0', 3000);
  assert.equal(step3.nextData.sheets.minus.q['1.00|0.50'], undefined);
  assert.equal(step3.saleAdded?.n, 2);
  assert.equal(step3.finishedAdded?.r, '1.00');
  assert.equal(step3.nextData.finished.length, 1);
});

test('applyQuantityChange clearing cell is treated as correction without sale or finished', () => {
  const initial = createInitialInventory();
  const step1 = applyQuantityChange(initial, 'plus', '2.00', 'plano', '4', 1000);
  const step2 = applyQuantityChange(step1.nextData, 'plus', '2.00', 'plano', '', 2000);
  assert.equal(step2.nextData.sheets.plus.q['2.00|plano'], undefined);
  assert.equal(step2.saleAdded, null);
  assert.equal(step2.finishedAdded, null);
  assert.equal(step2.nextData.sales.length, 0);
  assert.equal(step2.nextData.finished.length, 0);
});

test('markLensArrived restores stock and removes finished item', () => {
  const initial = createInitialInventory();
  const s1 = applyQuantityChange(initial, 'mix', '1.25', '0.75', '3', 1000).nextData;
  const s2 = applyQuantityChange(s1, 'mix', '1.25', '0.75', '0', 2000).nextData;
  assert.equal(s2.finished.length, 1);

  const arrived = markLensArrived(s2, 'mix', '1.25', '0.75', 8, 3000);
  assert.equal(arrived.ok, true);
  assert.equal(arrived.nextData.sheets.mix.q['1.25|0.75'], 8);
  assert.equal(arrived.nextData.finished.length, 0);
  assert.equal(arrived.removedFinishedId, finishedDocId('mix', '1.25', '0.75'));
});

test('addAxisValue and removeAxisValue maintain sort order and clean dependent data', () => {
  const initial = createInitialInventory();
  const added = addAxisValue(initial, 'minus', 'row', '6.25');
  assert.equal(added.ok, true);
  assert.equal(added.nextData.sheets.minus.rows.at(-1), '6.25');

  const stocked = applyQuantityChange(added.nextData, 'minus', '6.25', '0.25', '4', 1000).nextData;
  const removed = removeAxisValue(stocked, 'minus', 'row', '6.25');
  assert.equal(removed.ok, true);
  assert.equal(removed.nextData.sheets.minus.rows.includes('6.25'), false);
  assert.equal(removed.nextData.sheets.minus.q['6.25|0.25'], undefined);
});

test('searchLenses detects +/- prefixes and prioritizes stocked items', () => {
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.25', '0.50', '7', 1000).nextData;
  state = applyQuantityChange(state, 'plus', '1.25', '0.50', '3', 1000).nextData;

  const minusRes = searchLenses(state, '-1.25', '0.50', 'all');
  assert.equal(minusRes.length, 1);
  assert.equal(minusRes[0].sheetId, 'minus');
  assert.equal(minusRes[0].qty, 7);

  const allRes = searchLenses(state, '1.25', '', 'all');
  assert.ok(allRes.length > 2);
  assert.ok(allRes[0].qty > 0);
});

test('computeMonthlyStats aggregates fast and slow moving lenses accurately', () => {
  const now = new Date('2026-11-15T12:00:00Z').getTime();
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '10', now).nextData;
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '4', now + 1000).nextData; // sold 6
  state = applyQuantityChange(state, 'plus', '2.00', '0.50', '12', now).nextData; // unsold slow item

  const stats = computeMonthlyStats(state, '2026-11');
  assert.equal(stats.totalSoldUnits, 6);
  assert.equal(stats.fastMoving[0].sph, '1.00');
  assert.equal(stats.fastMoving[0].sold, 6);
  assert.equal(stats.slowMoving[0].sheetId, 'plus');
  assert.equal(stats.slowMoving[0].qty, 12);
});

test('monthly sales stats count only stock leaving and classify at the five-unit threshold', () => {
  const now = new Date('2026-11-15T12:00:00Z').getTime();
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '10', now).nextData;
  assert.equal(computeMonthlyStats(state, '2026-11').totalSoldUnits, 0);

  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '6', now + 1_000).nextData;
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '5', now + 2_000).nextData;
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '4', now + 3_000).nextData;
  state = applyQuantityChange(state, 'plus', '2.00', '0.50', '8', now).nextData;
  state = applyQuantityChange(state, 'plus', '2.00', '0.50', '4', now + 4_000).nextData;
  state = applyQuantityChange(state, 'mix', '0.50', '0.25', '4', now).nextData;
  state = applyQuantityChange(state, 'mix', '0.50', '0.25', '0', now + 5_000).nextData;

  const stats = computeMonthlyStats(state, '2026-11');
  assert.equal(stats.totalSoldUnits, 14);
  assert.equal(stats.fastMoving.length, 1);
  assert.equal(stats.fastMoving[0].sold, 6);
  assert.equal(stats.slowMoving.length, 2);
  assert.equal(stats.slowMoving.find((item) => item.sheetId === 'plus')?.sold, 4);
  assert.equal(stats.slowMoving.find((item) => item.sheetId === 'mix')?.qty, 0);
  assert.equal(stats.slowMoving.find((item) => item.sheetId === 'mix')?.sold, 4);
});

test('backup serialization and legacy JSON parsing round-trip cleanly', () => {
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', 'plano', '0.25', '9', 5000).nextData;
  state.lowThresholds = { minus: 4, plus: 3, mix: 5 };
  const json = serializeBackup(state);
  const restored = parseLegacyOrCurrentBackup(json);
  assert.equal(restored.sheets.minus.q['plano|0.25'], 9);
  assert.equal(restored.saleMode, true);
  assert.deepEqual(restored.lowThresholds, { minus: 4, plus: 3, mix: 5 });
});

test('computeLowStockAlerts respects per-sheet thresholds and sorts by urgency', () => {
  let state = createInitialInventory();
  state.lowThresholds = sanitizeLowThresholds({ minus: 4, plus: 2, mix: 1 });
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '3', 1000).nextData; // <= 4 (alert)
  state = applyQuantityChange(state, 'minus', '1.50', '0.50', '5', 1000).nextData; // > 4 (ok)
  state = applyQuantityChange(state, 'plus', '2.00', '0.25', '1', 1000).nextData; // <= 2 (critical)
  state = applyQuantityChange(state, 'mix', '0.50', 'plano', '2', 1000).nextData; // > 1 (ok)

  const alerts = computeLowStockAlerts(state);
  assert.equal(alerts.length, 2);
  assert.equal(alerts[0].sheetId, 'plus');
  assert.equal(alerts[0].qty, 1);
  assert.equal(alerts[0].severity, 'critical');
  assert.equal(alerts[1].sheetId, 'minus');
  assert.equal(alerts[1].qty, 3);
  assert.equal(alerts[1].severity, 'warning');
});

test('computeLast30DaysSalesTrend builds 30-day contiguous series and ignores older sales', () => {
  const refMs = new Date(2026, 10, 25, 14, 0, 0).getTime(); // Nov 25, 2026
  const oneDayMs = 24 * 60 * 60 * 1000;
  const sales = [
    { t: refMs, s: 'minus' as const, r: '1.00', c: '0.25', n: 4 },
    { t: refMs - 5 * oneDayMs, s: 'plus' as const, r: '2.00', c: '0.50', n: 7 },
    { t: refMs - 5 * oneDayMs, s: 'mix' as const, r: '0.50', c: '0.25', n: 2 },
    { t: refMs - 35 * oneDayMs, s: 'minus' as const, r: '3.00', c: '0.50', n: 99 }, // outside 30 days
  ];

  const trend = computeLast30DaysSalesTrend(sales, refMs);
  assert.equal(trend.days.length, 30);
  assert.equal(trend.total30Days, 13);
  assert.equal(trend.peakDay?.total, 9);
  assert.equal(trend.peakDay?.plus, 7);
  assert.equal(trend.peakDay?.mix, 2);
  assert.equal(trend.days[29].total, 4);
  assert.equal(trend.days[29].minus, 4);
});

test('groupFinishedLensesBySheet groups by sheet and sorts prescription powers ascending', () => {
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'mix', '2.00', '0.50', '2', 1000).nextData;
  state = applyQuantityChange(state, 'mix', '2.00', '0.50', '0', 1100).nextData;
  state = applyQuantityChange(state, 'minus', '1.50', '0.75', '1', 1200).nextData;
  state = applyQuantityChange(state, 'minus', '1.50', '0.75', '0', 1300).nextData;
  state = applyQuantityChange(state, 'minus', 'plano', '0.25', '1', 1400).nextData;
  state = applyQuantityChange(state, 'minus', 'plano', '0.25', '0', 1500).nextData;

  const groups = groupFinishedLensesBySheet(state.finished, state.sheets);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].sheetId, 'minus');
  assert.equal(groups[0].items[0].r, 'plano');
  assert.equal(groups[0].items[1].r, '1.50');
  assert.equal(groups[1].sheetId, 'mix');
  assert.equal(groups[1].items[0].r, '2.00');
});

test('computeDetailedInventoryReport aggregates stocked units, low stock flags, and finished count', () => {
  let state = createInitialInventory();
  state.lowThresholds = { minus: 3, plus: 2, mix: 2 };
  state = applyQuantityChange(state, 'minus', '1.00', '0.50', '2', 1000).nextData; // low
  state = applyQuantityChange(state, 'minus', '0.50', '0.25', '7', 1000).nextData; // ok
  state = applyQuantityChange(state, 'plus', '2.00', '0.25', '1', 1000).nextData;
  state = applyQuantityChange(state, 'plus', '2.00', '0.25', '0', 1100).nextData; // finished

  const report = computeDetailedInventoryReport(state);
  assert.equal(report.totalUnits, 9);
  assert.equal(report.totalStockedPowers, 2);
  assert.equal(report.totalLowCount, 1);
  assert.equal(report.totalFinishedCount, 1);

  const minusGroup = report.groups.find((g) => g.sheetId === 'minus')!;
  assert.equal(minusGroup.items.length, 2);
  assert.equal(minusGroup.items[0].sph, '0.50');
  assert.equal(minusGroup.items[0].isLow, false);
  assert.equal(minusGroup.items[1].sph, '1.00');
  assert.equal(minusGroup.items[1].isLow, true);
});

test('parseStructuredLensBarcode parses optical codes and ignores commercial EAN-13 digits', () => {
  const state = createInitialInventory();

  assert.equal(parseStructuredLensBarcode('6221034567890', state), null);
  assert.deepEqual(parseStructuredLensBarcode('-1.25/0.50', state), {
    sheetId: 'minus',
    sph: '1.25',
    cyl: '0.50',
  });
  assert.deepEqual(parseStructuredLensBarcode('SPH +2.00 CYL 0.75', state), {
    sheetId: 'plus',
    sph: '2.00',
    cyl: '0.75',
  });
  assert.deepEqual(parseStructuredLensBarcode('Mix 0.50 / 0.25', state), {
    sheetId: 'mix',
    sph: '0.50',
    cyl: '0.25',
  });
  assert.deepEqual(parseStructuredLensBarcode('{"s":"minus","r":"plano","c":"0.50"}', state), {
    sheetId: 'minus',
    sph: 'plano',
    cyl: '0.50',
  });
});

test('linkBarcodeToLens, resolveBarcodeLookup, barcodeDocId, and backup persistence work end-to-end', () => {
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.25', '0.50', '5', 1000).nextData;

  assert.equal(normalizeBarcodeValue(' ٦٢٢١٠٣٤٥٦٧٨٩٠ '), '6221034567890');
  assert.equal(resolveBarcodeLookup(state, '6221034567890').kind, 'unlinked');
  assert.match(barcodeDocId('SPH -1.25 / 0.50'), /^[a-zA-Z0-9_-]{1,128}$/);

  const linked = linkBarcodeToLens(state, '6221034567890', 'minus', '1.25', '0.50', 2000);
  assert.equal(linked.ok, true);

  const matched = resolveBarcodeLookup(linked.nextData, '6221034567890');
  assert.equal(matched.kind, 'matched');
  if (matched.kind === 'matched') {
    assert.equal(matched.source, 'mapping');
    assert.equal(matched.sheetId, 'minus');
    assert.equal(matched.sph, '1.25');
    assert.equal(matched.cyl, '0.50');
    assert.equal(matched.qty, 5);
  }

  const restored = parseLegacyOrCurrentBackup(serializeBackup(linked.nextData));
  assert.equal(restored.barcodes['6221034567890']?.r, '1.25');
  assert.equal(restored.barcodes['6221034567890']?.c, '0.50');
});

test('formatFirebaseAuthError detects unauthorized-domain and popup errors', () => {
  const unauth = formatFirebaseAuthError(
    { code: 'auth/unauthorized-domain', message: 'Firebase: Error (auth/unauthorized-domain).' },
    'my-lenses.netlify.app',
  );
  assert.equal(unauth.isUnauthorizedDomain, true);
  assert.equal(unauth.isPopupIssue, false);
  assert.equal(unauth.domain, 'my-lenses.netlify.app');
  assert.ok(unauth.message.includes('my-lenses.netlify.app'));

  const blocked = formatFirebaseAuthError(new Error('Firebase: Error (auth/popup-blocked).'));
  assert.equal(blocked.isUnauthorizedDomain, false);
  assert.equal(blocked.isPopupIssue, true);
  assert.equal(blocked.code, 'auth/popup-blocked');

  const closedByUser = formatFirebaseAuthError(
    new Error('Firebase: Error (auth/popup-closed-by-user).'),
  );
  assert.equal(closedByUser.isUnauthorizedDomain, false);
  assert.equal(closedByUser.isPopupIssue, true);
  assert.equal(closedByUser.code, 'auth/popup-closed-by-user');
});

test('shouldFlagRedirectSessionLost detects silent redirect session loss accurately', () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldFlagRedirectSessionLost(String(now - 10_000), false, now), true);
  assert.equal(shouldFlagRedirectSessionLost(String(now - 10_000), true, now), false);
  assert.equal(shouldFlagRedirectSessionLost(null, false, now), false);
  assert.equal(shouldFlagRedirectSessionLost(String(now - 10 * 60_000), false, now), false);

  const err = buildRedirectBlockedAuthError('lenses.netlify.app');
  assert.equal(err.isRedirectStorageBlocked, true);
  assert.equal(err.isPopupIssue, true);
  assert.equal(err.domain, 'lenses.netlify.app');
});

test('pending offline sync state round-trips and detects offline/network errors', () => {
  const serialized = serializePendingSyncState({
    pending: true,
    uid: 'user-123',
    updatedAt: 123456,
    changesCount: 4,
  });
  const parsed = parsePendingSyncState(serialized);
  assert.equal(parsed.pending, true);
  assert.equal(parsed.uid, 'user-123');
  assert.equal(parsed.changesCount, 4);

  const fallback = parsePendingSyncState('{broken');
  assert.equal(fallback.pending, false);
  assert.equal(fallback.changesCount, 0);

  assert.equal(
    isOfflineOrNetworkError(new Error('Failed to get document because the client is offline.')),
    true,
  );
  assert.equal(isOfflineOrNetworkError({ code: 'unavailable' }), true);
  assert.equal(isOfflineOrNetworkError(new Error('Missing or insufficient permissions')), false);
});

test('custom user pages (-b.n) support creation, rename, search, QR, thresholds, backup, and deletion', () => {
  let state = createInitialInventory();
  const added = addCustomSheet(state, { name: '-b.n', template: 'standard', lowThreshold: 5 }, 1000);
  assert.equal(added.ok, true);
  assert.ok(added.newSheetId);
  const customId = added.newSheetId!;
  state = added.nextData;

  assert.equal(state.sheets[customId].name, '-b.n');
  assert.equal(state.lowThresholds[customId], 5);
  assert.equal(getOrderedSheetIds(state).includes(customId), true);

  // Duplicate name blocked
  const dup = addCustomSheet(state, { name: ' -B.N ' });
  assert.equal(dup.ok, false);

  // Quantity mutation & search on custom sheet
  state = applyQuantityChange(state, customId, '1.25', '0.50', '3', 2000).nextData;
  const searchRes = searchLenses(state, '1.25', '0.50', customId);
  assert.equal(searchRes.length, 1);
  assert.equal(searchRes[0].sheetId, customId);
  assert.equal(searchRes[0].qty, 3);

  // Low stock alert triggered because threshold is 5
  const alerts = computeLowStockAlerts(state);
  assert.equal(alerts.some((a) => a.sheetId === customId && a.qty === 3), true);

  // QR generation + parsing for custom sheet (JSON, URL query, and custom sheet name text)
  const qrPayload = buildLensQRPayload(customId, '1.25', '0.50');
  const qrLookup = resolveBarcodeLookup(state, qrPayload);
  assert.equal(qrLookup.kind, 'matched');
  if (qrLookup.kind === 'matched') {
    assert.equal(qrLookup.sheetId, customId);
    assert.equal(qrLookup.qty, 3);
  }

  assert.deepEqual(
    parseStructuredLensBarcode('https://lenses.app/item?sheet=-b.n&sph=1.25&cyl=0.50', state),
    { sheetId: customId, sph: '1.25', cyl: '0.50' },
  );
  assert.deepEqual(parseStructuredLensBarcode('-b.n 1.25 / 0.50', state), {
    sheetId: customId,
    sph: '1.25',
    cyl: '0.50',
  });

  // Backup round-trip preserves custom sheet
  const restored = parseLegacyOrCurrentBackup(serializeBackup(state));
  assert.equal(restored.sheets[customId]?.name, '-b.n');
  assert.equal(restored.sheets[customId]?.q['1.25|0.50'], 3);
  assert.equal(restored.lowThresholds[customId], 5);

  // Rename custom sheet
  const renamed = renameSheet(state, customId, '-b.n coated');
  assert.equal(renamed.ok, true);
  assert.equal(renamed.nextData.sheets[customId].name, '-b.n coated');

  // Delete custom sheet cleans up cleanly
  const deleted = deleteCustomSheet(renamed.nextData, customId);
  assert.equal(deleted.ok, true);
  assert.equal(deleted.nextData.sheets[customId], undefined);
  assert.equal(getOrderedSheetIds(deleted.nextData).includes(customId), false);
});

