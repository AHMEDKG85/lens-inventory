import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addAxisValue,
  addCustomSheet,
  applyQuantityChange,
  applyStockDelta,
  barcodeDocId,
  buildFinishedCsv,
  buildLensQRPayload,
  buildPurchaseOrderCsv,
  buildPurchaseOrderRows,
  buildRedirectBlockedAuthError,
  buildSalesCsv,
  buildStockCsv,
  computeAuditVariances,
  computeDetailedInventoryReport,
  computeLast30DaysSalesTrend,
  computeLowStockAlerts,
  computeMonthlyStats,
  computeMonthlySummariesFromSales,
  createAuditSession,
  createInitialInventory,
  deleteCustomSheet,
  escapeCsvCell,
  finalizeAndApplyAudit,
  finishedDocId,
  formatFirebaseAuthError,
  formatPurchaseOrderWhatsappText,
  getLensQrCatalogItems,
  getOrderedSheetIds,
  groupFinishedLensesBySheet,
  hasMeaningfulLocalInventory,
  isOfflineOrNetworkError,
  linkBarcodeToLens,
  markLensArrived,
  MAX_QUANTITIES_PER_SHEET,
  mergeLocalAndCloudInventory,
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
  setAuditCellCount,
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

test('computeMonthlyStats aggregates sales and detects slow-moving stocked lenses accurately', () => {
  const dayMs = 24 * 60 * 60 * 1000;
  const refNow = new Date('2026-11-25T12:00:00Z').getTime();
  let state = createInitialInventory();
  // Active recent sale in Nov 2026
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '10', refNow - 5 * dayMs).nextData;
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '4', refNow - 2 * dayMs).nextData; // sold 6, still has qty=4
  // Stocked with old sale (> 60 days ago) -> slow moving
  state = applyQuantityChange(state, 'plus', '2.00', '0.50', '5', refNow - 80 * dayMs).nextData;
  state = applyQuantityChange(state, 'plus', '2.00', '0.50', '3', refNow - 70 * dayMs).nextData; // sold 2 in Sep, qty=3
  // Stocked with never any sale -> slow moving (highest priority)
  state = applyQuantityChange(state, 'plus', '3.00', '0.25', '8', refNow - 10 * dayMs).nextData;
  state = applyQuantityChange(state, 'mix', '0.50', 'plano', '12', refNow - 10 * dayMs).nextData;

  const stats = computeMonthlyStats(state, '2026-11', 60, refNow);
  assert.equal(stats.totalSoldUnits, 6);
  assert.equal(stats.distinctSoldCount, 1);
  assert.equal(stats.fastMoving[0].sph, '1.00');
  assert.equal(stats.fastMoving[0].sold, 6);

  // Slow moving excludes recently sold (minus 1.00/0.25), puts never-sold first (sorted by qty desc), then old sale
  assert.equal(stats.slowMoving.length, 3);
  assert.deepEqual(
    stats.slowMoving.map((item) => [item.sheetId, item.sph, item.qty, item.lastSaleAt]),
    [
      ['mix', '0.50', 12, null],
      ['plus', '3.00', 8, null],
      ['plus', '2.00', 3, refNow - 70 * dayMs],
    ],
  );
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


test('QR catalog includes stocked measurements from minus, plus, mix, and custom sheets with SPH rows and CYL columns', () => {
  const data = createInitialInventory();
  data.sheets.minus.q['1.00|0.50'] = 3;
  data.sheets.plus.q['2.00|0.75'] = 4;
  data.sheets.mix.q['1.25|0.25'] = 5;
  const custom = addCustomSheet(data, { name: 'Special', template: 'minimal', lowThreshold: 2 });
  assert.equal(custom.ok, true);
  if (!custom.ok || !custom.newSheetId) return;
  custom.nextData.sheets[custom.newSheetId].q['plano|plano'] = 1;
  custom.nextData.sheets.minus.q['3.00|1.00'] = 0;

  const catalog = getLensQrCatalogItems(custom.nextData);
  assert.deepEqual(catalog.map((item) => [item.sheetId, item.sph, item.cyl, item.qty]), [
    ['minus', '1.00', '0.50', 3],
    ['plus', '2.00', '0.75', 4],
    ['mix', '1.25', '0.25', 5],
    [custom.newSheetId, 'plano', 'plano', 1],
  ]);
  assert.equal(catalog[0].key, 'minus::1.00::0.50');

  // QR keeps the canonical keys without mutable qty while staying backward-compatible with old QRs containing qty.
  const payload = JSON.parse(buildLensQRPayload('plus', '2.00', '0.75', '(+) B-N'));
  assert.deepEqual(
    { sheet: payload.s, sph: payload.r, cyl: payload.c, name: payload.name, hasQty: 'qty' in payload, axes: payload.axes },
    { sheet: 'plus', sph: '2.00', cyl: '0.75', name: '(+) B-N', hasQty: false, axes: { rows: 'SPH', columns: 'CYL' } },
  );
  assert.deepEqual(
    parseStructuredLensBarcode('{"s":"plus","r":"2.00","c":"0.75","qty":99}', custom.nextData),
    { sheetId: 'plus', sph: '2.00', cyl: '0.75' },
  );
});

test('applyQuantityChange rejects non-integer/negative/alpha inputs without mutating state', () => {
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '5', 1000).nextData;

  for (const invalid of ['abc', '1.5', '-3', '١.٥', '1e2']) {
    const res = applyQuantityChange(state, 'minus', '1.00', '0.25', invalid, 2000);
    assert.equal(res.changed, false);
    assert.ok(res.error && res.error.length > 0);
    assert.equal(res.nextData.sheets.minus.q['1.00|0.25'], 5);
    assert.equal(res.nextData.finished.length, 0);
    assert.equal(res.nextData.sales.length, 0);
  }

  // Arabic integer digits are accepted
  const arabicRes = applyQuantityChange(state, 'minus', '1.00', '0.25', '٣', 3000);
  assert.equal(arabicRes.changed, true);
  assert.equal(arabicRes.nextData.sheets.minus.q['1.00|0.25'], 3);
  assert.ok(arabicRes.saleAdded?.id);
});

test('applyQuantityChange enforces 2500 stocked cells limit per sheet', () => {
  const state = createInitialInventory();
  for (let i = 0; i < MAX_QUANTITIES_PER_SHEET; i += 1) {
    state.sheets.minus.q[`r${i}|0.25`] = 1;
  }
  const blocked = applyQuantityChange(state, 'minus', '1.00', '0.25', '2', 1000);
  assert.equal(blocked.changed, false);
  assert.ok(blocked.error?.includes('2500'));
});

test('movement kinds differentiate sales, corrections, damaged, receives, returns, and legacy backups', () => {
  const now = new Date('2026-11-20T12:00:00Z').getTime();
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '10', now).nextData;

  // Sale (-3)
  const saleStep = applyQuantityChange(state, 'minus', '1.00', '0.25', '7', now + 1000, {
    movementKind: 'sale',
  });
  assert.equal(saleStep.saleAdded?.kind, 'sale');
  assert.ok(saleStep.saleAdded?.id);
  state = saleStep.nextData;

  // Correction (-2) -> ignored in sales stats
  const corrStep = applyQuantityChange(state, 'minus', '1.00', '0.25', '5', now + 2000, {
    movementKind: 'correction',
  });
  assert.equal(corrStep.saleAdded?.kind, 'correction');
  state = corrStep.nextData;

  // Damaged (-1) -> ignored in sales stats
  const dmgStep = applyQuantityChange(state, 'minus', '1.00', '0.25', '4', now + 3000, {
    movementKind: 'damaged',
  });
  assert.equal(dmgStep.saleAdded?.kind, 'damaged');
  state = dmgStep.nextData;

  // Receive (+6) -> stock goes 4 -> 10, ignored in sales stats
  const recvStep = applyStockDelta(state, 'minus', '1.00', '0.25', '٦', 'receive', now + 4000);
  assert.equal(recvStep.changed, true);
  assert.equal(recvStep.nextData.sheets.minus.q['1.00|0.25'], 10);
  assert.equal(recvStep.saleAdded?.kind, 'receive');
  state = recvStep.nextData;

  // Return (+1) -> stock goes 10 -> 11, subtracts 1 from net sold (3 - 1 = 2)
  const retStep = applyStockDelta(state, 'minus', '1.00', '0.25', 1, 'return', now + 5000);
  assert.equal(retStep.nextData.sheets.minus.q['1.00|0.25'], 11);
  assert.equal(retStep.saleAdded?.kind, 'return');
  state = retStep.nextData;

  const stats = computeMonthlyStats(state, '2026-11', 60, now + 6000);
  assert.equal(stats.totalSoldUnits, 2);
  const trend = computeLast30DaysSalesTrend(state.sales, now + 6000);
  assert.equal(trend.total30Days, 2);

  // Legacy backup without kind defaults to 'sale' and receives an id
  const legacyRestored = parseLegacyOrCurrentBackup(
    JSON.stringify({
      sheets: state.sheets,
      sales: [{ t: now, s: 'minus', r: '1.00', c: '0.25', n: 4 }],
    }),
  );
  assert.equal(legacyRestored.sales[0].kind, 'sale');
  assert.ok(legacyRestored.sales[0].id);
});

test('hasMeaningfulLocalInventory distinguishes empty default state from populated data', () => {
  const empty = createInitialInventory();
  assert.equal(hasMeaningfulLocalInventory(empty), false);

  const withQty = applyQuantityChange(empty, 'minus', '1.00', '0.25', '2', 1000).nextData;
  assert.equal(hasMeaningfulLocalInventory(withQty), true);

  const withCustomSheet = addCustomSheet(empty, { name: 'Custom' }, 1000).nextData;
  assert.equal(hasMeaningfulLocalInventory(withCustomSheet), true);
});

test('mergeLocalAndCloudInventory keeps cloud stock while unioning sales, finished, barcodes, and custom sheets', () => {
  let cloud = createInitialInventory();
  cloud = applyQuantityChange(cloud, 'minus', '1.00', '0.25', '10', 1000).nextData;
  cloud = applyQuantityChange(cloud, 'minus', '1.00', '0.25', '7', 2000).nextData; // cloud sale 3
  cloud = linkBarcodeToLens(cloud, '111', 'minus', '1.00', '0.25', 2500).nextData;

  let local = createInitialInventory();
  local = applyQuantityChange(local, 'minus', '1.00', '0.25', '99', 1500).nextData; // collides on qty -> cloud wins (7)
  local = applyQuantityChange(local, 'plus', '2.00', '0.50', '1', 2100).nextData;
  local = applyQuantityChange(local, 'plus', '2.00', '0.50', '0', 2200).nextData; // finished + sale
  local = linkBarcodeToLens(local, '222', 'plus', '2.00', '0.50', 2600).nextData;
  const customAdded = addCustomSheet(local, { name: 'LocalOnly', template: 'minimal' }, 2700);
  assert.equal(customAdded.ok, true);
  local = customAdded.nextData;
  const customId = customAdded.newSheetId!;
  local = applyQuantityChange(local, customId, 'plano', 'plano', '4', 2800).nextData;

  // Include a shared sale object in local to ensure no duplication
  local.sales = [...local.sales, cloud.sales[0]];

  const merged = mergeLocalAndCloudInventory(local, cloud, 3000);
  // Cloud wins existing cell quantities
  assert.equal(merged.sheets.minus.q['1.00|0.25'], 7);
  // Local custom sheet and its quantities preserved
  assert.equal(merged.sheets[customId]?.q['plano|plano'], 4);
  // Sales unioned without duplicate of shared sale id
  const ids = merged.sales.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 2);
  // Finished & barcodes unioned
  assert.equal(merged.finished.length, 1);
  assert.ok(merged.barcodes['111']);
  assert.ok(merged.barcodes['222']);
});

test('computeMonthlySummariesFromSales archives old months and computeMonthlyStats falls back to summary', () => {
  const augMs = new Date('2026-08-12T10:00:00Z').getTime();
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '10', augMs).nextData;
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '6', augMs + 1000).nextData; // sold 4
  state = applyStockDelta(state, 'minus', '1.00', '0.25', 1, 'return', augMs + 2000).nextData; // net 3

  const summaries = computeMonthlySummariesFromSales(state.sales, undefined, augMs + 5000);
  assert.equal(summaries['2026-08']?.totalSoldUnits, 3);
  assert.equal(summaries['2026-08']?.returnUnits, 1);
  assert.equal(summaries['2026-08']?.bySheet.minus, 3);

  // Even when live sales array only holds recent 90 days (aug sales omitted), stats fall back to summary
  const archivedState = {
    ...state,
    sales: [],
    monthlySummaries: summaries,
  };
  const augStats = computeMonthlyStats(archivedState, '2026-08');
  assert.equal(augStats.fromSummary, true);
  assert.equal(augStats.totalSoldUnits, 3);
  assert.equal(augStats.distinctSoldCount, 1);
});

test('removeAxisValue returns removedCellKeys for FieldPath deleteField sync', () => {
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '2', 1000).nextData;
  state = applyQuantityChange(state, 'minus', '1.00', '0.50', '5', 1000).nextData;
  const removed = removeAxisValue(state, 'minus', 'row', '1.00');
  assert.equal(removed.ok, true);
  assert.deepEqual([...(removed.removedCellKeys || [])].sort(), ['1.00|0.25', '1.00|0.50']);
});

test('coverageDays and Purchase Order builder compute expected depletion and WhatsApp text', () => {
  const now = new Date('2026-11-20T12:00:00Z').getTime();
  let state = createInitialInventory();
  state.lowThresholds.minus = 5;
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '32', now - 10 * 86400000).nextData;
  // Sold 30 units over last 30 days -> 1/day -> remaining qty 2 has ~2 coverage days
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '2', now - 1 * 86400000).nextData;
  // Finished item
  state = applyQuantityChange(state, 'minus', '2.00', '0.50', '1', now - 2 * 86400000).nextData;
  state = applyQuantityChange(state, 'minus', '2.00', '0.50', '0', now - 1 * 86400000).nextData;

  const alerts = computeLowStockAlerts(state, now);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].coverageDays, 2);

  const stats = computeMonthlyStats(state, '2026-11', 60, now);
  assert.equal(stats.fastMoving[0].coverageDays, 2);

  const poRows = buildPurchaseOrderRows(state, alerts, true);
  assert.equal(poRows.length, 2);
  // 1.00|0.25 threshold 5 - qty 2 = 3; 2.00|0.50 finished -> threshold 5
  const lowRow = poRows.find((r) => r.sph === '1.00');
  const finRow = poRows.find((r) => r.sph === '2.00');
  assert.equal(lowRow?.suggestedQty, 3);
  assert.equal(finRow?.suggestedQty, 5);

  const whatsapp = formatPurchaseOrderWhatsappText(poRows, '2026-11-20');
  assert.ok(whatsapp.includes('SPH 1.00 / CYL 0.25'));
  assert.ok(whatsapp.includes('إجمالي القطع المطلوبة: 8'));
});

test('CSV exports emit UTF-8 BOM, escape quotes/formulas safely, and serialize all views', () => {
  const now = new Date('2026-11-20T12:00:00Z').getTime();
  let state = createInitialInventory();
  state.sheets.minus.name = '=CMD()';
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '5', now).nextData;
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '3', now + 1000).nextData;
  state = applyQuantityChange(state, 'plus', '2.00', '0.50', '1', now).nextData;
  state = applyQuantityChange(state, 'plus', '2.00', '0.50', '0', now + 2000).nextData;

  assert.equal(escapeCsvCell('=1+1'), "'=1+1");
  assert.equal(escapeCsvCell('-1.25'), '-1.25');

  const stockCsv = buildStockCsv(state);
  assert.equal(stockCsv.startsWith('\uFEFF'), true);
  assert.ok(stockCsv.includes("'=CMD()"));
  assert.ok(stockCsv.includes('1.00,0.25,3'));

  const salesCsv = buildSalesCsv(state, { yearMonth: '2026-11' });
  assert.equal(salesCsv.startsWith('\uFEFF'), true);
  assert.ok(salesCsv.includes('بيع'));

  const finishedCsv = buildFinishedCsv(state);
  assert.equal(finishedCsv.startsWith('\uFEFF'), true);
  assert.ok(finishedCsv.includes('2.00,0.50'));

  const poCsv = buildPurchaseOrderCsv(buildPurchaseOrderRows(state, computeLowStockAlerts(state, now), true));
  assert.equal(poCsv.startsWith('\uFEFF'), true);
  assert.ok(poCsv.includes('الكمية المطلوبة'));
});

test('audit sessions track counts, compute variances, apply corrections without inflating sales, and roundtrip backup', () => {
  const now = new Date('2026-11-20T12:00:00Z').getTime();
  let state = createInitialInventory();
  state = applyQuantityChange(state, 'minus', '1.00', '0.25', '5', now).nextData;
  state = applyQuantityChange(state, 'minus', '1.25', '0.50', '2', now).nextData;

  const started = createAuditSession(state, 'minus', now + 1000);
  assert.equal(started.ok, true);
  assert.ok(started.session);
  const auditId = started.session!.id;
  state = started.nextData;

  // Reject invalid non-integer count
  const badCount = setAuditCellCount(state, auditId, '1.00', '0.25', 'abc', now + 2000);
  assert.equal(badCount.ok, false);

  // Set physical counts: 1.00|0.25 -> 3 (shortage -2), 1.25|0.50 -> 2 (matched), 1.50|0.25 -> 4 (surplus +4)
  state = setAuditCellCount(state, auditId, '1.00', '0.25', '٣', now + 2000).nextData;
  state = setAuditCellCount(state, auditId, '1.25', '0.50', '2', now + 3000).nextData;
  state = setAuditCellCount(state, auditId, '1.50', '0.25', '4', now + 4000).nextData;

  const activeAudit = state.audits![0];
  const variances = computeAuditVariances(state, activeAudit);
  assert.equal(variances.countedCount, 3);
  assert.equal(variances.matchedCount, 1);
  assert.equal(variances.shortageCount, 1);
  assert.equal(variances.surplusCount, 1);
  assert.equal(variances.variancesCount, 2);

  // Finalize & apply variances as correction
  const finalized = finalizeAndApplyAudit(state, auditId, true, now + 5000);
  assert.equal(finalized.ok, true);
  assert.equal(finalized.session?.status, 'completed');
  assert.equal(finalized.session?.appliedToStock, true);
  assert.equal(finalized.appliedOutcomes.length, 2);
  state = finalized.nextData;

  assert.equal(state.sheets.minus.q['1.00|0.25'], 3);
  assert.equal(state.sheets.minus.q['1.25|0.50'], 2);
  assert.equal(state.sheets.minus.q['1.50|0.25'], 4);

  // Corrections from audit must NOT count as sales
  const stats = computeMonthlyStats(state, '2026-11', 60, now + 6000);
  assert.equal(stats.totalSoldUnits, 0);

  // Backup roundtrip preserves completed audit sessions
  const restored = parseLegacyOrCurrentBackup(serializeBackup(state));
  assert.equal(restored.audits?.length, 1);
  assert.equal(restored.audits?.[0].status, 'completed');
  assert.equal(restored.audits?.[0].appliedToStock, true);
});

