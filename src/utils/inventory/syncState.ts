import type {
  AuditSession,
  BarcodeMapping,
  FinishedLens,
  InventoryData,
  LensSheet,
  MonthlySummary,
  SaleRecord,
  SheetId,
} from '../../types/inventory';
import { MAX_AUDIT_SESSIONS } from './audit';
import { finishedDocId, makeSafeId, MAX_SHEETS } from './constants';
import { getOrderedSheetIds, isCoreSheetId, sanitizeLowThresholds } from './sheets';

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

export function hasMeaningfulLocalInventory(data: InventoryData): boolean {
  if (data.finished.length > 0 || data.sales.length > 0) return true;
  if (Object.keys(data.barcodes || {}).length > 0) return true;
  if ((data.audits || []).length > 0) return true;
  for (const [sId, sheet] of Object.entries(data.sheets || {})) {
    if (!isCoreSheetId(sId)) return true;
    if (Object.keys(sheet.q || {}).length > 0) return true;
  }
  return false;
}

/**
 * Merge local and cloud inventories:
 * - Stock quantities/sheets from Cloud win for shared sheets
 * - Union without duplicates for sales, finished lenses, barcodes, and newly added local custom sheets
 */
export function mergeLocalAndCloudInventory(
  local: InventoryData,
  cloud: InventoryData,
  nowMs = Date.now(),
): InventoryData {
  const mergedSheets: Record<SheetId, LensSheet> = {};
  const cloudOrder = getOrderedSheetIds(cloud);
  const localOrder = getOrderedSheetIds(local);

  for (const id of cloudOrder) {
    const cSheet = cloud.sheets[id];
    if (cSheet) {
      mergedSheets[id] = {
        name: cSheet.name,
        rows: [...cSheet.rows],
        cols: [...cSheet.cols],
        q: { ...cSheet.q },
      };
    }
  }

  const mergedOrder = [...cloudOrder];
  for (const id of localOrder) {
    if (!(id in mergedSheets) && Object.keys(mergedSheets).length < MAX_SHEETS) {
      const lSheet = local.sheets[id];
      if (lSheet) {
        mergedSheets[id] = {
          name: lSheet.name,
          rows: [...lSheet.rows],
          cols: [...lSheet.cols],
          q: { ...lSheet.q },
        };
        mergedOrder.push(id);
      }
    }
  }

  const finalOrder = getOrderedSheetIds({ sheets: mergedSheets, sheetOrder: mergedOrder });
  const mergedThresholds = sanitizeLowThresholds(
    { ...local.lowThresholds, ...cloud.lowThresholds },
    finalOrder,
  );

  const saleSeen = new Set<string>();
  const mergedSales: SaleRecord[] = [];
  for (const sale of [...cloud.sales, ...local.sales]) {
    if (!mergedSheets[sale.s]) continue;
    const dedupKey = sale.id
      ? `id:${sale.id}`
      : `sig:${sale.s}|${sale.r}|${sale.c}|${sale.t}|${sale.n}|${sale.kind ?? 'sale'}`;
    if (saleSeen.has(dedupKey)) continue;
    saleSeen.add(dedupKey);
    mergedSales.push({
      ...sale,
      id: sale.id || makeSafeId('sale'),
      kind: sale.kind ?? 'sale',
    });
  }
  mergedSales.sort((a, b) => b.t - a.t);

  const finMap = new Map<string, FinishedLens>();
  for (const item of [...local.finished, ...cloud.finished]) {
    if (!mergedSheets[item.s]) continue;
    const key = `${item.s}|${item.r}|${item.c}`;
    const existing = finMap.get(key);
    if (!existing || item.t > existing.t) {
      finMap.set(key, {
        ...item,
        id: item.id || finishedDocId(item.s, item.r, item.c),
      });
    }
  }
  const mergedFinished = Array.from(finMap.values()).sort((a, b) => b.t - a.t);

  const mergedBarcodes: Record<string, BarcodeMapping> = {};
  for (const [code, mapping] of Object.entries(local.barcodes || {})) {
    if (mergedSheets[mapping.s]) {
      mergedBarcodes[code] = { ...mapping };
    }
  }
  for (const [code, mapping] of Object.entries(cloud.barcodes || {})) {
    if (mergedSheets[mapping.s]) {
      mergedBarcodes[code] = { ...mapping };
    }
  }

  const mergedSummaries: Record<string, MonthlySummary> = {
    ...(local.monthlySummaries || {}),
    ...(cloud.monthlySummaries || {}),
  };

  const auditMap = new Map<string, AuditSession>();
  for (const a of [...(local.audits || []), ...(cloud.audits || [])]) {
    if (!mergedSheets[a.sheetId]) continue;
    const prev = auditMap.get(a.id);
    const prevTs = prev ? (prev.completedAtMs ?? prev.startedAtMs) : -1;
    const nextTs = a.completedAtMs ?? a.startedAtMs;
    if (!prev || nextTs >= prevTs) {
      auditMap.set(a.id, a);
    }
  }
  const mergedAudits = Array.from(auditMap.values())
    .sort((a, b) => b.startedAtMs - a.startedAtMs)
    .slice(0, MAX_AUDIT_SESSIONS);

  return {
    sheets: mergedSheets,
    sheetOrder: finalOrder,
    finished: mergedFinished,
    sales: mergedSales,
    saleMode: cloud.saleMode,
    lowThresholds: mergedThresholds,
    barcodes: mergedBarcodes,
    ...(Object.keys(mergedSummaries).length > 0 ? { monthlySummaries: mergedSummaries } : {}),
    ...(mergedAudits.length > 0 ? { audits: mergedAudits } : {}),
    _t: nowMs,
  };
}
