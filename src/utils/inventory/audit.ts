import type { AuditSession, InventoryData, SheetId } from '../../types/inventory';
import {
  cellKey,
  makeSafeId,
  MAX_CELL_QTY,
  normalizeArabicDigits,
  powerOrder,
} from './constants';
import { applyQuantityChange, type QuantityChangeOutcome } from './quantities';
import { isValidSheetIdFormat } from './sheets';

export const MAX_AUDIT_SESSIONS = 30;

export interface AuditVarianceRow {
  key: string;
  sph: string;
  cyl: string;
  systemQty: number;
  actualQty: number | null;
  delta: number | null;
  status: 'uncounted' | 'matched' | 'shortage' | 'surplus';
}

export interface AuditVarianceSummary {
  totalPowers: number;
  countedCount: number;
  matchedCount: number;
  shortageCount: number;
  surplusCount: number;
  uncountedCount: number;
  variancesCount: number;
  rows: AuditVarianceRow[];
}

export function sanitizeAuditSession(raw: unknown): AuditSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(obj.id) ? obj.id : '';
  const sheetId = typeof obj.sheetId === 'string' ? obj.sheetId : '';
  if (!id || !isValidSheetIdFormat(sheetId)) return null;

  const sheetName =
    typeof obj.sheetName === 'string' && obj.sheetName.trim()
      ? obj.sheetName.trim().slice(0, 40)
      : sheetId;
  const status = obj.status === 'completed' ? 'completed' : 'in_progress';

  const counts: Record<string, number> = {};
  if (obj.counts && typeof obj.counts === 'object') {
    let entries = 0;
    for (const [k, v] of Object.entries(obj.counts as Record<string, unknown>)) {
      if (entries >= 2500) break;
      if (!k.includes('|')) continue;
      const n = Math.floor(Number(v));
      if (Number.isSafeInteger(n) && n >= 0 && n <= MAX_CELL_QTY) {
        counts[k] = n;
        entries += 1;
      }
    }
  }

  const startedAtMs = Number(obj.startedAtMs) || Date.now();
  const completedAtMs =
    status === 'completed' && Number(obj.completedAtMs) > 0
      ? Number(obj.completedAtMs)
      : undefined;

  return {
    id,
    sheetId,
    sheetName,
    status,
    counts,
    variancesCount: Math.max(0, Math.min(2500, Math.floor(Number(obj.variancesCount) || 0))),
    appliedToStock: Boolean(obj.appliedToStock),
    startedAtMs,
    ...(completedAtMs !== undefined ? { completedAtMs } : {}),
  };
}

export function computeAuditVariances(
  data: InventoryData,
  session: AuditSession,
): AuditVarianceSummary {
  const sheet = data.sheets[session.sheetId];
  const powerSet = new Set<string>();

  if (sheet) {
    for (const k of Object.keys(sheet.q)) {
      if ((sheet.q[k] || 0) > 0) powerSet.add(k);
    }
  }
  for (const k of Object.keys(session.counts)) {
    powerSet.add(k);
  }

  const rows: AuditVarianceRow[] = [];
  let countedCount = 0;
  let matchedCount = 0;
  let shortageCount = 0;
  let surplusCount = 0;
  let uncountedCount = 0;

  for (const key of powerSet) {
    const [sph, cyl] = key.split('|');
    if (!sph || !cyl) continue;
    const systemQty = Math.max(0, Math.floor(Number(sheet?.q[key]) || 0));
    const hasCount = Object.prototype.hasOwnProperty.call(session.counts, key);
    const actualQty = hasCount ? session.counts[key] : null;
    const delta = actualQty === null ? null : actualQty - systemQty;

    let status: AuditVarianceRow['status'] = 'uncounted';
    if (actualQty === null) {
      uncountedCount += 1;
    } else {
      countedCount += 1;
      if (delta === 0) {
        status = 'matched';
        matchedCount += 1;
      } else if ((delta ?? 0) < 0) {
        status = 'shortage';
        shortageCount += 1;
      } else {
        status = 'surplus';
        surplusCount += 1;
      }
    }

    rows.push({
      key,
      sph,
      cyl,
      systemQty,
      actualQty,
      delta,
      status,
    });
  }

  rows.sort((a, b) => {
    const sphDiff = powerOrder(a.sph) - powerOrder(b.sph);
    return sphDiff !== 0 ? sphDiff : powerOrder(a.cyl) - powerOrder(b.cyl);
  });

  return {
    totalPowers: rows.length,
    countedCount,
    matchedCount,
    shortageCount,
    surplusCount,
    uncountedCount,
    variancesCount: shortageCount + surplusCount,
    rows,
  };
}

export function createAuditSession(
  data: InventoryData,
  sheetId: SheetId,
  nowMs = Date.now(),
): { ok: boolean; session?: AuditSession; nextData: InventoryData; error?: string } {
  const sheet = data.sheets[sheetId];
  if (!sheet) {
    return { ok: false, nextData: data, error: 'الصفحة غير موجودة' };
  }

  const existingActive = (data.audits || []).find(
    (a) => a.status === 'in_progress' && a.sheetId === sheetId,
  );
  if (existingActive) {
    return { ok: true, session: existingActive, nextData: data };
  }

  const session: AuditSession = {
    id: makeSafeId('audit'),
    sheetId,
    sheetName: sheet.name.slice(0, 40) || sheetId,
    status: 'in_progress',
    counts: {},
    variancesCount: 0,
    appliedToStock: false,
    startedAtMs: nowMs,
  };

  const nextAudits = [session, ...(data.audits || [])].slice(0, MAX_AUDIT_SESSIONS);
  return {
    ok: true,
    session,
    nextData: {
      ...data,
      audits: nextAudits,
      _t: nowMs,
    },
  };
}

export function setAuditCellCount(
  data: InventoryData,
  auditId: string,
  sph: string,
  cyl: string,
  rawVal: string,
  nowMs = Date.now(),
): { ok: boolean; nextData: InventoryData; session?: AuditSession; error?: string } {
  const audits = data.audits || [];
  const target = audits.find((a) => a.id === auditId);
  if (!target) {
    return { ok: false, nextData: data, error: 'جلسة الجرد غير موجودة' };
  }
  if (target.status === 'completed') {
    return { ok: false, nextData: data, error: 'تم اعتماد الجلسة بالفعل ولا يمكن تعديلها' };
  }

  const trimmed = normalizeArabicDigits(rawVal).trim();
  const key = cellKey(sph, cyl);
  const nextCounts = { ...target.counts };

  if (trimmed === '') {
    if (!(key in nextCounts)) {
      return { ok: true, nextData: data, session: target };
    }
    delete nextCounts[key];
  } else {
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, nextData: data, error: 'اكتب رقمًا صحيحًا (٠ أو أكبر)' };
    }
    const qty = Number(trimmed);
    if (!Number.isSafeInteger(qty) || qty < 0 || qty > MAX_CELL_QTY) {
      return { ok: false, nextData: data, error: 'الكمية يجب أن تكون بين 0 و 1,000,000' };
    }
    if (nextCounts[key] === qty) {
      return { ok: true, nextData: data, session: target };
    }
    nextCounts[key] = qty;
  }

  const draftSession: AuditSession = {
    ...target,
    counts: nextCounts,
  };
  const summary = computeAuditVariances(data, draftSession);
  const updatedSession: AuditSession = {
    ...draftSession,
    variancesCount: summary.variancesCount,
  };

  return {
    ok: true,
    session: updatedSession,
    nextData: {
      ...data,
      audits: audits.map((a) => (a.id === auditId ? updatedSession : a)),
      _t: nowMs,
    },
  };
}

export function finalizeAndApplyAudit(
  data: InventoryData,
  auditId: string,
  applyChanges: boolean,
  nowMs = Date.now(),
): {
  ok: boolean;
  nextData: InventoryData;
  session?: AuditSession;
  appliedOutcomes: QuantityChangeOutcome[];
  error?: string;
} {
  const audits = data.audits || [];
  const target = audits.find((a) => a.id === auditId);
  if (!target) {
    return { ok: false, nextData: data, appliedOutcomes: [], error: 'جلسة الجرد غير موجودة' };
  }
  if (target.status === 'completed') {
    return { ok: false, nextData: data, appliedOutcomes: [], error: 'تم إغلاق هذه الجلسة مسبقًا' };
  }

  const summary = computeAuditVariances(data, target);
  let workingData: InventoryData = data;
  const appliedOutcomes: QuantityChangeOutcome[] = [];

  if (applyChanges) {
    for (const row of summary.rows) {
      if (row.actualQty === null || row.delta === 0) continue;
      const outcome = applyQuantityChange(
        workingData,
        target.sheetId,
        row.sph,
        row.cyl,
        String(row.actualQty),
        nowMs,
        { movementKind: 'correction' },
      );
      if (outcome.changed) {
        workingData = outcome.nextData;
        appliedOutcomes.push(outcome);
      }
    }
  }

  const completedSession: AuditSession = {
    ...target,
    status: 'completed',
    variancesCount: summary.variancesCount,
    appliedToStock: applyChanges,
    completedAtMs: nowMs,
  };

  return {
    ok: true,
    session: completedSession,
    appliedOutcomes,
    nextData: {
      ...workingData,
      audits: (workingData.audits || []).map((a) => (a.id === auditId ? completedSession : a)),
      _t: nowMs,
    },
  };
}

export function deleteAuditSession(
  data: InventoryData,
  auditId: string,
  nowMs = Date.now(),
): { ok: boolean; nextData: InventoryData } {
  const audits = data.audits || [];
  if (!audits.some((a) => a.id === auditId)) {
    return { ok: false, nextData: data };
  }
  return {
    ok: true,
    nextData: {
      ...data,
      audits: audits.filter((a) => a.id !== auditId),
      _t: nowMs,
    },
  };
}
