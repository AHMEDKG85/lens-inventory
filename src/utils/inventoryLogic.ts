import type {
  AxisType,
  DailySalesPoint,
  DetailedInventoryReport,
  FinishedLens,
  FinishedPrintGroup,
  InventoryData,
  LensSheet,
  LowStockAlertItem,
  LowThresholds,
  MonthlyFastItem,
  MonthlySlowItem,
  MonthlyStatsResult,
  SaleRecord,
  SalesTrend30DaysResult,
  SearchResultItem,
  SheetId,
  SheetInventoryReportGroup,
  StockedLensPrintItem,
} from '../types/inventory';

export const LOCAL_STORAGE_KEY = 'lens_inventory_v1';
export const THEME_STORAGE_KEY = 'lens_theme';
export const SHEET_IDS: SheetId[] = ['minus', 'plus', 'mix'];
export const DEFAULT_LOW_THRESHOLDS: LowThresholds = {
  minus: 2,
  plus: 2,
  mix: 2,
};

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function makeAxisRange(start: number, end: number, step: number): string[] {
  const result: string[] = [];
  for (let x = start; x <= end + 1e-9; x += step) {
    result.push(x.toFixed(2));
  }
  return result;
}

export function createDefaultSheets(): Record<SheetId, LensSheet> {
  const defaultRows = ['plano', ...makeAxisRange(0.25, 6, 0.25)];
  const defaultCols = ['plano', ...makeAxisRange(0.25, 4, 0.25)];
  return {
    minus: { name: '(-) B-N', rows: [...defaultRows], cols: [...defaultCols], q: {} },
    plus: { name: '(+) B-N', rows: [...defaultRows], cols: [...defaultCols], q: {} },
    mix: { name: 'Mix', rows: [...defaultRows], cols: [...defaultCols], q: {} },
  };
}

export function sanitizeLowThresholds(input?: Partial<Record<SheetId, unknown>> | null): LowThresholds {
  const clamp = (val: unknown, fallback: number) => {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.min(1000, n);
  };
  return {
    minus: clamp(input?.minus, DEFAULT_LOW_THRESHOLDS.minus),
    plus: clamp(input?.plus, DEFAULT_LOW_THRESHOLDS.plus),
    mix: clamp(input?.mix, DEFAULT_LOW_THRESHOLDS.mix),
  };
}

export function createInitialInventory(): InventoryData {
  return {
    sheets: createDefaultSheets(),
    finished: [],
    sales: [],
    saleMode: true,
    lowThresholds: { ...DEFAULT_LOW_THRESHOLDS },
    _t: 0,
  };
}

export function cellKey(sph: string, cyl: string): string {
  return `${sph}|${cyl}`;
}

export function finishedDocId(sheetId: SheetId, sph: string, cyl: string): string {
  const clean = (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${sheetId}__${clean(sph)}__${clean(cyl)}`.slice(0, 128);
}

export function formatLensName(sheetName: string, sph: string, cyl: string): string {
  return `${sheetName} — SPH ${sph} / CYL ${cyl}`;
}

export function normalizePower(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[٫,،]/g, '.');
  if (!cleaned) return '';
  if (cleaned.toLowerCase() === 'plano') return 'plano';
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
    return parsed.toFixed(2);
  }
  return cleaned;
}

export function powerOrder(value: string): number {
  if (value === 'plano') return -1;
  const parsed = Number.parseFloat(value);
  return Number.isNaN(parsed) ? 1e9 : parsed;
}

export interface QuantityChangeOutcome {
  nextData: InventoryData;
  saleAdded: SaleRecord | null;
  finishedAdded: FinishedLens | null;
  finishedRemovedId: string | null;
  changed: boolean;
}

export function applyQuantityChange(
  data: InventoryData,
  sheetId: SheetId,
  sph: string,
  cyl: string,
  rawVal: string,
  nowMs = Date.now(),
): QuantityChangeOutcome {
  const sheet = data.sheets[sheetId];
  const key = cellKey(sph, cyl);
  const oldQty = sheet.q[key] || 0;
  const trimmed = rawVal.trim();

  // Clearing cell means correction, not sale and not moving to finished
  if (trimmed === '') {
    if (!(key in sheet.q)) {
      return {
        nextData: data,
        saleAdded: null,
        finishedAdded: null,
        finishedRemovedId: null,
        changed: false,
      };
    }
    const nextQ = { ...sheet.q };
    delete nextQ[key];
    return {
      nextData: {
        ...data,
        _t: nowMs,
        sheets: {
          ...data.sheets,
          [sheetId]: { ...sheet, q: nextQ },
        },
      },
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: true,
    };
  }

  const parsedInt = Number.parseInt(trimmed, 10);
  const nextQty = Math.max(0, Number.isNaN(parsedInt) ? 0 : parsedInt);

  if (nextQty === oldQty && (nextQty > 0 || !(key in sheet.q))) {
    return {
      nextData: data,
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: false,
    };
  }

  let saleAdded: SaleRecord | null = null;
  const nextSales = [...data.sales];
  if (nextQty < oldQty && data.saleMode) {
    saleAdded = { t: nowMs, s: sheetId, r: sph, c: cyl, n: oldQty - nextQty };
    nextSales.push(saleAdded);
  }

  const nextQ = { ...sheet.q };
  let nextFinished = [...data.finished];
  let finishedAdded: FinishedLens | null = null;
  let finishedRemovedId: string | null = null;

  if (nextQty > 0) {
    nextQ[key] = nextQty;
    const hadFinished = nextFinished.some((f) => f.s === sheetId && f.r === sph && f.c === cyl);
    if (hadFinished) {
      nextFinished = nextFinished.filter((f) => !(f.s === sheetId && f.r === sph && f.c === cyl));
      finishedRemovedId = finishedDocId(sheetId, sph, cyl);
    }
  } else {
    delete nextQ[key];
    const alreadyFinished = nextFinished.some((f) => f.s === sheetId && f.r === sph && f.c === cyl);
    if (oldQty > 0 && !alreadyFinished) {
      finishedAdded = {
        id: finishedDocId(sheetId, sph, cyl),
        s: sheetId,
        r: sph,
        c: cyl,
        t: nowMs,
      };
      nextFinished.push(finishedAdded);
    }
  }

  return {
    nextData: {
      ...data,
      _t: nowMs,
      sheets: {
        ...data.sheets,
        [sheetId]: { ...sheet, q: nextQ },
      },
      finished: nextFinished,
      sales: nextSales,
    },
    saleAdded,
    finishedAdded,
    finishedRemovedId,
    changed: true,
  };
}

export interface AxisMutationOutcome {
  ok: boolean;
  nextData: InventoryData;
  removedFinishedIds: string[];
  error?: string;
}

export function addAxisValue(
  data: InventoryData,
  sheetId: SheetId,
  axisType: AxisType,
  rawValue: string,
  nowMs = Date.now(),
): AxisMutationOutcome {
  const normalized = normalizePower(rawValue);
  if (!normalized) {
    return { ok: false, nextData: data, removedFinishedIds: [], error: 'اكتب قيمة صالحة' };
  }
  if (normalized.length > 20) {
    return { ok: false, nextData: data, removedFinishedIds: [], error: 'القيمة طويلة جدًا' };
  }

  const sheet = data.sheets[sheetId];
  const currentArr = axisType === 'row' ? sheet.rows : sheet.cols;

  if (currentArr.length >= 100) {
    return { ok: false, nextData: data, removedFinishedIds: [], error: 'الحد الأقصى 100 قيمة للمحور' };
  }
  if (currentArr.includes(normalized)) {
    return { ok: false, nextData: data, removedFinishedIds: [], error: 'القيمة موجودة بالفعل' };
  }

  const nextArr = [...currentArr, normalized].sort((a, b) => powerOrder(a) - powerOrder(b));
  return {
    ok: true,
    removedFinishedIds: [],
    nextData: {
      ...data,
      _t: nowMs,
      sheets: {
        ...data.sheets,
        [sheetId]: {
          ...sheet,
          rows: axisType === 'row' ? nextArr : sheet.rows,
          cols: axisType === 'col' ? nextArr : sheet.cols,
        },
      },
    },
  };
}

export function removeAxisValue(
  data: InventoryData,
  sheetId: SheetId,
  axisType: AxisType,
  rawValue: string,
  nowMs = Date.now(),
): AxisMutationOutcome {
  const normalized = normalizePower(rawValue);
  if (!normalized) {
    return { ok: false, nextData: data, removedFinishedIds: [], error: 'اكتب قيمة صالحة' };
  }

  const sheet = data.sheets[sheetId];
  const currentArr = axisType === 'row' ? sheet.rows : sheet.cols;
  if (!currentArr.includes(normalized)) {
    return { ok: false, nextData: data, removedFinishedIds: [], error: 'القيمة غير موجودة' };
  }
  if (currentArr.length <= 1) {
    return { ok: false, nextData: data, removedFinishedIds: [], error: 'لا يمكن حذف آخر قيمة في الجدول' };
  }

  const nextArr = currentArr.filter((v) => v !== normalized);
  const nextQ: Record<string, number> = {};
  for (const [key, qty] of Object.entries(sheet.q)) {
    const [r, c] = key.split('|');
    if ((axisType === 'row' ? r : c) !== normalized) {
      nextQ[key] = qty;
    }
  }

  const removedFinishedIds: string[] = [];
  const nextFinished = data.finished.filter((f) => {
    const shouldRemove = f.s === sheetId && (axisType === 'row' ? f.r : f.c) === normalized;
    if (shouldRemove) {
      removedFinishedIds.push(f.id || finishedDocId(f.s, f.r, f.c));
    }
    return !shouldRemove;
  });

  return {
    ok: true,
    removedFinishedIds,
    nextData: {
      ...data,
      _t: nowMs,
      sheets: {
        ...data.sheets,
        [sheetId]: {
          ...sheet,
          rows: axisType === 'row' ? nextArr : sheet.rows,
          cols: axisType === 'col' ? nextArr : sheet.cols,
          q: nextQ,
        },
      },
      finished: nextFinished,
    },
  };
}

export function markLensArrived(
  data: InventoryData,
  sheetId: SheetId,
  sph: string,
  cyl: string,
  qty: number,
  nowMs = Date.now(),
): { ok: boolean; nextData: InventoryData; removedFinishedId: string | null; error?: string } {
  if (!Number.isInteger(qty) || qty <= 0) {
    return { ok: false, nextData: data, removedFinishedId: null, error: 'اكتب عدد أكبر من صفر' };
  }
  const sheet = data.sheets[sheetId];
  const key = cellKey(sph, cyl);
  const nextQ = { ...sheet.q, [key]: qty };
  const targetId = finishedDocId(sheetId, sph, cyl);
  const nextFinished = data.finished.filter((f) => !(f.s === sheetId && f.r === sph && f.c === cyl));

  return {
    ok: true,
    removedFinishedId: targetId,
    nextData: {
      ...data,
      _t: nowMs,
      sheets: {
        ...data.sheets,
        [sheetId]: { ...sheet, q: nextQ },
      },
      finished: nextFinished,
    },
  };
}

export function searchLenses(
  data: InventoryData,
  sphQuery: string,
  cylQuery: string,
  sheetFilter: SheetId | 'all',
): SearchResultItem[] {
  const rawSph = sphQuery.trim();
  const rawCyl = cylQuery.trim();
  if (!rawSph && !rawCyl) return [];

  let targetSheet: SheetId | 'all' = sheetFilter;
  if (/^-/.test(rawSph) && targetSheet === 'all') targetSheet = 'minus';
  else if (/^\+/.test(rawSph) && targetSheet === 'all') targetSheet = 'plus';

  const clean = (v: string) => (v ? normalizePower(v.replace(/^[-+]/, '')) : '');
  const sphNorm = clean(rawSph);
  const cylNorm = clean(rawCyl);

  const results: SearchResultItem[] = [];
  for (const sId of SHEET_IDS) {
    if (targetSheet !== 'all' && targetSheet !== sId) continue;
    const sheet = data.sheets[sId];
    for (const r of sheet.rows) {
      if (sphNorm && r !== sphNorm) continue;
      for (const c of sheet.cols) {
        if (cylNorm && c !== cylNorm) continue;
        const qty = sheet.q[cellKey(r, c)] || 0;
        const isFinished = data.finished.some((f) => f.s === sId && f.r === r && f.c === c);
        results.push({ sheetId: sId, sph: r, cyl: c, qty, isFinished });
      }
    }
  }

  results.sort((a, b) => Number(b.qty > 0) - Number(a.qty > 0));
  return results;
}

export function computeLowStockAlerts(data: InventoryData): LowStockAlertItem[] {
  const thresholds = sanitizeLowThresholds(data.lowThresholds);
  const alerts: LowStockAlertItem[] = [];

  for (const sheetId of SHEET_IDS) {
    const sheet = data.sheets[sheetId];
    const threshold = thresholds[sheetId];
    for (const [key, rawQty] of Object.entries(sheet.q)) {
      const qty = Math.floor(Number(rawQty) || 0);
      if (qty > 0 && qty <= threshold) {
        const [sph, cyl] = key.split('|');
        if (!sph || !cyl) continue;
        alerts.push({
          sheetId,
          sph,
          cyl,
          qty,
          threshold,
          severity: qty === 1 ? 'critical' : 'warning',
        });
      }
    }
  }

  alerts.sort((a, b) => {
    if (a.qty !== b.qty) return a.qty - b.qty;
    const deficitDiff = (b.threshold - b.qty) - (a.threshold - a.qty);
    if (deficitDiff !== 0) return deficitDiff;
    const sheetOrder = SHEET_IDS.indexOf(a.sheetId) - SHEET_IDS.indexOf(b.sheetId);
    if (sheetOrder !== 0) return sheetOrder;
    const sphDiff = powerOrder(a.sph) - powerOrder(b.sph);
    if (sphDiff !== 0) return sphDiff;
    return powerOrder(a.cyl) - powerOrder(b.cyl);
  });

  return alerts;
}

export function groupFinishedLensesBySheet(
  finished: FinishedLens[],
  sheets: Record<SheetId, LensSheet>,
): FinishedPrintGroup[] {
  const groups: FinishedPrintGroup[] = [];

  for (const sheetId of SHEET_IDS) {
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
  const thresholds = sanitizeLowThresholds(data.lowThresholds);
  const groups: SheetInventoryReportGroup[] = [];
  let totalUnits = 0;
  let totalStockedPowers = 0;
  let totalLowCount = 0;

  for (const sheetId of SHEET_IDS) {
    const sheet = data.sheets[sheetId];
    const threshold = thresholds[sheetId];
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

export function toLocalYearMonth(epochMs: number): string {
  const d = new Date(epochMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function toLocalDateKey(epochMs: number): string {
  const d = new Date(epochMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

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
    };
    dayMap.set(key, point);
    orderedKeys.push(key);
  }

  let total30Days = 0;
  for (const sale of sales) {
    const qty = Math.max(0, Math.floor(Number(sale.n) || 0));
    if (qty <= 0) continue;
    const key = toLocalDateKey(sale.t);
    const bucket = dayMap.get(key);
    if (!bucket) continue;
    bucket.total += qty;
    if (sale.s === 'minus') bucket.minus += qty;
    else if (sale.s === 'plus') bucket.plus += qty;
    else if (sale.s === 'mix') bucket.mix += qty;
    total30Days += qty;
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

export function computeMonthlyStats(data: InventoryData, yearMonth: string): MonthlyStatsResult {
  const agg = new Map<string, number>();
  let totalSoldUnits = 0;

  for (const sale of data.sales) {
    const isoMonth = new Date(sale.t).toISOString().slice(0, 7);
    const localMonth = toLocalYearMonth(sale.t);
    if (isoMonth !== yearMonth && localMonth !== yearMonth) continue;
    const key = `${sale.s}|${sale.r}|${sale.c}`;
    agg.set(key, (agg.get(key) || 0) + sale.n);
    totalSoldUnits += sale.n;
  }

  const fastMoving: MonthlyFastItem[] = Array.from(agg.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([key, sold]) => {
      const [s, r, c] = key.split('|');
      return { sheetId: s as SheetId, sph: r, cyl: c, sold };
    });

  const slowMoving: MonthlySlowItem[] = [];
  for (const sId of SHEET_IDS) {
    const sheet = data.sheets[sId];
    for (const [key, qty] of Object.entries(sheet.q)) {
      if (qty <= 0) continue;
      if (!agg.has(`${sId}|${key}`)) {
        const [sph, cyl] = key.split('|');
        slowMoving.push({ sheetId: sId, sph, cyl, qty });
      }
    }
  }
  slowMoving.sort((a, b) => b.qty - a.qty);

  return {
    fastMoving,
    slowMoving: slowMoving.slice(0, 30),
    totalSoldUnits,
    distinctSoldCount: agg.size,
  };
}

export function computeSheetSummary(
  sheet: LensSheet,
  lowThreshold = DEFAULT_LOW_THRESHOLDS.minus,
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

export function parseLegacyOrCurrentBackup(rawJson: string): InventoryData {
  const parsed = JSON.parse(rawJson) as Partial<InventoryData>;
  if (!parsed || typeof parsed !== 'object' || !parsed.sheets) {
    throw new Error('تنسيق ملف النسخة الاحتياطية غير صالح');
  }

  const base = createInitialInventory();
  const nextSheets = { ...base.sheets };

  for (const sId of SHEET_IDS) {
    const incomingSheet = parsed.sheets[sId];
    if (!incomingSheet || typeof incomingSheet !== 'object') continue;
    const rows = Array.isArray(incomingSheet.rows)
      ? incomingSheet.rows.map((r) => String(r).slice(0, 20)).slice(0, 100)
      : base.sheets[sId].rows;
    const cols = Array.isArray(incomingSheet.cols)
      ? incomingSheet.cols.map((c) => String(c).slice(0, 20)).slice(0, 100)
      : base.sheets[sId].cols;

    const cleanQ: Record<string, number> = {};
    if (incomingSheet.q && typeof incomingSheet.q === 'object') {
      for (const [k, v] of Object.entries(incomingSheet.q)) {
        const n = Math.max(0, Math.floor(Number(v) || 0));
        if (n > 0 && k.includes('|')) {
          cleanQ[k] = n;
        }
      }
    }

    nextSheets[sId] = {
      name:
        typeof incomingSheet.name === 'string' && incomingSheet.name.trim()
          ? incomingSheet.name.trim().slice(0, 40)
          : base.sheets[sId].name,
      rows: rows.length > 0 ? rows : base.sheets[sId].rows,
      cols: cols.length > 0 ? cols : base.sheets[sId].cols,
      q: cleanQ,
    };
  }

  const finished: FinishedLens[] = Array.isArray(parsed.finished)
    ? parsed.finished
        .filter((f): f is FinishedLens => Boolean(f && SHEET_IDS.includes(f.s) && f.r && f.c))
        .map((f) => ({
          id: finishedDocId(f.s, String(f.r), String(f.c)),
          s: f.s,
          r: String(f.r).slice(0, 20),
          c: String(f.c).slice(0, 20),
          t: Number(f.t) || Date.now(),
        }))
    : [];

  const sales: SaleRecord[] = Array.isArray(parsed.sales)
    ? parsed.sales
        .filter((x): x is SaleRecord => Boolean(x && SHEET_IDS.includes(x.s) && x.r && x.c && Number(x.n) > 0))
        .map((x) => ({
          s: x.s,
          r: String(x.r).slice(0, 20),
          c: String(x.c).slice(0, 20),
          n: Math.max(1, Math.floor(Number(x.n))),
          t: Number(x.t) || Date.now(),
        }))
    : [];

  return {
    sheets: nextSheets,
    finished,
    sales,
    saleMode: typeof parsed.saleMode === 'boolean' ? parsed.saleMode : true,
    lowThresholds: sanitizeLowThresholds(parsed.lowThresholds),
    _t: typeof parsed._t === 'number' ? parsed._t : Date.now(),
  };
}

export function serializeBackup(data: InventoryData): string {
  return JSON.stringify(
    {
      sheets: data.sheets,
      finished: data.finished.map(({ s, r, c, t }) => ({ s, r, c, t })),
      sales: data.sales.map(({ t, s, r, c, n }) => ({ t, s, r, c, n })),
      saleMode: data.saleMode,
      lowThresholds: sanitizeLowThresholds(data.lowThresholds),
      _t: data._t || Date.now(),
    },
    null,
    2,
  );
}
