import type {
  AuthErrorDetails,
  AxisType,
  BarcodeLookupResult,
  BarcodeMapping,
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
  SheetTemplateType,
  StockedLensPrintItem,
} from '../types/inventory';

export const LOCAL_STORAGE_KEY = 'lens_inventory_v1';
export const THEME_STORAGE_KEY = 'lens_theme';
export const SHEET_IDS: SheetId[] = ['minus', 'plus', 'mix'];
export const CORE_SHEET_IDS: readonly string[] = ['minus', 'plus', 'mix'];
export const RESERVED_TAB_IDS: readonly string[] = ['fin', 'search', 'stats', 'cloud', 'qr'];
export const MAX_SHEETS = 30;
export const DEFAULT_SHEET_THRESHOLD = 2;
export const DEFAULT_LOW_THRESHOLDS: LowThresholds = {
  minus: 2,
  plus: 2,
  mix: 2,
};

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function isCoreSheetId(sheetId: string): boolean {
  return CORE_SHEET_IDS.includes(sheetId);
}

export function isValidSheetIdFormat(sheetId: string): boolean {
  return (
    typeof sheetId === 'string' &&
    sheetId.length >= 1 &&
    sheetId.length <= 64 &&
    /^[a-zA-Z0-9_-]+$/.test(sheetId) &&
    !RESERVED_TAB_IDS.includes(sheetId)
  );
}

export function getOrderedSheetIds(
  data: Pick<InventoryData, 'sheets'> & { sheetOrder?: SheetId[] },
): SheetId[] {
  const available = Object.keys(data.sheets || {}).filter((id) => isValidSheetIdFormat(id));
  const seen = new Set<SheetId>();
  const ordered: SheetId[] = [];

  if (Array.isArray(data.sheetOrder)) {
    for (const id of data.sheetOrder) {
      if (id in data.sheets && !seen.has(id) && isValidSheetIdFormat(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
  }

  for (const coreId of SHEET_IDS) {
    if (coreId in data.sheets && !seen.has(coreId)) {
      seen.add(coreId);
      ordered.push(coreId);
    }
  }

  for (const id of available) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }

  return ordered;
}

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

export function sanitizeLowThresholds(
  input?: Partial<Record<SheetId, unknown>> | null,
  sheetIds: SheetId[] = SHEET_IDS,
): LowThresholds {
  const clamp = (val: unknown, fallback: number) => {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.min(1000, n);
  };

  const result: LowThresholds = {};
  const allKeys = new Set<string>([...sheetIds, ...Object.keys(input || {})]);

  for (const id of allKeys) {
    if (!isValidSheetIdFormat(id)) continue;
    const fallback = DEFAULT_LOW_THRESHOLDS[id] ?? DEFAULT_SHEET_THRESHOLD;
    if (sheetIds.includes(id) || (input && id in input)) {
      result[id] = clamp(input?.[id], fallback);
    }
  }
  return result;
}

export function createInitialInventory(): InventoryData {
  return {
    sheets: createDefaultSheets(),
    sheetOrder: [...SHEET_IDS],
    finished: [],
    sales: [],
    saleMode: true,
    lowThresholds: { ...DEFAULT_LOW_THRESHOLDS },
    barcodes: {},
    _t: 0,
  };
}

export function generateCustomSheetId(name: string, existingIds: string[]): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  const prefix = slug ? `sheet_${slug}` : 'sheet';
  const existing = new Set(existingIds);

  for (let i = 0; i < 20; i += 1) {
    const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const candidate = `${prefix}_${suffix}`.slice(0, 56);
    if (!existing.has(candidate) && isValidSheetIdFormat(candidate)) {
      return candidate;
    }
  }
  return `sheet_${Date.now().toString(36)}_${existingIds.length + 1}`;
}

export interface AddSheetOptions {
  name: string;
  template?: SheetTemplateType;
  copyFromSheetId?: SheetId;
  lowThreshold?: number;
}

export function addCustomSheet(
  data: InventoryData,
  options: AddSheetOptions,
  nowMs = Date.now(),
): {
  ok: boolean;
  nextData: InventoryData;
  newSheetId?: SheetId;
  newSheet?: LensSheet;
  error?: string;
} {
  const cleanName = options.name.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!cleanName) {
    return { ok: false, nextData: data, error: 'اكتب اسم الصفحة الجديدة' };
  }

  const orderedIds = getOrderedSheetIds(data);
  if (orderedIds.length >= MAX_SHEETS) {
    return { ok: false, nextData: data, error: `الحد الأقصى لعدد الصفحات هو ${MAX_SHEETS}` };
  }

  const duplicateName = orderedIds.some(
    (id) => (data.sheets[id]?.name || '').trim().toLowerCase() === cleanName.toLowerCase(),
  );
  if (duplicateName) {
    return { ok: false, nextData: data, error: 'يوجد صفحة بهذا الاسم بالفعل' };
  }

  const template: SheetTemplateType = options.template || 'standard';
  let rows = ['plano', ...makeAxisRange(0.25, 6, 0.25)];
  let cols = ['plano', ...makeAxisRange(0.25, 4, 0.25)];

  if (template === 'minimal') {
    rows = ['plano'];
    cols = ['plano'];
  } else if (template === 'copy' && options.copyFromSheetId && data.sheets[options.copyFromSheetId]) {
    const source = data.sheets[options.copyFromSheetId];
    rows = source.rows.length > 0 ? [...source.rows] : ['plano'];
    cols = source.cols.length > 0 ? [...source.cols] : ['plano'];
  }

  const newSheetId = generateCustomSheetId(cleanName, Object.keys(data.sheets));
  const newSheet: LensSheet = {
    name: cleanName,
    rows,
    cols,
    q: {},
  };

  const thresholdNum = Math.floor(Number(options.lowThreshold) || DEFAULT_SHEET_THRESHOLD);
  const clampedThreshold = Math.max(1, Math.min(1000, thresholdNum));
  const nextOrder = [...orderedIds, newSheetId];
  const nextThresholds = sanitizeLowThresholds(
    { ...data.lowThresholds, [newSheetId]: clampedThreshold },
    nextOrder,
  );

  return {
    ok: true,
    newSheetId,
    newSheet,
    nextData: {
      ...data,
      _t: nowMs,
      sheets: {
        ...data.sheets,
        [newSheetId]: newSheet,
      },
      sheetOrder: nextOrder,
      lowThresholds: nextThresholds,
    },
  };
}

export function renameSheet(
  data: InventoryData,
  sheetId: SheetId,
  rawName: string,
  nowMs = Date.now(),
): { ok: boolean; nextData: InventoryData; name?: string; error?: string } {
  const sheet = data.sheets[sheetId];
  if (!sheet) {
    return { ok: false, nextData: data, error: 'الصفحة غير موجودة' };
  }
  const cleanName = rawName.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!cleanName) {
    return { ok: false, nextData: data, error: 'اكتب اسمًا صالحًا للصفحة' };
  }
  const duplicate = Object.entries(data.sheets).some(
    ([id, s]) => id !== sheetId && s.name.trim().toLowerCase() === cleanName.toLowerCase(),
  );
  if (duplicate) {
    return { ok: false, nextData: data, error: 'يوجد صفحة أخرى بهذا الاسم بالفعل' };
  }

  return {
    ok: true,
    name: cleanName,
    nextData: {
      ...data,
      _t: nowMs,
      sheets: {
        ...data.sheets,
        [sheetId]: {
          ...sheet,
          name: cleanName,
        },
      },
    },
  };
}

export function deleteCustomSheet(
  data: InventoryData,
  sheetId: SheetId,
  nowMs = Date.now(),
): {
  ok: boolean;
  nextData: InventoryData;
  removedFinishedIds: string[];
  removedBarcodeIds: string[];
  error?: string;
} {
  if (isCoreSheetId(sheetId)) {
    return {
      ok: false,
      nextData: data,
      removedFinishedIds: [],
      removedBarcodeIds: [],
      error: 'لا يمكن حذف الصفحات الأساسية',
    };
  }
  if (!data.sheets[sheetId]) {
    return {
      ok: false,
      nextData: data,
      removedFinishedIds: [],
      removedBarcodeIds: [],
      error: 'الصفحة غير موجودة',
    };
  }

  const orderedIds = getOrderedSheetIds(data);
  if (orderedIds.length <= 1) {
    return {
      ok: false,
      nextData: data,
      removedFinishedIds: [],
      removedBarcodeIds: [],
      error: 'لا يمكن حذف آخر صفحة في المخزن',
    };
  }

  const nextSheets = { ...data.sheets };
  delete nextSheets[sheetId];

  const nextOrder = orderedIds.filter((id) => id !== sheetId);
  const nextThresholdsRaw = { ...data.lowThresholds };
  delete nextThresholdsRaw[sheetId];
  const nextThresholds = sanitizeLowThresholds(nextThresholdsRaw, nextOrder);

  const removedFinishedIds: string[] = [];
  const nextFinished = data.finished.filter((f) => {
    if (f.s === sheetId) {
      removedFinishedIds.push(f.id || finishedDocId(f.s, f.r, f.c));
      return false;
    }
    return true;
  });

  const removedBarcodeIds: string[] = [];
  const nextBarcodes: Record<string, BarcodeMapping> = {};
  for (const [code, mapping] of Object.entries(data.barcodes || {})) {
    if (mapping.s === sheetId) {
      removedBarcodeIds.push(mapping.id || barcodeDocId(mapping.code));
    } else {
      nextBarcodes[code] = mapping;
    }
  }

  return {
    ok: true,
    removedFinishedIds,
    removedBarcodeIds,
    nextData: {
      ...data,
      _t: nowMs,
      sheets: nextSheets,
      sheetOrder: nextOrder,
      lowThresholds: nextThresholds,
      finished: nextFinished,
      barcodes: nextBarcodes,
    },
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
  if (/^-/.test(rawSph) && targetSheet === 'all' && data.sheets.minus) targetSheet = 'minus';
  else if (/^\+/.test(rawSph) && targetSheet === 'all' && data.sheets.plus) targetSheet = 'plus';

  const clean = (v: string) => (v ? normalizePower(v.replace(/^[-+]/, '')) : '');
  const sphNorm = clean(rawSph);
  const cylNorm = clean(rawCyl);

  const orderedIds = getOrderedSheetIds(data);
  const results: SearchResultItem[] = [];
  for (const sId of orderedIds) {
    if (targetSheet !== 'all' && targetSheet !== sId) continue;
    const sheet = data.sheets[sId];
    if (!sheet) continue;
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

export function normalizeBarcodeValue(raw: string): string {
  return raw
    .trim()
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/\s+/g, ' ')
    .slice(0, 128);
}

export function barcodeDocId(rawCode: string): string {
  const code = normalizeBarcodeValue(rawCode);
  if (/^[a-zA-Z0-9_-]{1,120}$/.test(code)) {
    return `bc_${code}`;
  }
  const bytes = new TextEncoder().encode(code);
  let hex = '';
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0');
  }
  if (hex.length <= 120) {
    return `bch_${hex}`;
  }
  let hash = 2166136261;
  for (const b of bytes) {
    hash ^= b;
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, '0');
  return `bch_${hex.slice(0, 112)}_${suffix}`;
}

function findMatchingSheetId(
  data: InventoryData,
  hint: string,
): SheetId | null {
  const cleanHint = hint.trim().toLowerCase();
  if (!cleanHint) return null;

  const orderedIds = getOrderedSheetIds(data);
  // 1. Exact ID or exact display name match
  for (const id of orderedIds) {
    const sheet = data.sheets[id];
    if (id.toLowerCase() === cleanHint || sheet.name.trim().toLowerCase() === cleanHint) {
      return id;
    }
  }
  // 2. Custom sheet names mentioned inside QR text (longest name first to avoid partial collisions)
  const sortedByNameLen = orderedIds
    .map((id) => ({ id, name: data.sheets[id].name.trim().toLowerCase() }))
    .filter((entry) => entry.name.length >= 2)
    .sort((a, b) => b.name.length - a.name.length);
  for (const entry of sortedByNameLen) {
    if (cleanHint.includes(entry.name)) {
      return entry.id;
    }
  }
  return null;
}

function detectSheetFromBarcodeText(
  text: string,
  sphToken: string,
  cylToken: string,
  data?: InventoryData,
): SheetId {
  if (data) {
    const matched = findMatchingSheetId(data, text);
    if (matched) return matched;
  }

  const lower = text.toLowerCase();
  if (/\bmix\b/.test(lower)) return 'mix';
  if (/\(\+\)|\+\s*b-?n|\bplus\b/.test(lower)) return 'plus';
  if (/\(-\)|-\s*b-?n|\bminus\b/.test(lower)) return 'minus';

  const sphSign = sphToken.startsWith('+') ? '+' : sphToken.startsWith('-') ? '-' : '';
  const cylSign = cylToken.startsWith('+') ? '+' : cylToken.startsWith('-') ? '-' : '';
  if (sphSign && cylSign && sphSign !== cylSign) return 'mix';
  if (sphSign === '+') return 'plus';
  if (sphSign === '-') return 'minus';
  return 'minus';
}

export interface LensQrCatalogItem {
  key: string;
  sheetId: SheetId;
  sheetName: string;
  sph: string;
  cyl: string;
  qty: number;
}

/**
 * Build one QR catalog entry per stocked SPH (row) × CYL (column) cell.
 * Includes every sheet (minus, plus, mix, and user-created sheets), while
 * excluding empty/zero/negative quantities because they are not available stock.
 */
export function getLensQrCatalogItems(
  data: Pick<InventoryData, 'sheets'> & { sheetOrder?: SheetId[] },
): LensQrCatalogItem[] {
  const items: LensQrCatalogItem[] = [];
  for (const sheetId of getOrderedSheetIds(data)) {
    const sheet = data.sheets[sheetId];
    if (!sheet) continue;
    // Rows are SPH; columns are CYL. Keep this order consistent with the matrix.
    for (const sph of sheet.rows) {
      for (const cyl of sheet.cols) {
        const qty = Math.floor(Number(sheet.q[cellKey(sph, cyl)] ?? 0));
        if (!Number.isFinite(qty) || qty <= 0) continue;
        items.push({
          key: `${sheetId}::${sph}::${cyl}`,
          sheetId,
          sheetName: sheet.name,
          sph,
          cyl,
          qty,
        });
      }
    }
  }
  return items;
}

export function buildLensQRPayload(
  sheetId: SheetId,
  sph: string,
  cyl: string,
  sheetName?: string,
  qty?: number,
): string {
  // Keep s/r/c as the canonical keys so older scanners remain compatible.
  // Extra descriptive fields make labels self-identifying without changing lookup.
  return JSON.stringify({
    s: sheetId,
    r: sph,
    c: cyl,
    ...(sheetName ? { name: sheetName } : {}),
    ...(Number.isFinite(qty) ? { qty: Math.max(0, Math.floor(Number(qty))) } : {}),
    axes: { rows: 'SPH', columns: 'CYL' },
  });
}

export function parseStructuredLensBarcode(
  rawCode: string,
  data: InventoryData,
): { sheetId: SheetId; sph: string; cyl: string } | null {
  const code = normalizeBarcodeValue(rawCode);
  if (!code) return null;

  // 1. JSON QR format e.g. {"s":"minus","r":"1.25","c":"0.50"} or {"sheet":"-b.n","sph":"-1.25","cyl":"0.50"}
  if (code.startsWith('{') && code.endsWith('}')) {
    try {
      const parsed = JSON.parse(code) as Record<string, unknown>;
      const rawSheetVal = String(parsed.s ?? parsed.sheetId ?? parsed.sheet ?? parsed.type ?? '').trim();
      const rawSph = String(parsed.r ?? parsed.sph ?? '');
      const rawCyl = String(parsed.c ?? parsed.cyl ?? 'plano');
      const resolvedSheetId =
        findMatchingSheetId(data, rawSheetVal) ||
        detectSheetFromBarcodeText(rawSheetVal, rawSph, rawCyl, data);
      if (rawSph && resolvedSheetId && data.sheets[resolvedSheetId]) {
        const sph = normalizePower(rawSph.replace(/^[-+]/, ''));
        const cyl = normalizePower(rawCyl.replace(/^[-+]/, '')) || 'plano';
        const sheet = data.sheets[resolvedSheetId];
        if (sheet && sheet.rows.includes(sph) && sheet.cols.includes(cyl)) {
          return { sheetId: resolvedSheetId, sph, cyl };
        }
      }
    } catch {
      // Not valid JSON; continue trying other QR/barcode formats
    }
  }

  // 2. URL or query-string QR format e.g. https://.../lens?s=minus&r=1.25&c=0.50
  if (/[?&](s|sheet|sheetId|r|sph)=/i.test(code)) {
    try {
      const queryPart = code.includes('?') ? code.slice(code.indexOf('?') + 1) : code;
      const params = new URLSearchParams(queryPart);
      const rawSheetVal = (params.get('s') || params.get('sheetId') || params.get('sheet') || '').trim();
      const rawSph = (params.get('r') || params.get('sph') || '').trim();
      const rawCyl = (params.get('c') || params.get('cyl') || 'plano').trim();
      if (rawSph) {
        const resolvedSheetId =
          findMatchingSheetId(data, rawSheetVal) ||
          detectSheetFromBarcodeText(rawSheetVal, rawSph, rawCyl, data);
        const sph = normalizePower(rawSph.replace(/^[-+]/, ''));
        const cyl = normalizePower(rawCyl.replace(/^[-+]/, '')) || 'plano';
        const sheet = data.sheets[resolvedSheetId];
        if (sheet && sheet.rows.includes(sph) && sheet.cols.includes(cyl)) {
          return { sheetId: resolvedSheetId, sph, cyl };
        }
      }
    } catch {
      // Fall through to text parsing
    }
  }

  // 3. Explicit SPH / CYL labels: e.g. "SPH -1.25 CYL 0.50", "(-) B-N — SPH 1.25 / CYL 0.50", or "-b.n SPH 1.25 CYL 0.50"
  const sphMatch = code.match(/\bsph\s*[:=\-]?\s*([+-]?(?:plano|\d+(?:\.\d{1,2})?))/i);
  if (sphMatch) {
    const rawSphToken = sphMatch[1];
    const cylMatch = code.match(/\bcyl\s*[:=\-]?\s*([+-]?(?:plano|\d+(?:\.\d{1,2})?))/i);
    const rawCylToken = cylMatch ? cylMatch[1] : 'plano';
    const sheetId = detectSheetFromBarcodeText(code, rawSphToken, rawCylToken, data);
    const sph = normalizePower(rawSphToken.replace(/^[-+]/, ''));
    const cyl = normalizePower(rawCylToken.replace(/^[-+]/, '')) || 'plano';
    const sheet = data.sheets[sheetId];
    if (sheet && sheet.rows.includes(sph) && sheet.cols.includes(cyl)) {
      return { sheetId, sph, cyl };
    }
  }

  // 4. Shorthand optical pair: must clearly contain decimal, plano, or matched sheet prefix
  // (Never misinterpret plain numeric EAN-13/UPC barcodes like "6221034567890" as a power)
  const matchedSheetPrefix = findMatchingSheetId(data, code);
  const looksLikePower =
    /\bplano\b/i.test(code) ||
    /\./.test(code) ||
    /\bmix\b/i.test(code) ||
    /b-?n/i.test(code) ||
    Boolean(matchedSheetPrefix);
  if (!looksLikePower) return null;

  let cleaned = code;
  if (matchedSheetPrefix && data.sheets[matchedSheetPrefix]) {
    const escapedName = data.sheets[matchedSheetPrefix].name
      .trim()
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(escapedName, 'gi'), ' ');
  }
  cleaned = cleaned
    .replace(/\(\s*[-+]\s*\)\s*b-?n/gi, ' ')
    .replace(/\bb-?n\b/gi, ' ')
    .replace(/\bmix\b/gi, ' ')
    .replace(/[—–]/g, ' ')
    .trim();

  const tokens = cleaned.match(/[+-]?(?:plano|\d+(?:\.\d{1,2})?)/gi);
  if (!tokens || tokens.length === 0 || tokens.length > 2) return null;

  const rawSphToken = tokens[0];
  const rawCylToken = tokens[1] ?? 'plano';
  if (!/plano|\./i.test(rawSphToken) && (!tokens[1] || !/plano|\./i.test(rawCylToken))) {
    return null;
  }

  const sheetId = matchedSheetPrefix || detectSheetFromBarcodeText(code, rawSphToken, rawCylToken, data);
  const sph = normalizePower(rawSphToken.replace(/^[-+]/, ''));
  const cyl = normalizePower(rawCylToken.replace(/^[-+]/, '')) || 'plano';
  const sheet = data.sheets[sheetId];
  if (sheet && sheet.rows.includes(sph) && sheet.cols.includes(cyl)) {
    return { sheetId, sph, cyl };
  }

  return null;
}

export function resolveBarcodeLookup(
  data: InventoryData,
  rawCode: string,
): BarcodeLookupResult {
  const code = normalizeBarcodeValue(rawCode);
  if (!code) return { kind: 'invalid', code: '' };

  const orderedIds = getOrderedSheetIds(data);
  const thresholds = sanitizeLowThresholds(data.lowThresholds, orderedIds);
  const mapped = data.barcodes[code];
  if (mapped && data.sheets[mapped.s]) {
    const sheet = data.sheets[mapped.s];
    const qty = sheet?.q[cellKey(mapped.r, mapped.c)] || 0;
    const isFinished = data.finished.some(
      (f) => f.s === mapped.s && f.r === mapped.r && f.c === mapped.c,
    );
    return {
      kind: 'matched',
      source: 'mapping',
      code,
      sheetId: mapped.s,
      sph: mapped.r,
      cyl: mapped.c,
      qty,
      isFinished,
      lowThreshold: thresholds[mapped.s] ?? DEFAULT_SHEET_THRESHOLD,
    };
  }

  const structured = parseStructuredLensBarcode(code, data);
  if (structured && data.sheets[structured.sheetId]) {
    const sheet = data.sheets[structured.sheetId];
    const qty = sheet?.q[cellKey(structured.sph, structured.cyl)] || 0;
    const isFinished = data.finished.some(
      (f) =>
        f.s === structured.sheetId &&
        f.r === structured.sph &&
        f.c === structured.cyl,
    );
    return {
      kind: 'matched',
      source: 'structured',
      code,
      sheetId: structured.sheetId,
      sph: structured.sph,
      cyl: structured.cyl,
      qty,
      isFinished,
      lowThreshold: thresholds[structured.sheetId] ?? DEFAULT_SHEET_THRESHOLD,
    };
  }

  return { kind: 'unlinked', code };
}

export function linkBarcodeToLens(
  data: InventoryData,
  rawCode: string,
  sheetId: SheetId,
  sph: string,
  cyl: string,
  nowMs = Date.now(),
): { ok: boolean; nextData: InventoryData; mapping?: BarcodeMapping; error?: string } {
  const code = normalizeBarcodeValue(rawCode);
  if (!code) {
    return { ok: false, nextData: data, error: 'اكتب أو امسح كود باركود صالح أولاً' };
  }
  const sheet = data.sheets[sheetId];
  if (!sheet || !sheet.rows.includes(sph) || !sheet.cols.includes(cyl)) {
    return { ok: false, nextData: data, error: 'المقاس المحدد غير موجود في الجدول' };
  }
  const mapping: BarcodeMapping = {
    id: barcodeDocId(code),
    code,
    s: sheetId,
    r: sph,
    c: cyl,
    t: nowMs,
  };
  return {
    ok: true,
    mapping,
    nextData: {
      ...data,
      _t: nowMs,
      barcodes: {
        ...data.barcodes,
        [code]: mapping,
      },
    },
  };
}

export function formatFirebaseAuthError(
  error: unknown,
  currentHostname = '',
): AuthErrorDetails {
  const rawMessage = error instanceof Error ? error.message : String(error || '');
  const objCode =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const matchedCode = rawMessage.match(/\((auth\/[a-z0-9-]+)\)/i)?.[1] || '';
  const code = objCode || matchedCode || 'auth/unknown';
  const domain = currentHostname.trim() || 'localhost';

  if (code === 'auth/unauthorized-domain' || rawMessage.includes('auth/unauthorized-domain')) {
    return {
      code: 'auth/unauthorized-domain',
      isUnauthorizedDomain: true,
      isPopupIssue: false,
      domain,
      message: `هذا النطاق (${domain}) غير مضاف بعد ضمن الدومينات المصرح لها في Firebase Authentication.`,
    };
  }

  if (code === 'auth/popup-blocked') {
    return {
      code,
      isUnauthorizedDomain: false,
      isPopupIssue: true,
      domain,
      message: 'تم حظر نافذة تسجيل الدخول المنبثقة. اسمح للنوافذ المنبثقة في المتصفح أو استخدم خيار إعادة التوجيه.',
    };
  }

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      code,
      isUnauthorizedDomain: false,
      isPopupIssue: true,
      domain,
      message:
        'تم إغلاق نافذة تسجيل الدخول قبل إتمام العملية (أو قام المتصفح/مانع الإعلانات بإغلاقها تلقائيًا).',
    };
  }

  if (code === 'auth/network-request-failed') {
    return {
      code,
      isUnauthorizedDomain: false,
      isPopupIssue: false,
      domain,
      message: 'تعذر الاتصال بخدمة المصادقة. تحقق من اتصالك بالإنترنت ثم أعد المحاولة.',
    };
  }

  return {
    code,
    isUnauthorizedDomain: false,
    isPopupIssue: false,
    domain,
    message: rawMessage || 'تعذر تسجيل الدخول عبر Google',
  };
}

export const PENDING_REDIRECT_AUTH_KEY = 'lens_pending_redirect_auth';
const REDIRECT_PENDING_TTL_MS = 5 * 60 * 1000;

export function shouldFlagRedirectSessionLost(
  pendingTimestampRaw: string | null,
  hasUser: boolean,
  nowMs = Date.now(),
): boolean {
  if (hasUser || !pendingTimestampRaw) return false;
  const startedAt = Number(pendingTimestampRaw);
  if (!Number.isFinite(startedAt) || startedAt <= 0) return false;
  return nowMs - startedAt <= REDIRECT_PENDING_TTL_MS && startedAt <= nowMs + 60_000;
}

export function buildRedirectBlockedAuthError(currentHostname = ''): AuthErrorDetails {
  const domain = currentHostname.trim() || 'localhost';
  return {
    code: 'auth/redirect-storage-blocked',
    isUnauthorizedDomain: false,
    isPopupIssue: true,
    isRedirectStorageBlocked: true,
    domain,
    message:
      'تم إتمام تسجيل الدخول في Google لكن المتصفح حظر استلام الجلسة بعد إعادة التوجيه (بسبب حظر تخزين الطرف الثالث). استخدم تسجيل الدخول عبر النافذة المنبثقة بدلاً من إعادة التوجيه.',
  };
}

export const PENDING_SYNC_STORAGE_KEY = 'lens_pending_sync_v1';

export interface PendingSyncState {
  pending: boolean;
  uid: string | null;
  updatedAt: number;
  changesCount: number;
}

export function parsePendingSyncState(raw: string | null): PendingSyncState {
  if (!raw) {
    return { pending: false, uid: null, updatedAt: 0, changesCount: 0 };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PendingSyncState>;
    const pending = Boolean(parsed?.pending);
    const uid = typeof parsed?.uid === 'string' && parsed.uid ? parsed.uid : null;
    const updatedAt = Number(parsed?.updatedAt) || 0;
    const changesCount = Math.max(0, Math.floor(Number(parsed?.changesCount) || 0));
    return { pending, uid, updatedAt, changesCount };
  } catch {
    return { pending: false, uid: null, updatedAt: 0, changesCount: 0 };
  }
}

export function serializePendingSyncState(state: PendingSyncState): string {
  return JSON.stringify(state);
}

export function isOfflineOrNetworkError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  const code =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code.toLowerCase()
      : '';
  return (
    code.includes('unavailable') ||
    code.includes('network-request-failed') ||
    msg.includes('client is offline') ||
    msg.includes('offline') ||
    msg.includes('unavailable') ||
    msg.includes('failed to get document') ||
    msg.includes('network') ||
    msg.includes('fetch')
  );
}

export function computeLowStockAlerts(data: InventoryData): LowStockAlertItem[] {
  const orderedIds = getOrderedSheetIds(data);
  const thresholds = sanitizeLowThresholds(data.lowThresholds, orderedIds);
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
    const sheetOrder = orderedIds.indexOf(a.sheetId) - orderedIds.indexOf(b.sheetId);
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
      bySheet: {},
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
    bucket.bySheet[sale.s] = (bucket.bySheet[sale.s] || 0) + qty;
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
    const localMonth = toLocalYearMonth(sale.t);
    if (localMonth !== yearMonth) continue;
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

  // Compare only lenses that actually sold during this month. Newly added stock
  // has no sale history, so it must not be labeled as a slow seller.
  const slowMoving: MonthlySlowItem[] = Array.from(agg.entries())
    .sort((a, b) => a[1] - b[1])
    .slice(0, 15)
    .map(([key, sold]) => {
      const [s, r, c] = key.split('|');
      return { sheetId: s as SheetId, sph: r, cyl: c, sold };
    });

  return {
    fastMoving,
    slowMoving,
    totalSoldUnits,
    distinctSoldCount: agg.size,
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

export function parseLegacyOrCurrentBackup(rawJson: string): InventoryData {
  const parsed = JSON.parse(rawJson) as Partial<InventoryData>;
  if (!parsed || typeof parsed !== 'object' || !parsed.sheets) {
    throw new Error('تنسيق ملف النسخة الاحتياطية غير صالح');
  }

  const base = createInitialInventory();
  const nextSheets: Record<SheetId, LensSheet> = { ...base.sheets };
  const defaultRows = ['plano', ...makeAxisRange(0.25, 6, 0.25)];
  const defaultCols = ['plano', ...makeAxisRange(0.25, 4, 0.25)];

  for (const [sId, incomingSheet] of Object.entries(parsed.sheets)) {
    if (!isValidSheetIdFormat(sId)) continue;
    if (Object.keys(nextSheets).length >= MAX_SHEETS && !(sId in nextSheets)) continue;
    if (!incomingSheet || typeof incomingSheet !== 'object') continue;

    const fallbackSheet = base.sheets[sId] ?? {
      name: sId,
      rows: [...defaultRows],
      cols: [...defaultCols],
      q: {},
    };

    const rows = Array.isArray(incomingSheet.rows)
      ? incomingSheet.rows.map((r) => String(r).slice(0, 20)).slice(0, 100)
      : fallbackSheet.rows;
    const cols = Array.isArray(incomingSheet.cols)
      ? incomingSheet.cols.map((c) => String(c).slice(0, 20)).slice(0, 100)
      : fallbackSheet.cols;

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
          : fallbackSheet.name,
      rows: rows.length > 0 ? rows : fallbackSheet.rows,
      cols: cols.length > 0 ? cols : fallbackSheet.cols,
      q: cleanQ,
    };
  }

  const sheetOrder = getOrderedSheetIds({
    sheets: nextSheets,
    sheetOrder: Array.isArray(parsed.sheetOrder) ? parsed.sheetOrder : undefined,
  });

  const validSheetSet = new Set(sheetOrder);

  const finished: FinishedLens[] = Array.isArray(parsed.finished)
    ? parsed.finished
        .filter((f): f is FinishedLens => Boolean(f && validSheetSet.has(f.s) && f.r && f.c))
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
        .filter((x): x is SaleRecord => Boolean(x && isValidSheetIdFormat(x.s) && x.r && x.c && Number(x.n) > 0))
        .map((x) => ({
          s: x.s,
          r: String(x.r).slice(0, 20),
          c: String(x.c).slice(0, 20),
          n: Math.max(1, Math.floor(Number(x.n))),
          t: Number(x.t) || Date.now(),
        }))
    : [];

  const barcodes: Record<string, BarcodeMapping> = {};
  if (parsed.barcodes && typeof parsed.barcodes === 'object') {
    for (const [rawKey, entry] of Object.entries(parsed.barcodes)) {
      if (!entry || typeof entry !== 'object') continue;
      const code = normalizeBarcodeValue(String(entry.code || rawKey));
      if (!code || !validSheetSet.has(entry.s) || !entry.r || !entry.c) continue;
      barcodes[code] = {
        id: barcodeDocId(code),
        code,
        s: entry.s,
        r: String(entry.r).slice(0, 20),
        c: String(entry.c).slice(0, 20),
        t: Number(entry.t) || Date.now(),
      };
    }
  }

  return {
    sheets: nextSheets,
    sheetOrder,
    finished,
    sales,
    saleMode: typeof parsed.saleMode === 'boolean' ? parsed.saleMode : true,
    lowThresholds: sanitizeLowThresholds(parsed.lowThresholds, sheetOrder),
    barcodes,
    _t: typeof parsed._t === 'number' ? parsed._t : Date.now(),
  };
}

export function serializeBackup(data: InventoryData): string {
  const orderedIds = getOrderedSheetIds(data);
  const cleanBarcodes: Record<string, Omit<BarcodeMapping, 'id'>> = {};
  for (const [code, entry] of Object.entries(data.barcodes || {})) {
    if (!entry) continue;
    cleanBarcodes[code] = {
      code: entry.code,
      s: entry.s,
      r: entry.r,
      c: entry.c,
      t: entry.t,
    };
  }

  return JSON.stringify(
    {
      sheets: data.sheets,
      sheetOrder: orderedIds,
      finished: data.finished.map(({ s, r, c, t }) => ({ s, r, c, t })),
      sales: data.sales.map(({ t, s, r, c, n }) => ({ t, s, r, c, n })),
      saleMode: data.saleMode,
      lowThresholds: sanitizeLowThresholds(data.lowThresholds, orderedIds),
      barcodes: cleanBarcodes,
      _t: data._t || Date.now(),
    },
    null,
    2,
  );
}
