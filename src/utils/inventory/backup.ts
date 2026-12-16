import type {
  AuditSession,
  BarcodeMapping,
  FinishedLens,
  InventoryData,
  LensSheet,
  MovementKind,
  SaleRecord,
  SheetId,
} from '../../types/inventory';
import { MAX_AUDIT_SESSIONS, sanitizeAuditSession } from './audit';
import { barcodeDocId, normalizeBarcodeValue } from './barcode';
import { finishedDocId, makeSafeId, MAX_SHEETS } from './constants';
import {
  createInitialInventory,
  getOrderedSheetIds,
  isValidSheetIdFormat,
  makeAxisRange,
  sanitizeLowThresholds,
} from './sheets';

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

  const VALID_KINDS = new Set<MovementKind>(['sale', 'correction', 'damaged', 'return', 'receive']);
  const sales: SaleRecord[] = Array.isArray(parsed.sales)
    ? parsed.sales
        .filter((x): x is SaleRecord => Boolean(x && isValidSheetIdFormat(x.s) && x.r && x.c && Number(x.n) > 0))
        .map((x) => ({
          id: typeof x.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x.id) ? x.id : makeSafeId('sale'),
          s: x.s,
          r: String(x.r).slice(0, 20),
          c: String(x.c).slice(0, 20),
          n: Math.max(1, Math.floor(Number(x.n))),
          t: Number(x.t) || Date.now(),
          kind: x.kind && VALID_KINDS.has(x.kind) ? x.kind : 'sale',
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

  const audits: AuditSession[] = Array.isArray(parsed.audits)
    ? parsed.audits
        .map((a) => sanitizeAuditSession(a))
        .filter((a): a is AuditSession => Boolean(a && validSheetSet.has(a.sheetId)))
        .slice(0, MAX_AUDIT_SESSIONS)
    : [];

  return {
    sheets: nextSheets,
    sheetOrder,
    finished,
    sales,
    saleMode: typeof parsed.saleMode === 'boolean' ? parsed.saleMode : true,
    lowThresholds: sanitizeLowThresholds(parsed.lowThresholds, sheetOrder),
    barcodes,
    monthlySummaries:
      parsed.monthlySummaries && typeof parsed.monthlySummaries === 'object'
        ? parsed.monthlySummaries
        : undefined,
    ...(audits.length > 0 ? { audits } : {}),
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
      sales: data.sales.map(({ id, t, s, r, c, n, kind }) => ({
        ...(id ? { id } : {}),
        t,
        s,
        r,
        c,
        n,
        kind: kind ?? 'sale',
      })),
      saleMode: data.saleMode,
      lowThresholds: sanitizeLowThresholds(data.lowThresholds, orderedIds),
      barcodes: cleanBarcodes,
      ...(data.monthlySummaries ? { monthlySummaries: data.monthlySummaries } : {}),
      ...(data.audits && data.audits.length > 0 ? { audits: data.audits } : {}),
      _t: data._t || Date.now(),
    },
    null,
    2,
  );
}
