import type {
  BarcodeLookupResult,
  BarcodeMapping,
  InventoryData,
  SheetId,
} from '../../types/inventory';
import {
  ARABIC_DIGITS,
  cellKey,
  DEFAULT_SHEET_THRESHOLD,
  normalizePower,
} from './constants';
import { getOrderedSheetIds, sanitizeLowThresholds } from './sheets';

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

function findMatchingSheetId(data: InventoryData, hint: string): SheetId | null {
  const cleanHint = hint.trim().toLowerCase();
  if (!cleanHint) return null;

  const orderedIds = getOrderedSheetIds(data);
  for (const id of orderedIds) {
    const sheet = data.sheets[id];
    if (id.toLowerCase() === cleanHint || sheet.name.trim().toLowerCase() === cleanHint) {
      return id;
    }
  }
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

export function getLensQrCatalogItems(
  data: Pick<InventoryData, 'sheets'> & { sheetOrder?: SheetId[] },
): LensQrCatalogItem[] {
  const items: LensQrCatalogItem[] = [];
  for (const sheetId of getOrderedSheetIds(data)) {
    const sheet = data.sheets[sheetId];
    if (!sheet) continue;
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
): string {
  return JSON.stringify({
    s: sheetId,
    r: sph,
    c: cyl,
    ...(sheetName ? { name: sheetName } : {}),
    axes: { rows: 'SPH', columns: 'CYL' },
  });
}

export function parseStructuredLensBarcode(
  rawCode: string,
  data: InventoryData,
): { sheetId: SheetId; sph: string; cyl: string } | null {
  const code = normalizeBarcodeValue(rawCode);
  if (!code) return null;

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

  const sphMatch = code.match(/\bsph\s*[:=-]?\s*([+-]?(?:plano|\d+(?:\.\d{1,2})?))/i);
  if (sphMatch) {
    const rawSphToken = sphMatch[1];
    const cylMatch = code.match(/\bcyl\s*[:=-]?\s*([+-]?(?:plano|\d+(?:\.\d{1,2})?))/i);
    const rawCylToken = cylMatch ? cylMatch[1] : 'plano';
    const sheetId = detectSheetFromBarcodeText(code, rawSphToken, rawCylToken, data);
    const sph = normalizePower(rawSphToken.replace(/^[-+]/, ''));
    const cyl = normalizePower(rawCylToken.replace(/^[-+]/, '')) || 'plano';
    const sheet = data.sheets[sheetId];
    if (sheet && sheet.rows.includes(sph) && sheet.cols.includes(cyl)) {
      return { sheetId, sph, cyl };
    }
  }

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
