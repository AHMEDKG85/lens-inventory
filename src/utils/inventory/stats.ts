import type {
  DailySalesPoint,
  InventoryData,
  MonthlyFastItem,
  MonthlySlowItem,
  MonthlyStatsResult,
  MonthlySummary,
  SaleRecord,
  SalesTrend30DaysResult,
  SheetId,
} from '../../types/inventory';
import { getMovementKind, powerOrder, toLocalDateKey, toLocalYearMonth } from './constants';
import { getOrderedSheetIds } from './sheets';

export function computeLast30DaysSalesTrend(
  sales: SaleRecord[],
  referenceNowMs = Date.now(),
): SalesTrend30DaysResult {
  const endDate = new Date(referenceNowMs);
  endDate.setHours(0, 0, 0, 0);

  const dayMap = new Map<string, DailySalesPoint>();
  const orderedKeys: string[] = [];

  for (let offset = 29; offset >= 0; offset -= 1) {
    const d = new Date(endDate);
    d.setDate(endDate.getDate() - offset);
    const key = toLocalDateKey(d.getTime());
    const label = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
    const point: DailySalesPoint = {
      dateKey: key,
      label,
      total: 0,
      minus: 0,
      plus: 0,
      mix: 0,
      bySheet: {},
    };
    dayMap.set(key, point);
    orderedKeys.push(key);
  }

  let total30Days = 0;
  for (const sale of sales) {
    const kind = getMovementKind(sale);
    if (kind !== 'sale' && kind !== 'return') continue;
    const qty = Math.max(0, Math.floor(Number(sale.n) || 0));
    if (qty <= 0) continue;
    const key = toLocalDateKey(sale.t);
    const bucket = dayMap.get(key);
    if (!bucket) continue;
    const delta = kind === 'sale' ? qty : -qty;
    bucket.total = Math.max(0, bucket.total + delta);
    bucket.bySheet[sale.s] = Math.max(0, (bucket.bySheet[sale.s] || 0) + delta);
    if (sale.s === 'minus') bucket.minus = Math.max(0, bucket.minus + delta);
    else if (sale.s === 'plus') bucket.plus = Math.max(0, bucket.plus + delta);
    else if (sale.s === 'mix') bucket.mix = Math.max(0, bucket.mix + delta);
    total30Days = Math.max(0, total30Days + delta);
  }

  const days = orderedKeys.map((k) => dayMap.get(k)!);
  let peakDay: DailySalesPoint | null = null;
  for (const day of days) {
    if (day.total > 0 && (!peakDay || day.total > peakDay.total)) {
      peakDay = day;
    }
  }

  return { days, total30Days, peakDay };
}

export function computeLast30DaysSalesByLens(
  sales: SaleRecord[],
  referenceNowMs = Date.now(),
): Map<string, number> {
  const cutoffMs = referenceNowMs - 30 * 24 * 60 * 60 * 1000;
  const netByKey = new Map<string, number>();

  for (const sale of sales) {
    if (sale.t < cutoffMs || sale.t > referenceNowMs + 60_000) continue;
    const kind = getMovementKind(sale);
    if (kind !== 'sale' && kind !== 'return') continue;
    const qty = Math.max(0, Math.floor(Number(sale.n) || 0));
    if (qty <= 0) continue;
    const key = `${sale.s}|${sale.r}|${sale.c}`;
    const delta = kind === 'sale' ? qty : -qty;
    netByKey.set(key, (netByKey.get(key) || 0) + delta);
  }

  const positive = new Map<string, number>();
  for (const [key, net] of netByKey.entries()) {
    if (net > 0) positive.set(key, net);
  }
  return positive;
}

export function estimateCoverageDays(currentQty: number, sold30Days: number): number | null {
  if (sold30Days <= 0) return null;
  if (currentQty <= 0) return 0;
  const dailyRate = sold30Days / 30;
  return Math.max(0, Math.round(currentQty / dailyRate));
}

export function computeMonthlyStats(
  data: InventoryData,
  yearMonth: string,
  slowDays = 60,
  referenceNowMs = Date.now(),
): MonthlyStatsResult {
  const agg = new Map<string, number>();
  const lastSaleByKey = new Map<string, number>();
  let totalSoldUnits = 0;

  for (const sale of data.sales) {
    const kind = getMovementKind(sale);
    const key = `${sale.s}|${sale.r}|${sale.c}`;
    if (kind === 'sale') {
      const prevLast = lastSaleByKey.get(key) ?? 0;
      if (sale.t > prevLast) lastSaleByKey.set(key, sale.t);
    }

    if (kind !== 'sale' && kind !== 'return') continue;
    const localMonth = toLocalYearMonth(sale.t);
    if (localMonth !== yearMonth) continue;
    const delta = kind === 'sale' ? sale.n : -sale.n;
    agg.set(key, (agg.get(key) || 0) + delta);
    totalSoldUnits += delta;
  }

  totalSoldUnits = Math.max(0, totalSoldUnits);
  const netPositiveEntries = Array.from(agg.entries()).filter(([, sold]) => sold > 0);
  const sales30dByLens = computeLast30DaysSalesByLens(data.sales, referenceNowMs);

  const fastMoving: MonthlyFastItem[] = netPositiveEntries
    .slice()
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([key, sold]) => {
      const [s, r, c] = key.split('|');
      const sheetId = s as SheetId;
      const currentQty = data.sheets[sheetId]?.q[`${r}|${c}`] || 0;
      const sold30d = sales30dByLens.get(key) ?? 0;
      return {
        sheetId,
        sph: r,
        cyl: c,
        sold,
        coverageDays: estimateCoverageDays(currentQty, sold30d),
      };
    });

  const normalizedSlowDays = Math.max(1, Math.min(365, Math.floor(slowDays) || 60));
  const slowCutoffMs = referenceNowMs - normalizedSlowDays * 24 * 60 * 60 * 1000;
  const orderedIds = getOrderedSheetIds(data);
  const slowCandidates: MonthlySlowItem[] = [];

  for (const sheetId of orderedIds) {
    const sheet = data.sheets[sheetId];
    if (!sheet) continue;
    for (const [cell, rawQty] of Object.entries(sheet.q)) {
      const qty = Math.floor(Number(rawQty) || 0);
      if (qty <= 0) continue;
      const [sph, cyl] = cell.split('|');
      if (!sph || !cyl) continue;
      const key = `${sheetId}|${sph}|${cyl}`;
      const lastSaleAt = lastSaleByKey.get(key) ?? null;
      if (lastSaleAt !== null && lastSaleAt >= slowCutoffMs) continue;
      slowCandidates.push({
        sheetId,
        sph,
        cyl,
        qty,
        lastSaleAt,
        sold: Math.max(0, agg.get(key) || 0),
      });
    }
  }

  slowCandidates.sort((a, b) => {
    const aTime = a.lastSaleAt ?? 0;
    const bTime = b.lastSaleAt ?? 0;
    if (aTime !== bTime) return aTime - bTime;
    if (b.qty !== a.qty) return b.qty - a.qty;
    const sheetDiff = orderedIds.indexOf(a.sheetId) - orderedIds.indexOf(b.sheetId);
    if (sheetDiff !== 0) return sheetDiff;
    const sphDiff = powerOrder(a.sph) - powerOrder(b.sph);
    if (sphDiff !== 0) return sphDiff;
    return powerOrder(a.cyl) - powerOrder(b.cyl);
  });

  const slowMoving = slowCandidates.slice(0, 30);

  if (netPositiveEntries.length === 0 && data.monthlySummaries?.[yearMonth]) {
    const summary = data.monthlySummaries[yearMonth];
    return {
      fastMoving: [],
      slowMoving,
      totalSoldUnits: summary.totalSoldUnits,
      distinctSoldCount: summary.distinctSoldCount,
      slowDays: normalizedSlowDays,
      fromSummary: true,
    };
  }

  return {
    fastMoving,
    slowMoving,
    totalSoldUnits,
    distinctSoldCount: netPositiveEntries.length,
    slowDays: normalizedSlowDays,
  };
}

export function computeMonthlySummariesFromSales(
  sales: SaleRecord[],
  existingSummaries?: Record<string, MonthlySummary>,
  nowMs = Date.now(),
): Record<string, MonthlySummary> {
  const grouped = new Map<
    string,
    {
      byPower: Map<string, number>;
      bySheet: Record<SheetId, number>;
      returnUnits: number;
      totalNet: number;
    }
  >();

  for (const sale of sales) {
    const kind = getMovementKind(sale);
    if (kind !== 'sale' && kind !== 'return') continue;
    const qty = Math.max(0, Math.floor(Number(sale.n) || 0));
    if (qty <= 0) continue;
    const ym = toLocalYearMonth(sale.t);
    let bucket = grouped.get(ym);
    if (!bucket) {
      bucket = {
        byPower: new Map(),
        bySheet: {},
        returnUnits: 0,
        totalNet: 0,
      };
      grouped.set(ym, bucket);
    }
    const delta = kind === 'sale' ? qty : -qty;
    const key = `${sale.s}|${sale.r}|${sale.c}`;
    bucket.byPower.set(key, (bucket.byPower.get(key) || 0) + delta);
    bucket.bySheet[sale.s] = Math.max(0, (bucket.bySheet[sale.s] || 0) + delta);
    if (kind === 'return') bucket.returnUnits += qty;
    bucket.totalNet += delta;
  }

  const next: Record<string, MonthlySummary> = { ...(existingSummaries || {}) };
  for (const [ym, bucket] of grouped.entries()) {
    const prev = next[ym];
    const distinctSold = Array.from(bucket.byPower.values()).filter((v) => v > 0).length;
    const mergedBySheet: Record<SheetId, number> = { ...(prev?.bySheet || {}) };
    for (const [sId, units] of Object.entries(bucket.bySheet)) {
      mergedBySheet[sId] = Math.max(0, (mergedBySheet[sId] || 0) + units);
    }
    next[ym] = {
      yearMonth: ym,
      totalSoldUnits: Math.max(0, (prev?.totalSoldUnits || 0) + Math.max(0, bucket.totalNet)),
      returnUnits: (prev?.returnUnits || 0) + bucket.returnUnits,
      distinctSoldCount: Math.max(prev?.distinctSoldCount || 0, distinctSold),
      bySheet: mergedBySheet,
      updatedAtMs: nowMs,
    };
  }
  return next;
}
