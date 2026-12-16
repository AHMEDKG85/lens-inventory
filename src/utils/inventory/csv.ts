import type { InventoryData, MovementKind } from '../../types/inventory';
import { DEFAULT_SHEET_THRESHOLD, getMovementKind, powerOrder, toLocalYearMonth } from './constants';
import type { PurchaseOrderRow } from './reports';
import { getOrderedSheetIds, sanitizeLowThresholds } from './sheets';

const UTF8_BOM = '\uFEFF';

const KIND_LABELS: Record<MovementKind, string> = {
  sale: 'بيع',
  correction: 'تصحيح',
  damaged: 'تلف',
  return: 'مرتجع',
  receive: 'استلام',
};

export function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Prevent CSV formula injection on Excel while allowing signed numeric values
  const safe =
    /^[=+\-@\t\r]/.test(raw) && !/^[+-]?\d+(\.\d+)?$/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function toCsvDocument(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return `${UTF8_BOM}${lines.join('\r\n')}`;
}

export function buildStockCsv(data: InventoryData): string {
  const orderedIds = getOrderedSheetIds(data);
  const thresholds = sanitizeLowThresholds(data.lowThresholds, orderedIds);
  const rows: Array<Array<string | number>> = [];

  for (const sheetId of orderedIds) {
    const sheet = data.sheets[sheetId];
    if (!sheet) continue;
    const threshold = thresholds[sheetId] ?? DEFAULT_SHEET_THRESHOLD;
    const entries: Array<{ sph: string; cyl: string; qty: number }> = [];

    for (const [key, rawQty] of Object.entries(sheet.q)) {
      const qty = Math.floor(Number(rawQty) || 0);
      if (qty <= 0) continue;
      const [sph, cyl] = key.split('|');
      if (!sph || !cyl) continue;
      entries.push({ sph, cyl, qty });
    }

    entries.sort((a, b) => {
      const sphDiff = powerOrder(a.sph) - powerOrder(b.sph);
      return sphDiff !== 0 ? sphDiff : powerOrder(a.cyl) - powerOrder(b.cyl);
    });

    for (const item of entries) {
      rows.push([
        sheet.name || sheetId,
        item.sph,
        item.cyl,
        item.qty,
        threshold,
        item.qty <= threshold ? 'منخفض' : 'متوفر',
      ]);
    }
  }

  return toCsvDocument(
    ['الصفحة', 'SPH', 'CYL', 'الكمية', 'الحد الأدنى', 'الحالة'],
    rows,
  );
}

export function buildSalesCsv(
  data: InventoryData,
  options?: { yearMonth?: string; days?: number; referenceNowMs?: number },
): string {
  const refNow = options?.referenceNowMs ?? Date.now();
  const cutoffMs =
    typeof options?.days === 'number' && options.days > 0
      ? refNow - options.days * 24 * 60 * 60 * 1000
      : null;

  const filtered = data.sales
    .filter((sale) => {
      if (options?.yearMonth && toLocalYearMonth(sale.t) !== options.yearMonth) return false;
      if (cutoffMs !== null && sale.t < cutoffMs) return false;
      return true;
    })
    .slice()
    .sort((a, b) => b.t - a.t);

  const rows = filtered.map((sale) => {
    const kind = getMovementKind(sale);
    const sheetName = data.sheets[sale.s]?.name || sale.s;
    const dateStr = new Date(sale.t).toISOString().replace('T', ' ').slice(0, 19);
    return [dateStr, sheetName, sale.r, sale.c, sale.n, KIND_LABELS[kind]];
  });

  return toCsvDocument(['التاريخ', 'الصفحة', 'SPH', 'CYL', 'الكمية', 'نوع الحركة'], rows);
}

export function buildFinishedCsv(data: InventoryData): string {
  const orderedIds = getOrderedSheetIds(data);
  const sorted = data.finished.slice().sort((a, b) => {
    const sheetDiff = orderedIds.indexOf(a.s) - orderedIds.indexOf(b.s);
    if (sheetDiff !== 0) return sheetDiff;
    const sphDiff = powerOrder(a.r) - powerOrder(b.r);
    return sphDiff !== 0 ? sphDiff : powerOrder(a.c) - powerOrder(b.c);
  });

  const rows = sorted.map((item) => [
    data.sheets[item.s]?.name || item.s,
    item.r,
    item.c,
    new Date(item.t).toISOString().slice(0, 10),
  ]);

  return toCsvDocument(['الصفحة', 'SPH', 'CYL', 'تاريخ الخلاص'], rows);
}

export function buildPurchaseOrderCsv(rowsData: PurchaseOrderRow[]): string {
  const rows = rowsData
    .filter((row) => row.suggestedQty > 0)
    .map((row) => [
      row.sheetName,
      row.sph,
      row.cyl,
      row.currentQty,
      row.threshold,
      row.suggestedQty,
      row.coverageDays === null ? '—' : row.coverageDays,
    ]);

  return toCsvDocument(
    ['الصفحة', 'SPH', 'CYL', 'المخزون الحالي', 'الحد الأدنى', 'الكمية المطلوبة', 'أيام التغطية'],
    rows,
  );
}

export function downloadCsvFile(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
