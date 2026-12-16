import type {
  AxisType,
  BarcodeMapping,
  InventoryData,
  LensSheet,
  LowThresholds,
  SheetId,
  SheetTemplateType,
} from '../../types/inventory';
import {
  CORE_SHEET_IDS,
  DEFAULT_LOW_THRESHOLDS,
  DEFAULT_SHEET_THRESHOLD,
  finishedDocId,
  MAX_SHEETS,
  normalizePower,
  powerOrder,
  RESERVED_TAB_IDS,
  SHEET_IDS,
} from './constants';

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

function barcodeDocIdSlug(rawCode: string): string {
  const code = rawCode.trim();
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
      removedBarcodeIds.push(mapping.id || barcodeDocIdSlug(mapping.code));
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

export interface AxisMutationOutcome {
  ok: boolean;
  nextData: InventoryData;
  removedFinishedIds: string[];
  removedCellKeys?: string[];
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
    removedCellKeys: [],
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
  const removedCellKeys: string[] = [];
  for (const [key, qty] of Object.entries(sheet.q)) {
    const [r, c] = key.split('|');
    if ((axisType === 'row' ? r : c) !== normalized) {
      nextQ[key] = qty;
    } else {
      removedCellKeys.push(key);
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
    removedCellKeys,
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
