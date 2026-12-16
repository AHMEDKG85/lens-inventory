import type {
  AuditSession,
  BarcodeMapping,
  FinishedLens,
  InventoryData,
  LensSheet,
  SaleRecord,
  SheetId,
} from '../types/inventory';
import {
  barcodeDocId,
  finishedDocId,
  getOrderedSheetIds,
  isCoreSheetId,
  isValidSheetIdFormat,
  MAX_SHEETS,
} from '../utils/inventoryLogic';

export interface SheetUpdateDiff {
  sheetId: SheetId;
  sheet: LensSheet;
  metaChanged: boolean;
  upsertedCells: Array<{ key: string; qty: number }>;
  deletedCellKeys: string[];
}

export interface CloudSyncDiff {
  orderedIds: SheetId[];
  sheetsToCreate: Array<{ sheetId: SheetId; sheet: LensSheet }>;
  sheetsToUpdate: SheetUpdateDiff[];
  sheetsToDelete: SheetId[];
  finishedToCreate: Array<{ id: string; item: FinishedLens }>;
  finishedToDelete: string[];
  salesToCreate: Array<{ id: string; item: SaleRecord }>;
  barcodesToUpsert: Array<{ id: string; item: BarcodeMapping; existsInCloud: boolean }>;
  barcodesToDelete: string[];
  auditsToUpsert: Array<{ id: string; item: AuditSession; existsInCloud: boolean }>;
  auditsToDelete: string[];
}

function stringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function computeCloudSyncDiff(
  localData: InventoryData,
  cloudData: InventoryData,
  cloudSheetIds: string[],
  cloudFinishedIds: string[],
  cloudSaleIds: string[],
  cloudBarcodeIds: string[],
  cloudAuditIds: string[] = [],
): CloudSyncDiff {
  const orderedIds = getOrderedSheetIds(localData).slice(0, MAX_SHEETS);
  const existingSheetSet = new Set(cloudSheetIds);
  const nextSheetSet = new Set(orderedIds);

  const sheetsToCreate: Array<{ sheetId: SheetId; sheet: LensSheet }> = [];
  const sheetsToUpdate: SheetUpdateDiff[] = [];
  const sheetsToDelete: SheetId[] = [];

  for (const sheetId of orderedIds) {
    const localSheet = localData.sheets[sheetId];
    if (!localSheet) continue;

    if (!existingSheetSet.has(sheetId)) {
      sheetsToCreate.push({ sheetId, sheet: localSheet });
      continue;
    }

    const cloudSheet = cloudData.sheets[sheetId];
    const metaChanged =
      !cloudSheet ||
      cloudSheet.name !== localSheet.name ||
      !stringArraysEqual(cloudSheet.rows, localSheet.rows) ||
      !stringArraysEqual(cloudSheet.cols, localSheet.cols);

    const cloudQ = cloudSheet?.q || {};
    const localQ = localSheet.q || {};
    const upsertedCells: Array<{ key: string; qty: number }> = [];
    const deletedCellKeys: string[] = [];

    for (const [k, rawVal] of Object.entries(localQ)) {
      const qty = Math.floor(Number(rawVal) || 0);
      if (qty > 0 && cloudQ[k] !== qty) {
        upsertedCells.push({ key: k, qty });
      }
    }
    for (const k of Object.keys(cloudQ)) {
      const localVal = Math.floor(Number(localQ[k]) || 0);
      if (localVal <= 0) {
        deletedCellKeys.push(k);
      }
    }

    if (metaChanged || upsertedCells.length > 0 || deletedCellKeys.length > 0) {
      sheetsToUpdate.push({
        sheetId,
        sheet: localSheet,
        metaChanged,
        upsertedCells,
        deletedCellKeys,
      });
    }
  }

  for (const oldId of existingSheetSet) {
    if (!nextSheetSet.has(oldId) && !isCoreSheetId(oldId) && isValidSheetIdFormat(oldId)) {
      sheetsToDelete.push(oldId);
    }
  }

  // Diff finished docs deterministically by finishedDocId
  const cloudFinishedSet = new Set(cloudFinishedIds);
  const localFinishedIds = new Set<string>();
  const finishedToCreate: Array<{ id: string; item: FinishedLens }> = [];
  for (const item of localData.finished) {
    const id = item.id || finishedDocId(item.s, item.r, item.c);
    localFinishedIds.add(id);
    if (!cloudFinishedSet.has(id)) {
      finishedToCreate.push({ id, item });
    }
  }
  const finishedToDelete = cloudFinishedIds.filter((id) => !localFinishedIds.has(id));

  // Diff sales additively: create any local sales missing in cloud, never delete historical cloud sales
  const cloudSaleSet = new Set(cloudSaleIds);
  const salesToCreate: Array<{ id: string; item: SaleRecord }> = [];
  for (const item of localData.sales) {
    if (!item.id) continue;
    if (!cloudSaleSet.has(item.id)) {
      salesToCreate.push({ id: item.id, item });
    }
  }

  // Diff barcodes deterministically by barcodeDocId(code)
  const cloudBarcodeSet = new Set(cloudBarcodeIds);
  const cloudBarcodeById = new Map<string, BarcodeMapping>();
  for (const entry of Object.values(cloudData.barcodes || {})) {
    const id = entry.id || barcodeDocId(entry.code);
    cloudBarcodeById.set(id, entry);
  }
  const localBarcodeIds = new Set<string>();
  const barcodesToUpsert: Array<{
    id: string;
    item: BarcodeMapping;
    existsInCloud: boolean;
  }> = [];

  for (const item of Object.values(localData.barcodes || {})) {
    const id = item.id || barcodeDocId(item.code);
    localBarcodeIds.add(id);
    const prev = cloudBarcodeById.get(id);
    const existsInCloud = cloudBarcodeSet.has(id);
    if (
      !existsInCloud ||
      !prev ||
      prev.s !== item.s ||
      prev.r !== item.r ||
      prev.c !== item.c ||
      prev.code !== item.code
    ) {
      barcodesToUpsert.push({ id, item, existsInCloud });
    }
  }
  const barcodesToDelete = cloudBarcodeIds.filter((id) => !localBarcodeIds.has(id));

  // Diff audits deterministically by audit.id
  const cloudAuditSet = new Set(cloudAuditIds);
  const cloudAuditMap = new Map<string, AuditSession>();
  for (const a of cloudData.audits || []) {
    cloudAuditMap.set(a.id, a);
  }
  const localAuditIds = new Set<string>();
  const auditsToUpsert: Array<{ id: string; item: AuditSession; existsInCloud: boolean }> = [];
  for (const item of localData.audits || []) {
    localAuditIds.add(item.id);
    const existsInCloud = cloudAuditSet.has(item.id);
    const prev = cloudAuditMap.get(item.id);
    if (
      !existsInCloud ||
      !prev ||
      prev.status !== item.status ||
      prev.variancesCount !== item.variancesCount ||
      prev.appliedToStock !== item.appliedToStock ||
      prev.completedAtMs !== item.completedAtMs ||
      JSON.stringify(prev.counts) !== JSON.stringify(item.counts)
    ) {
      auditsToUpsert.push({ id: item.id, item, existsInCloud });
    }
  }
  const auditsToDelete = cloudAuditIds.filter((id) => !localAuditIds.has(id));

  return {
    orderedIds,
    sheetsToCreate,
    sheetsToUpdate,
    sheetsToDelete,
    finishedToCreate,
    finishedToDelete,
    salesToCreate,
    barcodesToUpsert,
    barcodesToDelete,
    auditsToUpsert,
    auditsToDelete,
  };
}
