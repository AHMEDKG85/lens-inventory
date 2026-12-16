import type {
  FinishedLens,
  InventoryData,
  MovementKind,
  SaleRecord,
  SearchResultItem,
  SheetId,
} from '../../types/inventory';
import {
  cellKey,
  finishedDocId,
  makeSafeId,
  MAX_CELL_QTY,
  MAX_QUANTITIES_PER_SHEET,
  normalizeArabicDigits,
  normalizePower,
} from './constants';
import { getOrderedSheetIds } from './sheets';

export interface QuantityChangeOutcome {
  nextData: InventoryData;
  saleAdded: SaleRecord | null;
  finishedAdded: FinishedLens | null;
  finishedRemovedId: string | null;
  changed: boolean;
  error?: string;
  sheetId?: SheetId;
  sph?: string;
  cyl?: string;
  oldQty?: number;
  newQty?: number;
  hadOldEntry?: boolean;
  movementKind?: MovementKind;
}

export interface QuantityChangeOptions {
  movementKind?: MovementKind;
}

export function applyQuantityChange(
  data: InventoryData,
  sheetId: SheetId,
  sph: string,
  cyl: string,
  rawVal: string,
  nowMs = Date.now(),
  options?: QuantityChangeOptions,
): QuantityChangeOutcome {
  const sheet = data.sheets[sheetId];
  if (!sheet) {
    return {
      nextData: data,
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: false,
      error: 'الصفحة غير موجودة',
    };
  }
  const key = cellKey(sph, cyl);
  const hadOldEntry = key in sheet.q;
  const oldQty = sheet.q[key] || 0;
  const trimmed = normalizeArabicDigits(rawVal).trim();

  // Clearing cell means correction, not sale and not moving to finished
  if (trimmed === '') {
    if (!hadOldEntry) {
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
      sheetId,
      sph,
      cyl,
      oldQty,
      newQty: 0,
      hadOldEntry,
      movementKind: 'correction',
    };
  }

  if (!/^\d+$/.test(trimmed)) {
    return {
      nextData: data,
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: false,
      error: 'اكتب رقمًا صحيحًا (٠ أو أكبر)',
    };
  }

  const nextQty = Number(trimmed);
  if (!Number.isSafeInteger(nextQty) || nextQty < 0 || nextQty > MAX_CELL_QTY) {
    return {
      nextData: data,
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: false,
      error: 'الكمية يجب أن تكون بين 0 و 1,000,000',
    };
  }

  if (nextQty > 0 && !hadOldEntry && Object.keys(sheet.q).length >= MAX_QUANTITIES_PER_SHEET) {
    return {
      nextData: data,
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: false,
      error: `تم الوصول للحد الأقصى للمقاسات المسجلة في هذه الصفحة (${MAX_QUANTITIES_PER_SHEET})`,
    };
  }

  if (nextQty === oldQty && (nextQty > 0 || !hadOldEntry)) {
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
  const explicitKind = options?.movementKind;
  let effectiveKind: MovementKind | undefined = explicitKind;

  if (nextQty < oldQty) {
    const resolvedKind: MovementKind | null = explicitKind ?? (data.saleMode ? 'sale' : null);
    if (resolvedKind) {
      effectiveKind = resolvedKind;
      saleAdded = {
        id: makeSafeId('sale'),
        t: nowMs,
        s: sheetId,
        r: sph,
        c: cyl,
        n: oldQty - nextQty,
        kind: resolvedKind,
      };
      nextSales.push(saleAdded);
    }
  } else if (nextQty > oldQty && (explicitKind === 'receive' || explicitKind === 'return')) {
    effectiveKind = explicitKind;
    saleAdded = {
      id: makeSafeId('sale'),
      t: nowMs,
      s: sheetId,
      r: sph,
      c: cyl,
      n: nextQty - oldQty,
      kind: explicitKind,
    };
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
    sheetId,
    sph,
    cyl,
    oldQty,
    newQty: nextQty,
    hadOldEntry,
    movementKind: effectiveKind,
  };
}

export function applyStockDelta(
  data: InventoryData,
  sheetId: SheetId,
  sph: string,
  cyl: string,
  rawDelta: string | number,
  kind: 'receive' | 'return',
  nowMs = Date.now(),
): QuantityChangeOutcome {
  const sheet = data.sheets[sheetId];
  if (!sheet) {
    return {
      nextData: data,
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: false,
      error: 'الصفحة غير موجودة',
    };
  }
  const normalized = normalizeArabicDigits(String(rawDelta)).trim();
  if (!/^\d+$/.test(normalized)) {
    return {
      nextData: data,
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: false,
      error: 'اكتب عددًا صحيحًا أكبر من صفر',
    };
  }
  const delta = Number(normalized);
  if (!Number.isSafeInteger(delta) || delta <= 0) {
    return {
      nextData: data,
      saleAdded: null,
      finishedAdded: null,
      finishedRemovedId: null,
      changed: false,
      error: 'اكتب عددًا صحيحًا أكبر من صفر',
    };
  }
  const oldQty = sheet.q[cellKey(sph, cyl)] || 0;
  return applyQuantityChange(data, sheetId, sph, cyl, String(oldQty + delta), nowMs, {
    movementKind: kind,
  });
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
