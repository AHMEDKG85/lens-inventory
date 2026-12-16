import type {
  AuditSession,
  AxisType,
  BarcodeMapping,
  FinishedLens,
  InventoryData,
  LensSheet,
  LowThresholds,
  MonthlySummary,
  MovementKind,
  SheetId,
} from '../types/inventory';
import {
  addAxisValue,
  type AddSheetOptions,
  addCustomSheet,
  applyQuantityChange,
  applyStockDelta,
  barcodeDocId,
  cellKey,
  computeMonthlySummariesFromSales,
  createAuditSession,
  deleteAuditSession,
  deleteCustomSheet,
  finalizeAndApplyAudit,
  finishedDocId,
  getOrderedSheetIds,
  linkBarcodeToLens,
  makeSafeId,
  markLensArrived,
  normalizeBarcodeValue,
  type QuantityChangeOutcome,
  removeAxisValue,
  renameSheet,
  sanitizeLowThresholds,
  setAuditCellCount,
} from '../utils/inventoryLogic';

export interface UndoEntry {
  id: string;
  label: string;
  sheetId: SheetId;
  sph: string;
  cyl: string;
  oldQty: number;
  hadOldEntry: boolean;
  newQty: number;
  saleIdAdded: string | null;
  finishedAddedId: string | null;
  finishedRestored: FinishedLens | null;
  createdAt: number;
}

export type CloudEffect =
  | {
      id: string;
      type: 'quantity';
      sheetId: SheetId;
      sph: string;
      cyl: string;
      oldQty: number;
      newQty: number;
      nextSheet: LensSheet;
      outcome: QuantityChangeOutcome;
      delta: number;
      isDelta: boolean;
    }
  | {
      id: string;
      type: 'undo';
      sheetId: SheetId;
      sph: string;
      cyl: string;
      restoreQty: number;
      currentQty: number;
      nextSheet: LensSheet;
      saleIdToDelete: string | null;
      finishedIdToDelete: string | null;
      finishedToRestore: FinishedLens | null;
    }
  | {
      id: string;
      type: 'saleMode';
      saleMode: boolean;
    }
  | {
      id: string;
      type: 'thresholds';
      lowThresholds: LowThresholds;
      sheetIds: SheetId[];
    }
  | {
      id: string;
      type: 'createSheet';
      sheetId: SheetId;
      sheet: LensSheet;
      sheetOrder: SheetId[];
      lowThresholds: LowThresholds;
    }
  | {
      id: string;
      type: 'renameSheet';
      sheetId: SheetId;
      name: string;
    }
  | {
      id: string;
      type: 'deleteSheet';
      sheetId: SheetId;
      sheetOrder: SheetId[];
      lowThresholds: LowThresholds;
      removedFinishedIds: string[];
      removedBarcodeIds: string[];
    }
  | {
      id: string;
      type: 'axis';
      sheetId: SheetId;
      nextSheet: LensSheet;
      removedFinishedIds: string[];
      removedCellKeys: string[];
    }
  | {
      id: string;
      type: 'restockFinished';
      sheetId: SheetId;
      sph: string;
      cyl: string;
      oldQty: number;
      newQty: number;
      nextSheet: LensSheet;
      finishedId: string;
    }
  | {
      id: string;
      type: 'dropFinished';
      finishedId: string;
    }
  | {
      id: string;
      type: 'linkBarcode';
      mapping: BarcodeMapping;
    }
  | {
      id: string;
      type: 'unlinkBarcode';
      barcodeId: string;
    }
  | {
      id: string;
      type: 'clearSales';
      saleIds: string[];
      summariesToSave: Record<string, MonthlySummary>;
    }
  | {
      id: string;
      type: 'upsertAudit';
      audit: AuditSession;
    }
  | {
      id: string;
      type: 'finalizeAudit';
      audit: AuditSession;
      appliedOutcomes: QuantityChangeOutcome[];
    }
  | {
      id: string;
      type: 'deleteAudit';
      auditId: string;
    };

export interface InventoryStoreState {
  data: InventoryData;
  undoEntry: UndoEntry | null;
  pendingEffects: CloudEffect[];
}

export type InventoryAction =
  | {
      type: 'SET_QUANTITY';
      sheetId: SheetId;
      sph: string;
      cyl: string;
      rawVal: string;
      movementKind?: MovementKind;
      nowMs?: number;
    }
  | {
      type: 'DELTA_QUANTITY';
      sheetId: SheetId;
      sph: string;
      cyl: string;
      delta: number;
      movementKind: 'sale' | 'receive' | 'return' | 'correction' | 'damaged';
      nowMs?: number;
    }
  | {
      type: 'UNDO_LAST';
      nowMs?: number;
    }
  | {
      type: 'DISMISS_UNDO';
    }
  | {
      type: 'TOGGLE_SALE_MODE';
      enabled: boolean;
      nowMs?: number;
    }
  | {
      type: 'UPDATE_THRESHOLD';
      sheetId: SheetId;
      value: number;
      nowMs?: number;
    }
  | {
      type: 'ADD_SHEET';
      options: AddSheetOptions;
      nowMs?: number;
    }
  | {
      type: 'RENAME_SHEET';
      sheetId: SheetId;
      name: string;
      nowMs?: number;
    }
  | {
      type: 'DELETE_SHEET';
      sheetId: SheetId;
      nowMs?: number;
    }
  | {
      type: 'ADD_AXIS';
      sheetId: SheetId;
      axisType: AxisType;
      val: string;
      nowMs?: number;
    }
  | {
      type: 'REMOVE_AXIS';
      sheetId: SheetId;
      axisType: AxisType;
      val: string;
      nowMs?: number;
    }
  | {
      type: 'MARK_ARRIVED';
      item: FinishedLens;
      qty: number;
      nowMs?: number;
    }
  | {
      type: 'DROP_FINISHED';
      item: FinishedLens;
      nowMs?: number;
    }
  | {
      type: 'LINK_BARCODE';
      rawCode: string;
      sheetId: SheetId;
      sph: string;
      cyl: string;
      nowMs?: number;
    }
  | {
      type: 'UNLINK_BARCODE';
      rawCode: string;
      nowMs?: number;
    }
  | {
      type: 'CLEAR_SALES';
      nowMs?: number;
    }
  | {
      type: 'START_AUDIT';
      sheetId: SheetId;
      nowMs?: number;
    }
  | {
      type: 'SET_AUDIT_COUNT';
      auditId: string;
      sph: string;
      cyl: string;
      rawVal: string;
      nowMs?: number;
    }
  | {
      type: 'FINALIZE_AUDIT';
      auditId: string;
      applyChanges: boolean;
      nowMs?: number;
    }
  | {
      type: 'DELETE_AUDIT';
      auditId: string;
      nowMs?: number;
    }
  | {
      type: 'REPLACE_DATA';
      nextData: InventoryData;
    }
  | {
      type: 'APPLY_CLOUD_UPDATER';
      updater: (prev: InventoryData) => InventoryData;
    }
  | {
      type: 'ACK_CLOUD_EFFECTS';
      effectIds: string[];
    };

function buildUndoLabel(
  sheetName: string,
  sph: string,
  cyl: string,
  oldQty: number,
  newQty: number,
  kind?: MovementKind,
): string {
  const coords = `${sheetName} (${sph}/${cyl})`;
  if (newQty === 0 && kind === 'correction') {
    return `مسح ${coords}`;
  }
  const diff = Math.abs(newQty - oldQty);
  if (newQty < oldQty) {
    if (kind === 'damaged') return `تلف ${diff} من ${coords}`;
    if (kind === 'correction') return `تصحيح ${coords} (${oldQty} ← ${newQty})`;
    return `بيع ${diff} من ${coords}`;
  }
  if (kind === 'receive') return `استلام +${diff} لـ ${coords}`;
  if (kind === 'return') return `مرتجع +${diff} لـ ${coords}`;
  return `تعديل ${coords} (${oldQty} ← ${newQty})`;
}

export function createInventoryStoreState(initialData: InventoryData): InventoryStoreState {
  return {
    data: initialData,
    undoEntry: null,
    pendingEffects: [],
  };
}

export function inventoryReducer(
  state: InventoryStoreState,
  action: InventoryAction,
): InventoryStoreState {
  switch (action.type) {
    case 'SET_QUANTITY': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = applyQuantityChange(
        state.data,
        action.sheetId,
        action.sph,
        action.cyl,
        action.rawVal,
        nowMs,
        action.movementKind ? { movementKind: action.movementKind } : undefined,
      );
      if (!outcome.changed) return state;

      const oldQty = outcome.oldQty ?? 0;
      const newQty = outcome.newQty ?? 0;
      const hadOldEntry = outcome.hadOldEntry ?? oldQty > 0;
      const finishedRestored = outcome.finishedRemovedId
        ? state.data.finished.find(
            (f) => f.s === action.sheetId && f.r === action.sph && f.c === action.cyl,
          ) || null
        : null;
      const sheetName = state.data.sheets[action.sheetId]?.name || action.sheetId;

      const undoEntry: UndoEntry = {
        id: makeSafeId('undo'),
        label: buildUndoLabel(sheetName, action.sph, action.cyl, oldQty, newQty, outcome.movementKind),
        sheetId: action.sheetId,
        sph: action.sph,
        cyl: action.cyl,
        oldQty,
        hadOldEntry,
        newQty,
        saleIdAdded: outcome.saleAdded?.id ?? null,
        finishedAddedId: outcome.finishedAdded?.id ?? null,
        finishedRestored,
        createdAt: nowMs,
      };

      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'quantity',
        sheetId: action.sheetId,
        sph: action.sph,
        cyl: action.cyl,
        oldQty,
        newQty,
        nextSheet: outcome.nextData.sheets[action.sheetId],
        outcome,
        delta: newQty - oldQty,
        isDelta: false,
      };

      return {
        data: outcome.nextData,
        undoEntry,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'DELTA_QUANTITY': {
      const nowMs = action.nowMs ?? Date.now();
      const sheet = state.data.sheets[action.sheetId];
      if (!sheet) return state;

      let outcome: QuantityChangeOutcome;
      if (action.delta > 0 && (action.movementKind === 'receive' || action.movementKind === 'return')) {
        outcome = applyStockDelta(
          state.data,
          action.sheetId,
          action.sph,
          action.cyl,
          action.delta,
          action.movementKind,
          nowMs,
        );
      } else {
        const currentQty = sheet.q[cellKey(action.sph, action.cyl)] || 0;
        const targetQty = Math.max(0, currentQty + action.delta);
        outcome = applyQuantityChange(
          state.data,
          action.sheetId,
          action.sph,
          action.cyl,
          String(targetQty),
          nowMs,
          { movementKind: action.movementKind },
        );
      }

      if (!outcome.changed) return state;

      const oldQty = outcome.oldQty ?? 0;
      const newQty = outcome.newQty ?? 0;
      const hadOldEntry = outcome.hadOldEntry ?? oldQty > 0;
      const finishedRestored = outcome.finishedRemovedId
        ? state.data.finished.find(
            (f) => f.s === action.sheetId && f.r === action.sph && f.c === action.cyl,
          ) || null
        : null;
      const sheetName = sheet.name || action.sheetId;

      const undoEntry: UndoEntry = {
        id: makeSafeId('undo'),
        label: buildUndoLabel(sheetName, action.sph, action.cyl, oldQty, newQty, outcome.movementKind),
        sheetId: action.sheetId,
        sph: action.sph,
        cyl: action.cyl,
        oldQty,
        hadOldEntry,
        newQty,
        saleIdAdded: outcome.saleAdded?.id ?? null,
        finishedAddedId: outcome.finishedAdded?.id ?? null,
        finishedRestored,
        createdAt: nowMs,
      };

      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'quantity',
        sheetId: action.sheetId,
        sph: action.sph,
        cyl: action.cyl,
        oldQty,
        newQty,
        nextSheet: outcome.nextData.sheets[action.sheetId],
        outcome,
        delta: newQty - oldQty,
        isDelta: true,
      };

      return {
        data: outcome.nextData,
        undoEntry,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'UNDO_LAST': {
      const undo = state.undoEntry;
      if (!undo) return state;
      const sheet = state.data.sheets[undo.sheetId];
      if (!sheet) {
        return { ...state, undoEntry: null };
      }

      const nowMs = action.nowMs ?? Date.now();
      const key = cellKey(undo.sph, undo.cyl);
      const currentQty = sheet.q[key] || 0;
      const nextQ = { ...sheet.q };
      if (undo.hadOldEntry && undo.oldQty > 0) {
        nextQ[key] = undo.oldQty;
      } else {
        delete nextQ[key];
      }

      const nextSales = undo.saleIdAdded
        ? state.data.sales.filter((s) => s.id !== undo.saleIdAdded)
        : state.data.sales;

      let nextFinished = [...state.data.finished];
      if (undo.finishedAddedId) {
        nextFinished = nextFinished.filter((f) => f.id !== undo.finishedAddedId);
      }
      if (
        undo.finishedRestored &&
        !nextFinished.some(
          (f) => f.s === undo.sheetId && f.r === undo.sph && f.c === undo.cyl,
        )
      ) {
        nextFinished.push(undo.finishedRestored);
      }

      const nextSheet: LensSheet = { ...sheet, q: nextQ };
      const nextData: InventoryData = {
        ...state.data,
        _t: nowMs,
        sheets: {
          ...state.data.sheets,
          [undo.sheetId]: nextSheet,
        },
        sales: nextSales,
        finished: nextFinished,
      };

      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'undo',
        sheetId: undo.sheetId,
        sph: undo.sph,
        cyl: undo.cyl,
        restoreQty: undo.hadOldEntry ? undo.oldQty : 0,
        currentQty,
        nextSheet,
        saleIdToDelete: undo.saleIdAdded,
        finishedIdToDelete: undo.finishedAddedId,
        finishedToRestore: undo.finishedRestored,
      };

      return {
        data: nextData,
        undoEntry: null,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'DISMISS_UNDO':
      return state.undoEntry ? { ...state, undoEntry: null } : state;

    case 'TOGGLE_SALE_MODE': {
      const nowMs = action.nowMs ?? Date.now();
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'saleMode',
        saleMode: action.enabled,
      };
      return {
        ...state,
        data: { ...state.data, saleMode: action.enabled, _t: nowMs },
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'UPDATE_THRESHOLD': {
      const nowMs = action.nowMs ?? Date.now();
      const orderedIds = getOrderedSheetIds(state.data);
      const nextThresholds = sanitizeLowThresholds(
        {
          ...state.data.lowThresholds,
          [action.sheetId]: action.value,
        },
        orderedIds,
      );
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'thresholds',
        lowThresholds: nextThresholds,
        sheetIds: orderedIds,
      };
      return {
        ...state,
        data: { ...state.data, lowThresholds: nextThresholds, _t: nowMs },
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'ADD_SHEET': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = addCustomSheet(state.data, action.options, nowMs);
      if (!outcome.ok || !outcome.newSheetId || !outcome.newSheet) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'createSheet',
        sheetId: outcome.newSheetId,
        sheet: outcome.newSheet,
        sheetOrder: outcome.nextData.sheetOrder,
        lowThresholds: outcome.nextData.lowThresholds,
      };
      return {
        ...state,
        data: outcome.nextData,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'RENAME_SHEET': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = renameSheet(state.data, action.sheetId, action.name, nowMs);
      if (!outcome.ok || !outcome.name) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'renameSheet',
        sheetId: action.sheetId,
        name: outcome.name,
      };
      return {
        ...state,
        data: outcome.nextData,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'DELETE_SHEET': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = deleteCustomSheet(state.data, action.sheetId, nowMs);
      if (!outcome.ok) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'deleteSheet',
        sheetId: action.sheetId,
        sheetOrder: outcome.nextData.sheetOrder,
        lowThresholds: outcome.nextData.lowThresholds,
        removedFinishedIds: outcome.removedFinishedIds,
        removedBarcodeIds: outcome.removedBarcodeIds,
      };
      return {
        data: outcome.nextData,
        undoEntry: null,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'ADD_AXIS': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = addAxisValue(state.data, action.sheetId, action.axisType, action.val, nowMs);
      if (!outcome.ok) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'axis',
        sheetId: action.sheetId,
        nextSheet: outcome.nextData.sheets[action.sheetId],
        removedFinishedIds: outcome.removedFinishedIds,
        removedCellKeys: outcome.removedCellKeys ?? [],
      };
      return {
        ...state,
        data: outcome.nextData,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'REMOVE_AXIS': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = removeAxisValue(state.data, action.sheetId, action.axisType, action.val, nowMs);
      if (!outcome.ok) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'axis',
        sheetId: action.sheetId,
        nextSheet: outcome.nextData.sheets[action.sheetId],
        removedFinishedIds: outcome.removedFinishedIds,
        removedCellKeys: outcome.removedCellKeys ?? [],
      };
      return {
        ...state,
        data: outcome.nextData,
        undoEntry: null,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'MARK_ARRIVED': {
      const nowMs = action.nowMs ?? Date.now();
      const oldQty = state.data.sheets[action.item.s]?.q[cellKey(action.item.r, action.item.c)] || 0;
      const outcome = markLensArrived(
        state.data,
        action.item.s,
        action.item.r,
        action.item.c,
        action.qty,
        nowMs,
      );
      if (!outcome.ok) return state;
      const docId = action.item.id || finishedDocId(action.item.s, action.item.r, action.item.c);
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'restockFinished',
        sheetId: action.item.s,
        sph: action.item.r,
        cyl: action.item.c,
        oldQty,
        newQty: action.qty,
        nextSheet: outcome.nextData.sheets[action.item.s],
        finishedId: docId,
      };
      return {
        ...state,
        data: outcome.nextData,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'DROP_FINISHED': {
      const nowMs = action.nowMs ?? Date.now();
      const docId = action.item.id || finishedDocId(action.item.s, action.item.r, action.item.c);
      const nextFinished = state.data.finished.filter(
        (f) => !(f.s === action.item.s && f.r === action.item.r && f.c === action.item.c),
      );
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'dropFinished',
        finishedId: docId,
      };
      return {
        ...state,
        data: { ...state.data, finished: nextFinished, _t: nowMs },
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'LINK_BARCODE': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = linkBarcodeToLens(
        state.data,
        action.rawCode,
        action.sheetId,
        action.sph,
        action.cyl,
        nowMs,
      );
      if (!outcome.ok || !outcome.mapping) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'linkBarcode',
        mapping: outcome.mapping,
      };
      return {
        ...state,
        data: outcome.nextData,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'UNLINK_BARCODE': {
      const nowMs = action.nowMs ?? Date.now();
      const code = normalizeBarcodeValue(action.rawCode);
      const existing = state.data.barcodes?.[code];
      if (!existing) return state;
      const barcodeId = existing.id || barcodeDocId(code);
      const nextBarcodes = { ...state.data.barcodes };
      delete nextBarcodes[code];
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'unlinkBarcode',
        barcodeId,
      };
      return {
        ...state,
        data: { ...state.data, barcodes: nextBarcodes, _t: nowMs },
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'CLEAR_SALES': {
      const nowMs = action.nowMs ?? Date.now();
      const saleIds = state.data.sales
        .map((s) => s.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      const nextSummaries = computeMonthlySummariesFromSales(
        state.data.sales,
        state.data.monthlySummaries,
        nowMs,
      );
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'clearSales',
        saleIds,
        summariesToSave: nextSummaries,
      };
      return {
        ...state,
        data: {
          ...state.data,
          sales: [],
          monthlySummaries: nextSummaries,
          _t: nowMs,
        },
        undoEntry: null,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'START_AUDIT': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = createAuditSession(state.data, action.sheetId, nowMs);
      if (!outcome.ok || !outcome.session || outcome.nextData === state.data) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'upsertAudit',
        audit: outcome.session,
      };
      return {
        ...state,
        data: outcome.nextData,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'SET_AUDIT_COUNT': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = setAuditCellCount(
        state.data,
        action.auditId,
        action.sph,
        action.cyl,
        action.rawVal,
        nowMs,
      );
      if (!outcome.ok || !outcome.session || outcome.nextData === state.data) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'upsertAudit',
        audit: outcome.session,
      };
      return {
        ...state,
        data: outcome.nextData,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'FINALIZE_AUDIT': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = finalizeAndApplyAudit(
        state.data,
        action.auditId,
        action.applyChanges,
        nowMs,
      );
      if (!outcome.ok || !outcome.session) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'finalizeAudit',
        audit: outcome.session,
        appliedOutcomes: outcome.appliedOutcomes,
      };
      return {
        ...state,
        data: outcome.nextData,
        undoEntry: null,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'DELETE_AUDIT': {
      const nowMs = action.nowMs ?? Date.now();
      const outcome = deleteAuditSession(state.data, action.auditId, nowMs);
      if (!outcome.ok) return state;
      const effect: CloudEffect = {
        id: makeSafeId('fx'),
        type: 'deleteAudit',
        auditId: action.auditId,
      };
      return {
        ...state,
        data: outcome.nextData,
        pendingEffects: [...state.pendingEffects, effect],
      };
    }

    case 'REPLACE_DATA':
      return {
        data: action.nextData,
        undoEntry: null,
        pendingEffects: [],
      };

    case 'APPLY_CLOUD_UPDATER':
      return {
        ...state,
        data: action.updater(state.data),
      };

    case 'ACK_CLOUD_EFFECTS': {
      if (action.effectIds.length === 0) return state;
      const ackSet = new Set(action.effectIds);
      return {
        ...state,
        pendingEffects: state.pendingEffects.filter((fx) => !ackSet.has(fx.id)),
      };
    }

    default:
      return state;
  }
}
