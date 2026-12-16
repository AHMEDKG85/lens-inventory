import type {
  DetailedInventoryReport,
  FinishedLens,
  FinishedPrintGroup,
  InventoryData,
  LensSheet,
  LowStockAlertItem,
  SheetId,
  SheetInventoryReportGroup,
  StockedLensPrintItem,
} from '../../types/inventory';
import { DEFAULT_SHEET_THRESHOLD, powerOrder } from './constants';
import { getOrderedSheetIds, sanitizeLowThresholds } from './sheets';
import { computeLast30DaysSalesByLens, estimateCoverageDays } from './stats';

export interface PurchaseOrderRow {
  key: string;
  sheetId: SheetId;
  sheetName: string;
  sph: string;
  cyl: string;
  currentQty: number;
  threshold: number;
  suggestedQty: number;
  coverageDays: number | null;
  source: 'low' | 'finished';
}

export function computeLowStockAlerts(
  data: InventoryData,
  referenceNowMs = Date.now(),
): LowStockAlertItem[] {
  const orderedIds = getOrderedSheetIds(data);
  const thresholds = sanitizeLowThresholds(data.lowThresholds, orderedIds);
  const sales30d = computeLast30DaysSalesByLens(data.sales, referenceNowMs);
  const alerts: LowStockAlertItem[] = [];

  for (const sheetId of orderedIds) {
    const sheet = data.sheets[sheetId];
    if (!sheet) continue;
    const threshold = thresholds[sheetId] ?? DEFAULT_SHEET_THRESHOLD;
    for (const [key, rawQty] of Object.entries(sheet.q)) {
      const qty = Math.floor(Number(rawQty) || 0);
      if (qty > 0 && qty <= threshold) {
        const [sph, cyl] = key.split('|');
        if (!sph || !cyl) continue;
        const sold30d = sales30d.get(`${sheetId}|${sph}|${cyl}`) ?? 0;
        alerts.push({
          sheetId,
          sph,
          cyl,
          qty,
          threshold,
          severity: qty === 1 ? 'critical' : 'warning',
          coverageDays: estimateCoverageDays(qty, sold30d),
        });
      }
    }
  }

  alerts.sort((a, b) => {
    if (a.qty !== b.qty) return a.qty - b.qty;
    const deficitDiff = b.threshold - b.qty - (a.threshold - a.qty);
    if (deficitDiff !== 0) return deficitDiff;
    const sheetOrder = orderedIds.indexOf(a.sheetId) - orderedIds.indexOf(b.sheetId);
    if (sheetOrder !== 0) return sheetOrder;
    const sphDiff = powerOrder(a.sph) - powerOrder(b.sph);
    if (sphDiff !== 0) return sphDiff;
    return powerOrder(a.cyl) - powerOrder(b.cyl);
  });

  return alerts;
}

export function buildPurchaseOrderRows(
  data: InventoryData,
  lowAlerts: LowStockAlertItem[],
  includeFinished = true,
): PurchaseOrderRow[] {
  const orderedIds = getOrderedSheetIds(data);
  const thresholds = sanitizeLowThresholds(data.lowThresholds, orderedIds);
  const rows: PurchaseOrderRow[] = [];
  const seen = new Set<string>();

  if (includeFinished) {
    for (const fin of data.finished) {
      const sheet = data.sheets[fin.s];
      if (!sheet) continue;
      const currentQty = Math.floor(Number(sheet.q[`${fin.r}|${fin.c}`]) || 0);
      if (currentQty > 0) continue;
      const key = `${fin.s}|${fin.r}|${fin.c}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const threshold = thresholds[fin.s] ?? DEFAULT_SHEET_THRESHOLD;
      rows.push({
        key,
        sheetId: fin.s,
        sheetName: sheet.name || fin.s,
        sph: fin.r,
        cyl: fin.c,
        currentQty: 0,
        threshold,
        suggestedQty: Math.max(1, threshold),
        coverageDays: 0,
        source: 'finished',
      });
    }
  }

  for (const alert of lowAlerts) {
    const key = `${alert.sheetId}|${alert.sph}|${alert.cyl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      key,
      sheetId: alert.sheetId,
      sheetName: data.sheets[alert.sheetId]?.name || alert.sheetId,
      sph: alert.sph,
      cyl: alert.cyl,
      currentQty: alert.qty,
      threshold: alert.threshold,
      suggestedQty: Math.max(1, alert.threshold - alert.qty),
      coverageDays: alert.coverageDays ?? null,
      source: 'low',
    });
  }

  rows.sort((a, b) => {
    const sheetDiff = orderedIds.indexOf(a.sheetId) - orderedIds.indexOf(b.sheetId);
    if (sheetDiff !== 0) return sheetDiff;
    const sphDiff = powerOrder(a.sph) - powerOrder(b.sph);
    if (sphDiff !== 0) return sphDiff;
    return powerOrder(a.cyl) - powerOrder(b.cyl);
  });

  return rows;
}

export function formatPurchaseOrderWhatsappText(
  rows: Array<Pick<PurchaseOrderRow, 'sheetName' | 'sph' | 'cyl' | 'suggestedQty' | 'currentQty'>>,
  dateStr = new Date().toLocaleDateString('ar-EG'),
): string {
  if (rows.length === 0) return '';
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (row.suggestedQty <= 0) continue;
    const list = groups.get(row.sheetName) || [];
    list.push(row);
    groups.set(row.sheetName, list);
  }
  if (groups.size === 0) return '';

  const lines: string[] = [`طلب شراء عدسات (${dateStr})`, ''];
  let totalPieces = 0;

  for (const [sheetName, items] of groups.entries()) {
    lines.push(`*${sheetName}*`);
    for (const item of items) {
      totalPieces += item.suggestedQty;
      const stockNote = item.currentQty === 0 ? 'خلصانة' : `متبقي ${item.currentQty}`;
      lines.push(`• SPH ${item.sph} / CYL ${item.cyl} ← مطلوب: ${item.suggestedQty} (${stockNote})`);
    }
    lines.push('');
  }

  lines.push(`إجمالي القطع المطلوبة: ${totalPieces}`);
  return lines.join('\n').trim();
}

export function groupFinishedLensesBySheet(
  finished: FinishedLens[],
  sheets: Record<SheetId, LensSheet>,
  sheetOrder?: SheetId[],
): FinishedPrintGroup[] {
  const orderedIds = getOrderedSheetIds({ sheets, sheetOrder });
  const groups: FinishedPrintGroup[] = [];

  for (const sheetId of orderedIds) {
    const items = finished
      .filter((item) => item.s === sheetId)
      .slice()
      .sort((a, b) => {
        const sphDiff = powerOrder(a.r) - powerOrder(b.r);
        if (sphDiff !== 0) return sphDiff;
        return powerOrder(a.c) - powerOrder(b.c);
      });

    if (items.length > 0) {
      groups.push({
        sheetId,
        sheetName: sheets[sheetId]?.name || sheetId,
        items,
      });
    }
  }

  return groups;
}

export function computeDetailedInventoryReport(data: InventoryData): DetailedInventoryReport {
  const orderedIds = getOrderedSheetIds(data);
  const thresholds = sanitizeLowThresholds(data.lowThresholds, orderedIds);
  const groups: SheetInventoryReportGroup[] = [];
  let totalUnits = 0;
  let totalStockedPowers = 0;
  let totalLowCount = 0;

  for (const sheetId of orderedIds) {
    const sheet = data.sheets[sheetId];
    if (!sheet) continue;
    const threshold = thresholds[sheetId] ?? DEFAULT_SHEET_THRESHOLD;
    const items: StockedLensPrintItem[] = [];
    let sheetUnits = 0;
    let sheetLowCount = 0;

    for (const [key, rawQty] of Object.entries(sheet.q)) {
      const qty = Math.floor(Number(rawQty) || 0);
      if (qty <= 0) continue;
      const [sph, cyl] = key.split('|');
      if (!sph || !cyl) continue;
      const isLow = qty <= threshold;
      sheetUnits += qty;
      if (isLow) sheetLowCount += 1;
      items.push({ sheetId, sph, cyl, qty, threshold, isLow });
    }

    items.sort((a, b) => {
      const sphDiff = powerOrder(a.sph) - powerOrder(b.sph);
      if (sphDiff !== 0) return sphDiff;
      return powerOrder(a.cyl) - powerOrder(b.cyl);
    });

    totalUnits += sheetUnits;
    totalStockedPowers += items.length;
    totalLowCount += sheetLowCount;

    groups.push({
      sheetId,
      sheetName: sheet.name || sheetId,
      threshold,
      totalUnits: sheetUnits,
      stockedCount: items.length,
      lowCount: sheetLowCount,
      items,
    });
  }

  return {
    groups,
    totalUnits,
    totalStockedPowers,
    totalLowCount,
    totalFinishedCount: data.finished.length,
  };
}

export function computeSheetSummary(
  sheet: LensSheet,
  lowThreshold = DEFAULT_SHEET_THRESHOLD,
): {
  totalUnits: number;
  stockedPowers: number;
  lowStockPowers: number;
} {
  let totalUnits = 0;
  let stockedPowers = 0;
  let lowStockPowers = 0;
  for (const qty of Object.values(sheet.q)) {
    if (qty > 0) {
      totalUnits += qty;
      stockedPowers += 1;
      if (qty <= lowThreshold) lowStockPowers += 1;
    }
  }
  return { totalUnits, stockedPowers, lowStockPowers };
}
