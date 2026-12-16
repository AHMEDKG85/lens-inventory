import {
  FieldPath,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  increment,
  onSnapshot,
  onSnapshotsInSync,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type QueryDocumentSnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AuditSession,
  BarcodeMapping,
  FinishedLens,
  InventoryData,
  LensSheet,
  LowThresholds,
  MonthlySummary,
  MovementKind,
  SaleRecord,
  SheetId,
} from '../types/inventory';
import {
  barcodeDocId,
  cellKey,
  createDefaultSheets,
  createInitialInventory,
  finishedDocId,
  getOrderedSheetIds,
  isCoreSheetId,
  isValidSheetIdFormat,
  makeSafeId,
  MAX_AUDIT_SESSIONS,
  MAX_QUANTITIES_PER_SHEET,
  MAX_SHEETS,
  SALES_LIVE_WINDOW_DAYS,
  sanitizeAuditSession,
  sanitizeLowThresholds,
  SHEET_IDS,
  type QuantityChangeOutcome,
} from '../utils/inventoryLogic';
import { computeCloudSyncDiff } from './cloudDiff';

const BATCH_CHUNK_LIMIT = 400;
const VALID_KINDS = new Set<MovementKind>(['sale', 'correction', 'damaged', 'return', 'receive']);

function throwCloudError(error: unknown, operationType: OperationType, path: string | null): never {
  handleFirestoreError(error, operationType, path);
}

function sanitizeQuantitiesMap(q: Record<string, number>): Record<string, number> {
  const clean: Record<string, number> = {};
  let count = 0;
  for (const [key, val] of Object.entries(q)) {
    if (count >= MAX_QUANTITIES_PER_SHEET) break;
    const n = Math.floor(Number(val) || 0);
    if (n > 0 && key.includes('|')) {
      clean[key] = n;
      count += 1;
    }
  }
  return clean;
}

function parseSaleDoc(docSnap: QueryDocumentSnapshot): SaleRecord | null {
  const d = docSnap.data();
  const sheetId = String(d.sheetId || '') as SheetId;
  if (!isValidSheetIdFormat(sheetId)) return null;
  const rawKind = typeof d.kind === 'string' ? (d.kind as MovementKind) : 'sale';
  return {
    id: docSnap.id,
    s: sheetId,
    r: String(d.sph || ''),
    c: String(d.cyl || ''),
    n: Math.max(1, Number(d.qty) || 1),
    t: Number(d.recordedAtMs) || Date.now(),
    kind: VALID_KINDS.has(rawKind) ? rawKind : 'sale',
  };
}

function parseSummaryDoc(docSnap: QueryDocumentSnapshot): MonthlySummary | null {
  const d = docSnap.data();
  const yearMonth = String(d.yearMonth || docSnap.id);
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) return null;
  const rawBySheet = d.bySheet && typeof d.bySheet === 'object' ? (d.bySheet as Record<string, unknown>) : {};
  const bySheet: Record<SheetId, number> = {};
  for (const [sId, count] of Object.entries(rawBySheet)) {
    if (isValidSheetIdFormat(sId)) {
      bySheet[sId] = Math.max(0, Math.floor(Number(count) || 0));
    }
  }
  return {
    yearMonth,
    totalSoldUnits: Math.max(0, Math.floor(Number(d.totalSoldUnits) || 0)),
    returnUnits: Math.max(0, Math.floor(Number(d.returnUnits) || 0)),
    distinctSoldCount: Math.max(0, Math.floor(Number(d.distinctSoldCount) || 0)),
    bySheet,
    updatedAtMs: Number(d.updatedAtMs) || Date.now(),
  };
}

function parseAuditDoc(docSnap: QueryDocumentSnapshot): AuditSession | null {
  const d = docSnap.data();
  return sanitizeAuditSession({
    id: docSnap.id,
    sheetId: d.sheetId,
    sheetName: d.sheetName,
    status: d.status,
    counts: d.counts,
    variancesCount: d.variancesCount,
    appliedToStock: d.appliedToStock,
    startedAtMs: d.startedAtMs,
    completedAtMs: d.completedAtMs,
  });
}

function buildAuditCreateDoc(uid: string, audit: AuditSession): Record<string, unknown> {
  return {
    ownerId: uid,
    auditId: audit.id,
    sheetId: audit.sheetId,
    sheetName: audit.sheetName.slice(0, 40) || audit.sheetId,
    status: audit.status,
    counts: audit.counts,
    variancesCount: Math.max(0, Math.min(2500, Math.floor(audit.variancesCount))),
    appliedToStock: Boolean(audit.appliedToStock),
    startedAtMs: audit.startedAtMs,
    ...(typeof audit.completedAtMs === 'number' && audit.completedAtMs > 0
      ? { completedAtMs: audit.completedAtMs }
      : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function buildAuditUpdateDoc(audit: AuditSession): Record<string, unknown> {
  return {
    status: audit.status,
    counts: audit.counts,
    variancesCount: Math.max(0, Math.min(2500, Math.floor(audit.variancesCount))),
    appliedToStock: Boolean(audit.appliedToStock),
    ...(typeof audit.completedAtMs === 'number' && audit.completedAtMs > 0
      ? { completedAtMs: audit.completedAtMs }
      : {}),
    updatedAt: serverTimestamp(),
  };
}

export async function bootstrapInventoryToCloud(uid: string, localData: InventoryData): Promise<void> {
  const rootPath = `inventories/${uid}`;
  try {
    const orderedIds = getOrderedSheetIds(localData).slice(0, MAX_SHEETS);
    const batch = writeBatch(db);
    const rootRef = doc(db, 'inventories', uid);

    batch.set(rootRef, {
      ownerId: uid,
      saleMode: Boolean(localData.saleMode),
      lowThresholds: sanitizeLowThresholds(localData.lowThresholds, orderedIds),
      sheetOrder: orderedIds,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const sheetId of orderedIds) {
      const sheet = localData.sheets[sheetId];
      if (!sheet) continue;
      const sheetRef = doc(db, 'inventories', uid, 'sheets', sheetId);
      batch.set(sheetRef, {
        ownerId: uid,
        sheetId,
        name: sheet.name.slice(0, 40) || sheetId,
        rows: sheet.rows.slice(0, 100),
        cols: sheet.cols.slice(0, 100),
        quantities: sanitizeQuantitiesMap(sheet.q),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();

    const extraOps: Array<
      | { type: 'finished'; item: FinishedLens }
      | { type: 'sale'; item: SaleRecord }
      | { type: 'barcode'; item: BarcodeMapping }
      | { type: 'summary'; item: MonthlySummary }
      | { type: 'audit'; item: AuditSession }
    > = [
      ...localData.finished.map((item) => ({ type: 'finished' as const, item })),
      ...localData.sales.map((item) => ({ type: 'sale' as const, item })),
      ...Object.values(localData.barcodes || {}).map((item) => ({
        type: 'barcode' as const,
        item,
      })),
      ...Object.values(localData.monthlySummaries || {}).map((item) => ({
        type: 'summary' as const,
        item,
      })),
      ...(localData.audits || []).map((item) => ({
        type: 'audit' as const,
        item,
      })),
    ];

    for (let i = 0; i < extraOps.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = extraOps.slice(i, i + BATCH_CHUNK_LIMIT);
      const chunkBatch = writeBatch(db);
      for (const entry of chunk) {
        if (entry.type === 'finished') {
          const f = entry.item;
          const id = finishedDocId(f.s, f.r, f.c);
          chunkBatch.set(doc(db, 'inventories', uid, 'finished', id), {
            ownerId: uid,
            sheetId: f.s,
            sph: f.r.slice(0, 20),
            cyl: f.c.slice(0, 20),
            recordedAtMs: Number(f.t) || Date.now(),
            createdAt: serverTimestamp(),
          });
        } else if (entry.type === 'sale') {
          const s = entry.item;
          const id = s.id || makeSafeId('sale');
          chunkBatch.set(doc(db, 'inventories', uid, 'sales', id), {
            ownerId: uid,
            sheetId: s.s,
            sph: s.r.slice(0, 20),
            cyl: s.c.slice(0, 20),
            qty: Math.max(1, Math.min(100000, Math.floor(s.n))),
            kind: s.kind ?? 'sale',
            recordedAtMs: Number(s.t) || Date.now(),
            createdAt: serverTimestamp(),
          });
        } else if (entry.type === 'barcode') {
          const b = entry.item;
          const id = barcodeDocId(b.code);
          chunkBatch.set(doc(db, 'inventories', uid, 'barcodes', id), {
            ownerId: uid,
            code: b.code.slice(0, 128),
            sheetId: b.s,
            sph: b.r.slice(0, 20),
            cyl: b.c.slice(0, 20),
            recordedAtMs: Number(b.t) || Date.now(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (entry.type === 'summary') {
          const sum = entry.item;
          chunkBatch.set(doc(db, 'inventories', uid, 'monthlySummaries', sum.yearMonth), {
            ownerId: uid,
            yearMonth: sum.yearMonth,
            totalSoldUnits: sum.totalSoldUnits,
            returnUnits: sum.returnUnits ?? 0,
            distinctSoldCount: sum.distinctSoldCount,
            bySheet: sum.bySheet,
            updatedAtMs: sum.updatedAtMs || Date.now(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const a = entry.item;
          chunkBatch.set(
            doc(db, 'inventories', uid, 'audits', a.id),
            buildAuditCreateDoc(uid, a),
          );
        }
      }
      await chunkBatch.commit();
    }
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, rootPath);
  }
}

export interface CloudSnapshotFetchResult {
  exists: boolean;
  data: InventoryData | null;
  sheetIds: string[];
  finishedIds: string[];
  saleIds: string[];
  barcodeIds: string[];
  auditIds: string[];
}

export async function fetchCloudInventorySnapshot(uid: string): Promise<CloudSnapshotFetchResult> {
  const rootPath = `inventories/${uid}`;
  try {
    const rootSnap = await getDoc(doc(db, 'inventories', uid));
    if (!rootSnap.exists()) {
      return {
        exists: false,
        data: null,
        sheetIds: [],
        finishedIds: [],
        saleIds: [],
        barcodeIds: [],
        auditIds: [],
      };
    }

    const cutoff90d = Date.now() - SALES_LIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    const [sheetsSnap, finishedSnap, salesSnap, barcodesSnap, summariesSnap, auditsSnap] =
      await Promise.all([
        getDocs(query(collection(db, 'inventories', uid, 'sheets'), where('ownerId', '==', uid))),
        getDocs(query(collection(db, 'inventories', uid, 'finished'), where('ownerId', '==', uid))),
        getDocs(
          query(
            collection(db, 'inventories', uid, 'sales'),
            where('ownerId', '==', uid),
            where('recordedAtMs', '>=', cutoff90d),
            orderBy('recordedAtMs', 'desc'),
          ),
        ),
        getDocs(query(collection(db, 'inventories', uid, 'barcodes'), where('ownerId', '==', uid))),
        getDocs(
          query(collection(db, 'inventories', uid, 'monthlySummaries'), where('ownerId', '==', uid)),
        ),
        getDocs(query(collection(db, 'inventories', uid, 'audits'), where('ownerId', '==', uid))),
      ]);

    const base = createInitialInventory();
    const defaults = createDefaultSheets();
    const rootData = rootSnap.data();

    const sheets: Record<SheetId, LensSheet> = { ...defaults };
    for (const docSnap of sheetsSnap.docs) {
      const d = docSnap.data();
      const sId = docSnap.id;
      if (!isValidSheetIdFormat(sId)) continue;
      const fallback = defaults[sId];
      sheets[sId] = {
        name: typeof d.name === 'string' && d.name ? d.name : fallback?.name || sId,
        rows:
          Array.isArray(d.rows) && d.rows.length
            ? (d.rows as string[])
            : fallback?.rows || ['plano'],
        cols:
          Array.isArray(d.cols) && d.cols.length
            ? (d.cols as string[])
            : fallback?.cols || ['plano'],
        q: d.quantities && typeof d.quantities === 'object' ? (d.quantities as Record<string, number>) : {},
      };
    }

    const incomingOrder = Array.isArray(rootData.sheetOrder)
      ? (rootData.sheetOrder as unknown[]).map(String).filter((id) => isValidSheetIdFormat(id))
      : base.sheetOrder;
    const sheetOrder = getOrderedSheetIds({ sheets, sheetOrder: incomingOrder });
    const lowThresholds = rootData.lowThresholds
      ? sanitizeLowThresholds(rootData.lowThresholds as Partial<Record<SheetId, unknown>>, sheetOrder)
      : sanitizeLowThresholds(base.lowThresholds, sheetOrder);

    const finished: FinishedLens[] = finishedSnap.docs
      .map((docSnap) => {
        const d = docSnap.data();
        return {
          id: docSnap.id,
          s: String(d.sheetId) as SheetId,
          r: String(d.sph),
          c: String(d.cyl),
          t: Number(d.recordedAtMs) || Date.now(),
        };
      })
      .filter((f) => isValidSheetIdFormat(f.s))
      .sort((a, b) => b.t - a.t);

    const sales: SaleRecord[] = salesSnap.docs
      .map(parseSaleDoc)
      .filter((s): s is SaleRecord => s !== null);

    const barcodes: Record<string, BarcodeMapping> = {};
    for (const docSnap of barcodesSnap.docs) {
      const d = docSnap.data();
      const sId = String(d.sheetId) as SheetId;
      const code = String(d.code || '').trim();
      if (!code || !isValidSheetIdFormat(sId)) continue;
      barcodes[code] = {
        id: docSnap.id,
        code,
        s: sId,
        r: String(d.sph),
        c: String(d.cyl),
        t: Number(d.recordedAtMs) || Date.now(),
      };
    }

    const monthlySummaries: Record<string, MonthlySummary> = {};
    for (const docSnap of summariesSnap.docs) {
      const parsed = parseSummaryDoc(docSnap);
      if (parsed) {
        monthlySummaries[parsed.yearMonth] = parsed;
      }
    }

    const audits: AuditSession[] = auditsSnap.docs
      .map(parseAuditDoc)
      .filter((a): a is AuditSession => a !== null)
      .sort((a, b) => b.startedAtMs - a.startedAtMs)
      .slice(0, MAX_AUDIT_SESSIONS);

    return {
      exists: true,
      data: {
        sheets,
        sheetOrder,
        finished,
        sales,
        saleMode: typeof rootData.saleMode === 'boolean' ? rootData.saleMode : true,
        lowThresholds,
        barcodes,
        ...(Object.keys(monthlySummaries).length > 0 ? { monthlySummaries } : {}),
        ...(audits.length > 0 ? { audits } : {}),
        _t: Date.now(),
      },
      sheetIds: sheetsSnap.docs.map((d) => d.id),
      finishedIds: finishedSnap.docs.map((d) => d.id),
      saleIds: salesSnap.docs.map((d) => d.id),
      barcodeIds: barcodesSnap.docs.map((d) => d.id),
      auditIds: auditsSnap.docs.map((d) => d.id),
    };
  } catch (error) {
    throwCloudError(error, OperationType.GET, rootPath);
  }
}

export interface CloudListenersCallbacks {
  onData: (updater: (prev: InventoryData) => InventoryData) => void;
  onReady: () => void;
  onMetadataChange?: (meta: { hasPendingWrites: boolean; fromCache: boolean }) => void;
  onError: (err: Error) => void;
}

export async function subscribeToCloudInventory(
  uid: string,
  localDataSnapshot: InventoryData,
  callbacks: CloudListenersCallbacks,
): Promise<Unsubscribe> {
  const rootPath = `inventories/${uid}`;
  const rootRef = doc(db, 'inventories', uid);

  try {
    const existingRoot = await getDoc(rootRef);
    if (!existingRoot.exists()) {
      await bootstrapInventoryToCloud(uid, localDataSnapshot);
    }
  } catch (error) {
    throwCloudError(error, OperationType.GET, rootPath);
  }

  let gotRoot = false;
  let gotSheets = false;
  let gotFinished = false;
  let gotSales = false;
  let gotBarcodes = false;
  let gotSummaries = false;
  let gotAudits = false;

  const pendingFlags = {
    root: false,
    sheets: false,
    finished: false,
    sales: false,
    barcodes: false,
    summaries: false,
    audits: false,
  };
  const cacheFlags = {
    root: false,
    sheets: false,
    finished: false,
    sales: false,
    barcodes: false,
    summaries: false,
    audits: false,
  };

  const emitMetadata = () => {
    const hasPendingWrites = Object.values(pendingFlags).some(Boolean);
    const fromCache = Object.values(cacheFlags).some(Boolean);
    callbacks.onMetadataChange?.({ hasPendingWrites, fromCache });
  };

  const checkReady = () => {
    if (gotRoot && gotSheets && gotFinished && gotSales && gotBarcodes && gotSummaries && gotAudits) {
      callbacks.onReady();
    }
  };

  const unsubInSync = onSnapshotsInSync(db, () => {
    emitMetadata();
  });

  const unsubRoot = onSnapshot(
    rootRef,
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.root = snap.metadata.hasPendingWrites;
      cacheFlags.root = snap.metadata.fromCache;
      emitMetadata();
      if (!snap.exists()) return;
      const d = snap.data();
      gotRoot = true;
      callbacks.onData((prev) => {
        const incomingOrder = Array.isArray(d.sheetOrder)
          ? (d.sheetOrder as unknown[])
              .map((id) => String(id))
              .filter((id) => isValidSheetIdFormat(id))
          : prev.sheetOrder;
        const nextOrder = getOrderedSheetIds({
          sheets: prev.sheets,
          sheetOrder: incomingOrder,
        });
        return {
          ...prev,
          saleMode: typeof d.saleMode === 'boolean' ? d.saleMode : prev.saleMode,
          sheetOrder: nextOrder,
          lowThresholds: d.lowThresholds
            ? sanitizeLowThresholds(
                d.lowThresholds as Partial<Record<SheetId, unknown>>,
                nextOrder,
              )
            : prev.lowThresholds,
          _t: Date.now(),
        };
      });
      checkReady();
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, rootPath);
      } catch (e) {
        callbacks.onError(e as Error);
      }
    },
  );

  const sheetsPath = `inventories/${uid}/sheets`;
  const unsubSheets = onSnapshot(
    query(collection(db, 'inventories', uid, 'sheets'), where('ownerId', '==', uid)),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.sheets = snap.metadata.hasPendingWrites;
      cacheFlags.sheets = snap.metadata.fromCache;
      emitMetadata();
      gotSheets = true;
      const defaults = createDefaultSheets();
      callbacks.onData((prev) => {
        const nextSheets: Record<SheetId, LensSheet> = {};
        for (const coreId of SHEET_IDS) {
          nextSheets[coreId] = prev.sheets[coreId] || defaults[coreId];
        }

        for (const docSnap of snap.docs) {
          const d = docSnap.data();
          const sId = docSnap.id;
          if (!isValidSheetIdFormat(sId)) continue;
          const fallback = defaults[sId];
          nextSheets[sId] = {
            name: typeof d.name === 'string' && d.name ? d.name : fallback?.name || sId,
            rows:
              Array.isArray(d.rows) && d.rows.length
                ? (d.rows as string[])
                : fallback?.rows || ['plano'],
            cols:
              Array.isArray(d.cols) && d.cols.length
                ? (d.cols as string[])
                : fallback?.cols || ['plano'],
            q:
              d.quantities && typeof d.quantities === 'object'
                ? (d.quantities as Record<string, number>)
                : {},
          };
        }

        const nextOrder = getOrderedSheetIds({
          sheets: nextSheets,
          sheetOrder: prev.sheetOrder,
        });
        return {
          ...prev,
          sheets: nextSheets,
          sheetOrder: nextOrder,
          lowThresholds: sanitizeLowThresholds(prev.lowThresholds, nextOrder),
          _t: Date.now(),
        };
      });
      checkReady();
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, sheetsPath);
      } catch (e) {
        callbacks.onError(e as Error);
      }
    },
  );

  const finishedPath = `inventories/${uid}/finished`;
  const unsubFinished = onSnapshot(
    query(collection(db, 'inventories', uid, 'finished'), where('ownerId', '==', uid)),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.finished = snap.metadata.hasPendingWrites;
      cacheFlags.finished = snap.metadata.fromCache;
      emitMetadata();
      gotFinished = true;
      const finishedList: FinishedLens[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            s: String(d.sheetId) as SheetId,
            r: String(d.sph),
            c: String(d.cyl),
            t: Number(d.recordedAtMs) || Date.now(),
          };
        })
        .filter((f) => isValidSheetIdFormat(f.s))
        .sort((a, b) => b.t - a.t);

      callbacks.onData((prev) => ({
        ...prev,
        finished: finishedList,
        _t: Date.now(),
      }));
      checkReady();
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, finishedPath);
      } catch (e) {
        callbacks.onError(e as Error);
      }
    },
  );

  const salesPath = `inventories/${uid}/sales`;
  const cutoff90d = Date.now() - SALES_LIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const unsubSales = onSnapshot(
    query(
      collection(db, 'inventories', uid, 'sales'),
      where('ownerId', '==', uid),
      where('recordedAtMs', '>=', cutoff90d),
      orderBy('recordedAtMs', 'desc'),
    ),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.sales = snap.metadata.hasPendingWrites;
      cacheFlags.sales = snap.metadata.fromCache;
      emitMetadata();
      gotSales = true;
      const salesList: SaleRecord[] = snap.docs
        .map(parseSaleDoc)
        .filter((s): s is SaleRecord => s !== null);

      callbacks.onData((prev) => ({
        ...prev,
        sales: salesList,
        _t: Date.now(),
      }));
      checkReady();
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, salesPath);
      } catch (e) {
        callbacks.onError(e as Error);
      }
    },
  );

  const barcodesPath = `inventories/${uid}/barcodes`;
  const unsubBarcodes = onSnapshot(
    query(collection(db, 'inventories', uid, 'barcodes'), where('ownerId', '==', uid)),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.barcodes = snap.metadata.hasPendingWrites;
      cacheFlags.barcodes = snap.metadata.fromCache;
      emitMetadata();
      gotBarcodes = true;
      const nextBarcodes: Record<string, BarcodeMapping> = {};
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        const sId = String(d.sheetId) as SheetId;
        const code = String(d.code || '').trim();
        if (!code || !isValidSheetIdFormat(sId)) continue;
        nextBarcodes[code] = {
          id: docSnap.id,
          code,
          s: sId,
          r: String(d.sph),
          c: String(d.cyl),
          t: Number(d.recordedAtMs) || Date.now(),
        };
      }

      callbacks.onData((prev) => ({
        ...prev,
        barcodes: nextBarcodes,
        _t: Date.now(),
      }));
      checkReady();
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, barcodesPath);
      } catch (e) {
        callbacks.onError(e as Error);
      }
    },
  );

  const unsubSummaries = onSnapshot(
    query(collection(db, 'inventories', uid, 'monthlySummaries'), where('ownerId', '==', uid)),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.summaries = snap.metadata.hasPendingWrites;
      cacheFlags.summaries = snap.metadata.fromCache;
      emitMetadata();
      gotSummaries = true;
      const nextSummaries: Record<string, MonthlySummary> = {};
      for (const docSnap of snap.docs) {
        const parsed = parseSummaryDoc(docSnap);
        if (parsed) nextSummaries[parsed.yearMonth] = parsed;
      }
      callbacks.onData((prev) => ({
        ...prev,
        ...(Object.keys(nextSummaries).length > 0 ? { monthlySummaries: nextSummaries } : {}),
        _t: Date.now(),
      }));
      checkReady();
    },
    (error) => {
      // If rules aren't deployed yet on an older project, fail soft for summaries instead of breaking live sync
      console.warn('Monthly summaries subscription error:', error);
      gotSummaries = true;
      checkReady();
    },
  );

  const unsubAudits = onSnapshot(
    query(collection(db, 'inventories', uid, 'audits'), where('ownerId', '==', uid)),
    { includeMetadataChanges: true },
    (snap) => {
      pendingFlags.audits = snap.metadata.hasPendingWrites;
      cacheFlags.audits = snap.metadata.fromCache;
      emitMetadata();
      gotAudits = true;
      const auditsList: AuditSession[] = snap.docs
        .map(parseAuditDoc)
        .filter((a): a is AuditSession => a !== null)
        .sort((a, b) => b.startedAtMs - a.startedAtMs)
        .slice(0, MAX_AUDIT_SESSIONS);
      callbacks.onData((prev) => ({
        ...prev,
        audits: auditsList,
        _t: Date.now(),
      }));
      checkReady();
    },
    (error) => {
      console.warn('Audits subscription error:', error);
      gotAudits = true;
      checkReady();
    },
  );

  return () => {
    unsubInSync();
    unsubRoot();
    unsubSheets();
    unsubFinished();
    unsubSales();
    unsubBarcodes();
    unsubSummaries();
    unsubAudits();
  };
}

export async function syncCreateCustomSheet(
  uid: string,
  sheetId: SheetId,
  sheet: LensSheet,
  sheetOrder: SheetId[],
  lowThresholds: LowThresholds,
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const cleanOrder = sheetOrder.filter((id) => isValidSheetIdFormat(id)).slice(0, MAX_SHEETS);
    const batch = writeBatch(db);
    batch.update(doc(db, 'inventories', uid), {
      sheetOrder: cleanOrder,
      lowThresholds: sanitizeLowThresholds(lowThresholds, cleanOrder),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'inventories', uid, 'sheets', sheetId), {
      ownerId: uid,
      sheetId,
      name: sheet.name.slice(0, 40) || sheetId,
      rows: sheet.rows.slice(0, 100),
      cols: sheet.cols.slice(0, 100),
      quantities: sanitizeQuantitiesMap(sheet.q),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    throwCloudError(error, OperationType.CREATE, path);
  }
}

export async function syncRenameSheet(
  uid: string,
  sheetId: SheetId,
  name: string,
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    await updateDoc(doc(db, 'inventories', uid, 'sheets', sheetId), {
      name: name.trim().slice(0, 40) || sheetId,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    throwCloudError(error, OperationType.UPDATE, path);
  }
}

export async function syncDeleteCustomSheet(
  uid: string,
  sheetId: SheetId,
  sheetOrder: SheetId[],
  lowThresholds: LowThresholds,
  removedFinishedIds: string[],
  removedBarcodeIds: string[],
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const cleanOrder = sheetOrder.filter((id) => isValidSheetIdFormat(id)).slice(0, MAX_SHEETS);
    const batch = writeBatch(db);
    batch.update(doc(db, 'inventories', uid), {
      sheetOrder: cleanOrder,
      lowThresholds: sanitizeLowThresholds(lowThresholds, cleanOrder),
      updatedAt: serverTimestamp(),
    });
    batch.delete(doc(db, 'inventories', uid, 'sheets', sheetId));
    await batch.commit();

    const extraDeletes: Array<{ col: 'finished' | 'barcodes'; id: string }> = [
      ...removedFinishedIds.map((id) => ({ col: 'finished' as const, id })),
      ...removedBarcodeIds.map((id) => ({ col: 'barcodes' as const, id })),
    ];
    for (let i = 0; i < extraDeletes.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = extraDeletes.slice(i, i + BATCH_CHUNK_LIMIT);
      const delBatch = writeBatch(db);
      for (const entry of chunk) {
        delBatch.delete(doc(db, 'inventories', uid, entry.col, entry.id));
      }
      await delBatch.commit();
    }
  } catch (error) {
    throwCloudError(error, OperationType.DELETE, path);
  }
}

export async function syncQuantityMutation(
  uid: string,
  sheetId: SheetId,
  sph: string,
  cyl: string,
  newQty: number,
  delta: number,
  isDelta: boolean,
  outcome: QuantityChangeOutcome,
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const batch = writeBatch(db);
    const sheetRef = doc(db, 'inventories', uid, 'sheets', sheetId);
    const key = cellKey(sph, cyl);
    const qtyField = new FieldPath('quantities', key);

    if (newQty <= 0) {
      batch.update(
        sheetRef,
        qtyField,
        deleteField(),
        new FieldPath('updatedAt'),
        serverTimestamp(),
      );
    } else if (
      (isDelta ||
        outcome.movementKind === 'sale' ||
        outcome.movementKind === 'receive' ||
        outcome.movementKind === 'return' ||
        outcome.movementKind === 'damaged') &&
      delta !== 0
    ) {
      batch.update(
        sheetRef,
        qtyField,
        increment(delta),
        new FieldPath('updatedAt'),
        serverTimestamp(),
      );
    } else {
      batch.update(
        sheetRef,
        qtyField,
        newQty,
        new FieldPath('updatedAt'),
        serverTimestamp(),
      );
    }

    if (outcome.saleAdded) {
      const s = outcome.saleAdded;
      const saleId = s.id || makeSafeId('sale');
      batch.set(doc(db, 'inventories', uid, 'sales', saleId), {
        ownerId: uid,
        sheetId: s.s,
        sph: s.r.slice(0, 20),
        cyl: s.c.slice(0, 20),
        qty: Math.max(1, Math.min(100000, Math.floor(s.n))),
        kind: s.kind ?? 'sale',
        recordedAtMs: s.t,
        createdAt: serverTimestamp(),
      });
    }

    if (outcome.finishedAdded) {
      const f = outcome.finishedAdded;
      const fId = finishedDocId(f.s, f.r, f.c);
      batch.set(doc(db, 'inventories', uid, 'finished', fId), {
        ownerId: uid,
        sheetId: f.s,
        sph: f.r.slice(0, 20),
        cyl: f.c.slice(0, 20),
        recordedAtMs: f.t,
        createdAt: serverTimestamp(),
      });
    }

    if (outcome.finishedRemovedId) {
      batch.delete(doc(db, 'inventories', uid, 'finished', outcome.finishedRemovedId));
    }

    await batch.commit();
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}

export async function syncUndoMutation(
  uid: string,
  sheetId: SheetId,
  sph: string,
  cyl: string,
  restoreQty: number,
  currentQty: number,
  saleIdToDelete: string | null,
  finishedIdToDelete: string | null,
  finishedToRestore: FinishedLens | null,
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const batch = writeBatch(db);
    const sheetRef = doc(db, 'inventories', uid, 'sheets', sheetId);
    const qtyField = new FieldPath('quantities', cellKey(sph, cyl));

    if (restoreQty <= 0) {
      batch.update(
        sheetRef,
        qtyField,
        deleteField(),
        new FieldPath('updatedAt'),
        serverTimestamp(),
      );
    } else if (currentQty > 0 && restoreQty !== currentQty) {
      batch.update(
        sheetRef,
        qtyField,
        increment(restoreQty - currentQty),
        new FieldPath('updatedAt'),
        serverTimestamp(),
      );
    } else {
      batch.update(
        sheetRef,
        qtyField,
        restoreQty,
        new FieldPath('updatedAt'),
        serverTimestamp(),
      );
    }

    if (saleIdToDelete) {
      batch.delete(doc(db, 'inventories', uid, 'sales', saleIdToDelete));
    }

    if (finishedIdToDelete) {
      batch.delete(doc(db, 'inventories', uid, 'finished', finishedIdToDelete));
    }

    if (finishedToRestore) {
      const fId =
        finishedToRestore.id ||
        finishedDocId(finishedToRestore.s, finishedToRestore.r, finishedToRestore.c);
      batch.set(doc(db, 'inventories', uid, 'finished', fId), {
        ownerId: uid,
        sheetId: finishedToRestore.s,
        sph: finishedToRestore.r.slice(0, 20),
        cyl: finishedToRestore.c.slice(0, 20),
        recordedAtMs: finishedToRestore.t,
        createdAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}

export async function pushLocalInventoryToCloud(
  uid: string,
  localData: InventoryData,
): Promise<void> {
  const rootPath = `inventories/${uid}`;
  try {
    const snapshot = await fetchCloudInventorySnapshot(uid);
    if (!snapshot.exists || !snapshot.data) {
      await bootstrapInventoryToCloud(uid, localData);
      return;
    }

    const diff = computeCloudSyncDiff(
      localData,
      snapshot.data,
      snapshot.sheetIds,
      snapshot.finishedIds,
      snapshot.saleIds,
      snapshot.barcodeIds,
      snapshot.auditIds,
    );

    const rootBatch = writeBatch(db);
    rootBatch.update(doc(db, 'inventories', uid), {
      saleMode: Boolean(localData.saleMode),
      lowThresholds: sanitizeLowThresholds(localData.lowThresholds, diff.orderedIds),
      sheetOrder: diff.orderedIds,
      updatedAt: serverTimestamp(),
    });

    for (const { sheetId, sheet } of diff.sheetsToCreate) {
      rootBatch.set(doc(db, 'inventories', uid, 'sheets', sheetId), {
        ownerId: uid,
        sheetId,
        name: sheet.name.slice(0, 40) || sheetId,
        rows: sheet.rows.slice(0, 100),
        cols: sheet.cols.slice(0, 100),
        quantities: sanitizeQuantitiesMap(sheet.q),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    for (const oldId of diff.sheetsToDelete) {
      rootBatch.delete(doc(db, 'inventories', uid, 'sheets', oldId));
    }
    await rootBatch.commit();

    // Update only modified/added/deleted cells and metadata per sheet using FieldPath
    for (const sheetDiff of diff.sheetsToUpdate) {
      const sheetRef = doc(db, 'inventories', uid, 'sheets', sheetDiff.sheetId);
      const args: Array<string | FieldPath | unknown> = [];
      if (sheetDiff.metaChanged) {
        args.push(
          new FieldPath('name'),
          sheetDiff.sheet.name.slice(0, 40) || sheetDiff.sheetId,
          new FieldPath('rows'),
          sheetDiff.sheet.rows.slice(0, 100),
          new FieldPath('cols'),
          sheetDiff.sheet.cols.slice(0, 100),
        );
      }

      const cellOps: Array<{ key: string; value: number | ReturnType<typeof deleteField> }> = [
        ...sheetDiff.upsertedCells.map((c) => ({ key: c.key, value: c.qty })),
        ...sheetDiff.deletedCellKeys.map((key) => ({ key, value: deleteField() })),
      ];

      if (cellOps.length === 0 && args.length > 0) {
        args.push(new FieldPath('updatedAt'), serverTimestamp());
        await (updateDoc as (...params: unknown[]) => Promise<void>)(sheetRef, ...args);
      } else {
        for (let i = 0; i < cellOps.length; i += 300) {
          const chunk = cellOps.slice(i, i + 300);
          const chunkArgs: Array<string | FieldPath | unknown> = i === 0 ? [...args] : [];
          for (const op of chunk) {
            chunkArgs.push(new FieldPath('quantities', op.key), op.value);
          }
          chunkArgs.push(new FieldPath('updatedAt'), serverTimestamp());
          await (updateDoc as (...params: unknown[]) => Promise<void>)(sheetRef, ...chunkArgs);
        }
      }
    }

    // Apply finished, sales (additive), barcodes, and monthly summaries in chunked batches
    const batchOps: Array<() => (b: ReturnType<typeof writeBatch>) => void> = [];

    for (const { id, item } of diff.finishedToCreate) {
      batchOps.push(() => (b) => {
        b.set(doc(db, 'inventories', uid, 'finished', id), {
          ownerId: uid,
          sheetId: item.s,
          sph: item.r.slice(0, 20),
          cyl: item.c.slice(0, 20),
          recordedAtMs: Number(item.t) || Date.now(),
          createdAt: serverTimestamp(),
        });
      });
    }
    for (const id of diff.finishedToDelete) {
      batchOps.push(() => (b) => {
        b.delete(doc(db, 'inventories', uid, 'finished', id));
      });
    }
    for (const { id, item } of diff.salesToCreate) {
      batchOps.push(() => (b) => {
        b.set(doc(db, 'inventories', uid, 'sales', id), {
          ownerId: uid,
          sheetId: item.s,
          sph: item.r.slice(0, 20),
          cyl: item.c.slice(0, 20),
          qty: Math.max(1, Math.min(100000, Math.floor(item.n))),
          kind: item.kind ?? 'sale',
          recordedAtMs: Number(item.t) || Date.now(),
          createdAt: serverTimestamp(),
        });
      });
    }
    for (const { id, item, existsInCloud } of diff.barcodesToUpsert) {
      batchOps.push(() => (b) => {
        const ref = doc(db, 'inventories', uid, 'barcodes', id);
        if (existsInCloud) {
          b.update(ref, {
            sheetId: item.s,
            sph: item.r.slice(0, 20),
            cyl: item.c.slice(0, 20),
            recordedAtMs: Number(item.t) || Date.now(),
            updatedAt: serverTimestamp(),
          });
        } else {
          b.set(ref, {
            ownerId: uid,
            code: item.code.slice(0, 128),
            sheetId: item.s,
            sph: item.r.slice(0, 20),
            cyl: item.c.slice(0, 20),
            recordedAtMs: Number(item.t) || Date.now(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      });
    }
    for (const id of diff.barcodesToDelete) {
      batchOps.push(() => (b) => {
        b.delete(doc(db, 'inventories', uid, 'barcodes', id));
      });
    }
    for (const sum of Object.values(localData.monthlySummaries || {})) {
      batchOps.push(() => (b) => {
        b.set(doc(db, 'inventories', uid, 'monthlySummaries', sum.yearMonth), {
          ownerId: uid,
          yearMonth: sum.yearMonth,
          totalSoldUnits: sum.totalSoldUnits,
          returnUnits: sum.returnUnits ?? 0,
          distinctSoldCount: sum.distinctSoldCount,
          bySheet: sum.bySheet,
          updatedAtMs: sum.updatedAtMs || Date.now(),
          updatedAt: serverTimestamp(),
        });
      });
    }
    for (const { id, item, existsInCloud } of diff.auditsToUpsert) {
      batchOps.push(() => (b) => {
        const ref = doc(db, 'inventories', uid, 'audits', id);
        if (existsInCloud) {
          b.update(ref, buildAuditUpdateDoc(item));
        } else {
          b.set(ref, buildAuditCreateDoc(uid, item));
        }
      });
    }
    for (const id of diff.auditsToDelete) {
      batchOps.push(() => (b) => {
        b.delete(doc(db, 'inventories', uid, 'audits', id));
      });
    }

    for (let i = 0; i < batchOps.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = batchOps.slice(i, i + BATCH_CHUNK_LIMIT);
      const b = writeBatch(db);
      for (const op of chunk) op()(b);
      await b.commit();
    }
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, rootPath);
  }
}

export async function replaceCloudWithBackupToCloud(
  uid: string,
  nextData: InventoryData,
): Promise<void> {
  const path = `inventories/${uid}`;
  try {
    const existingRoot = await getDoc(doc(db, 'inventories', uid));
    if (!existingRoot.exists()) {
      await bootstrapInventoryToCloud(uid, nextData);
      return;
    }

    const [sheetsSnap, finishedSnap, salesSnap, barcodesSnap, auditsSnap] = await Promise.all([
      getDocs(query(collection(db, 'inventories', uid, 'sheets'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'inventories', uid, 'finished'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'inventories', uid, 'sales'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'inventories', uid, 'barcodes'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'inventories', uid, 'audits'), where('ownerId', '==', uid))),
    ]);

    const existingSheetSet = new Set(sheetsSnap.docs.map((d) => d.id));
    const orderedIds = getOrderedSheetIds(nextData).slice(0, MAX_SHEETS);

    const batch = writeBatch(db);
    batch.update(doc(db, 'inventories', uid), {
      saleMode: Boolean(nextData.saleMode),
      lowThresholds: sanitizeLowThresholds(nextData.lowThresholds, orderedIds),
      sheetOrder: orderedIds,
      updatedAt: serverTimestamp(),
    });

    for (const sId of orderedIds) {
      const sheet = nextData.sheets[sId];
      if (!sheet) continue;
      const sheetRef = doc(db, 'inventories', uid, 'sheets', sId);
      if (existingSheetSet.has(sId)) {
        batch.update(sheetRef, {
          name: sheet.name.slice(0, 40) || sId,
          rows: sheet.rows.slice(0, 100),
          cols: sheet.cols.slice(0, 100),
          quantities: sanitizeQuantitiesMap(sheet.q),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(sheetRef, {
          ownerId: uid,
          sheetId: sId,
          name: sheet.name.slice(0, 40) || sId,
          rows: sheet.rows.slice(0, 100),
          cols: sheet.cols.slice(0, 100),
          quantities: sanitizeQuantitiesMap(sheet.q),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    const nextSheetSet = new Set(orderedIds);
    for (const oldId of existingSheetSet) {
      if (!nextSheetSet.has(oldId) && !isCoreSheetId(oldId) && isValidSheetIdFormat(oldId)) {
        batch.delete(doc(db, 'inventories', uid, 'sheets', oldId));
      }
    }

    await batch.commit();

    const deleteTargets: Array<{ col: 'finished' | 'sales' | 'barcodes' | 'audits'; id: string }> = [
      ...finishedSnap.docs.map((d) => ({ col: 'finished' as const, id: d.id })),
      ...salesSnap.docs.map((d) => ({ col: 'sales' as const, id: d.id })),
      ...barcodesSnap.docs.map((d) => ({ col: 'barcodes' as const, id: d.id })),
      ...auditsSnap.docs.map((d) => ({ col: 'audits' as const, id: d.id })),
    ];
    for (let i = 0; i < deleteTargets.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = deleteTargets.slice(i, i + BATCH_CHUNK_LIMIT);
      const delBatch = writeBatch(db);
      for (const t of chunk) {
        delBatch.delete(doc(db, 'inventories', uid, t.col, t.id));
      }
      await delBatch.commit();
    }

    const createTargets: Array<
      | { type: 'finished'; item: FinishedLens }
      | { type: 'sale'; item: SaleRecord }
      | { type: 'barcode'; item: BarcodeMapping }
      | { type: 'summary'; item: MonthlySummary }
      | { type: 'audit'; item: AuditSession }
    > = [
      ...nextData.finished.map((item) => ({ type: 'finished' as const, item })),
      ...nextData.sales.map((item) => ({ type: 'sale' as const, item })),
      ...Object.values(nextData.barcodes || {}).map((item) => ({
        type: 'barcode' as const,
        item,
      })),
      ...Object.values(nextData.monthlySummaries || {}).map((item) => ({
        type: 'summary' as const,
        item,
      })),
      ...(nextData.audits || []).map((item) => ({
        type: 'audit' as const,
        item,
      })),
    ];

    for (let i = 0; i < createTargets.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = createTargets.slice(i, i + BATCH_CHUNK_LIMIT);
      const writeBatchOps = writeBatch(db);
      for (const entry of chunk) {
        if (entry.type === 'finished') {
          const f = entry.item;
          const id = finishedDocId(f.s, f.r, f.c);
          writeBatchOps.set(doc(db, 'inventories', uid, 'finished', id), {
            ownerId: uid,
            sheetId: f.s,
            sph: f.r.slice(0, 20),
            cyl: f.c.slice(0, 20),
            recordedAtMs: Number(f.t) || Date.now(),
            createdAt: serverTimestamp(),
          });
        } else if (entry.type === 'sale') {
          const s = entry.item;
          const saleId = s.id || makeSafeId('sale');
          writeBatchOps.set(doc(db, 'inventories', uid, 'sales', saleId), {
            ownerId: uid,
            sheetId: s.s,
            sph: s.r.slice(0, 20),
            cyl: s.c.slice(0, 20),
            qty: Math.max(1, Math.min(100000, Math.floor(s.n))),
            kind: s.kind ?? 'sale',
            recordedAtMs: Number(s.t) || Date.now(),
            createdAt: serverTimestamp(),
          });
        } else if (entry.type === 'barcode') {
          const b = entry.item;
          const id = barcodeDocId(b.code);
          writeBatchOps.set(doc(db, 'inventories', uid, 'barcodes', id), {
            ownerId: uid,
            code: b.code.slice(0, 128),
            sheetId: b.s,
            sph: b.r.slice(0, 20),
            cyl: b.c.slice(0, 20),
            recordedAtMs: Number(b.t) || Date.now(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (entry.type === 'summary') {
          const sum = entry.item;
          writeBatchOps.set(doc(db, 'inventories', uid, 'monthlySummaries', sum.yearMonth), {
            ownerId: uid,
            yearMonth: sum.yearMonth,
            totalSoldUnits: sum.totalSoldUnits,
            returnUnits: sum.returnUnits ?? 0,
            distinctSoldCount: sum.distinctSoldCount,
            bySheet: sum.bySheet,
            updatedAtMs: sum.updatedAtMs || Date.now(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const a = entry.item;
          writeBatchOps.set(
            doc(db, 'inventories', uid, 'audits', a.id),
            buildAuditCreateDoc(uid, a),
          );
        }
      }
      await writeBatchOps.commit();
    }
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}

export async function syncAxisMutation(
  uid: string,
  sheetId: SheetId,
  nextSheet: LensSheet,
  removedFinishedIds: string[],
  removedCellKeys: string[] = [],
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const batch = writeBatch(db);
    const sheetRef = doc(db, 'inventories', uid, 'sheets', sheetId);
    const updateArgs: Array<string | FieldPath | unknown> = [
      new FieldPath('rows'),
      nextSheet.rows.slice(0, 100),
      new FieldPath('cols'),
      nextSheet.cols.slice(0, 100),
      new FieldPath('updatedAt'),
      serverTimestamp(),
    ];

    for (const k of removedCellKeys.slice(0, 300)) {
      updateArgs.push(new FieldPath('quantities', k), deleteField());
    }

    (batch.update as (...params: unknown[]) => void)(sheetRef, ...updateArgs);

    for (const fId of removedFinishedIds) {
      batch.delete(doc(db, 'inventories', uid, 'finished', fId));
    }

    await batch.commit();

    if (removedCellKeys.length > 300) {
      for (let i = 300; i < removedCellKeys.length; i += 350) {
        const chunk = removedCellKeys.slice(i, i + 350);
        const extraArgs: Array<string | FieldPath | unknown> = [];
        for (const k of chunk) {
          extraArgs.push(new FieldPath('quantities', k), deleteField());
        }
        extraArgs.push(new FieldPath('updatedAt'), serverTimestamp());
        await (updateDoc as (...params: unknown[]) => Promise<void>)(sheetRef, ...extraArgs);
      }
    }
  } catch (error) {
    throwCloudError(error, OperationType.UPDATE, path);
  }
}

export async function syncRestockFinished(
  uid: string,
  sheetId: SheetId,
  sph: string,
  cyl: string,
  newQty: number,
  finishedId: string,
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const batch = writeBatch(db);
    batch.update(
      doc(db, 'inventories', uid, 'sheets', sheetId),
      new FieldPath('quantities', cellKey(sph, cyl)),
      newQty,
      new FieldPath('updatedAt'),
      serverTimestamp(),
    );
    batch.delete(doc(db, 'inventories', uid, 'finished', finishedId));
    await batch.commit();
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}

export async function syncDropFinished(uid: string, finishedId: string): Promise<void> {
  const path = `inventories/${uid}/finished/${finishedId}`;
  try {
    await deleteDoc(doc(db, 'inventories', uid, 'finished', finishedId));
  } catch (error) {
    throwCloudError(error, OperationType.DELETE, path);
  }
}

export async function syncSaleMode(uid: string, saleMode: boolean): Promise<void> {
  const path = `inventories/${uid}`;
  try {
    await updateDoc(doc(db, 'inventories', uid), {
      saleMode,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    throwCloudError(error, OperationType.UPDATE, path);
  }
}

export async function syncLowThresholds(
  uid: string,
  lowThresholds: LowThresholds,
  sheetIds: SheetId[],
): Promise<void> {
  const path = `inventories/${uid}`;
  try {
    await updateDoc(doc(db, 'inventories', uid), {
      lowThresholds: sanitizeLowThresholds(lowThresholds, sheetIds),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    throwCloudError(error, OperationType.UPDATE, path);
  }
}

export async function syncClearSales(
  uid: string,
  saleIds: string[],
  summariesToSave: Record<string, MonthlySummary> = {},
): Promise<void> {
  const path = `inventories/${uid}/sales`;
  try {
    const summaryList = Object.values(summariesToSave);
    for (let i = 0; i < summaryList.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = summaryList.slice(i, i + BATCH_CHUNK_LIMIT);
      const sumBatch = writeBatch(db);
      for (const sum of chunk) {
        sumBatch.set(doc(db, 'inventories', uid, 'monthlySummaries', sum.yearMonth), {
          ownerId: uid,
          yearMonth: sum.yearMonth,
          totalSoldUnits: sum.totalSoldUnits,
          returnUnits: sum.returnUnits ?? 0,
          distinctSoldCount: sum.distinctSoldCount,
          bySheet: sum.bySheet,
          updatedAtMs: sum.updatedAtMs || Date.now(),
          updatedAt: serverTimestamp(),
        });
      }
      await sumBatch.commit();
    }

    for (let i = 0; i < saleIds.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = saleIds.slice(i, i + BATCH_CHUNK_LIMIT);
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, 'inventories', uid, 'sales', id));
      }
      await batch.commit();
    }
  } catch (error) {
    throwCloudError(error, OperationType.DELETE, path);
  }
}

export async function syncBarcodeMapping(
  uid: string,
  mapping: BarcodeMapping,
): Promise<void> {
  const bId = mapping.id || barcodeDocId(mapping.code);
  const path = `inventories/${uid}/barcodes/${bId}`;
  const ref = doc(db, 'inventories', uid, 'barcodes', bId);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        sheetId: mapping.s,
        sph: mapping.r.slice(0, 20),
        cyl: mapping.c.slice(0, 20),
        recordedAtMs: Number(mapping.t) || Date.now(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: uid,
        code: mapping.code.slice(0, 128),
        sheetId: mapping.s,
        sph: mapping.r.slice(0, 20),
        cyl: mapping.c.slice(0, 20),
        recordedAtMs: Number(mapping.t) || Date.now(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}

export async function syncRemoveBarcodeMapping(
  uid: string,
  barcodeId: string,
): Promise<void> {
  const path = `inventories/${uid}/barcodes/${barcodeId}`;
  try {
    await deleteDoc(doc(db, 'inventories', uid, 'barcodes', barcodeId));
  } catch (error) {
    throwCloudError(error, OperationType.DELETE, path);
  }
}

export async function syncUpsertAudit(uid: string, audit: AuditSession): Promise<void> {
  const path = `inventories/${uid}/audits/${audit.id}`;
  const ref = doc(db, 'inventories', uid, 'audits', audit.id);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, buildAuditUpdateDoc(audit));
    } else {
      await setDoc(ref, buildAuditCreateDoc(uid, audit));
    }
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}

export async function syncDeleteAudit(uid: string, auditId: string): Promise<void> {
  const path = `inventories/${uid}/audits/${auditId}`;
  try {
    await deleteDoc(doc(db, 'inventories', uid, 'audits', auditId));
  } catch (error) {
    throwCloudError(error, OperationType.DELETE, path);
  }
}

export async function syncFinalizeAuditAndApply(
  uid: string,
  audit: AuditSession,
  appliedOutcomes: QuantityChangeOutcome[],
): Promise<void> {
  const path = `inventories/${uid}/audits/${audit.id}`;
  try {
    const sheetRef = doc(db, 'inventories', uid, 'sheets', audit.sheetId);
    const auditRef = doc(db, 'inventories', uid, 'audits', audit.id);
    const existingAudit = await getDoc(auditRef);

    // Apply sheet cell updates in chunks (up to 300 FieldPath pairs per writeBatch)
    const cellOps: Array<{ key: string; value: number | ReturnType<typeof deleteField> }> = [];
    for (const outcome of appliedOutcomes) {
      if (!outcome.changed || !outcome.sph || !outcome.cyl) continue;
      const key = cellKey(outcome.sph, outcome.cyl);
      const qty = outcome.newQty ?? 0;
      cellOps.push({ key, value: qty <= 0 ? deleteField() : qty });
    }

    for (let i = 0; i < cellOps.length; i += 300) {
      const chunk = cellOps.slice(i, i + 300);
      const args: Array<string | FieldPath | unknown> = [];
      for (const op of chunk) {
        args.push(new FieldPath('quantities', op.key), op.value);
      }
      args.push(new FieldPath('updatedAt'), serverTimestamp());
      await (updateDoc as (...params: unknown[]) => Promise<void>)(sheetRef, ...args);
    }

    // Apply finished / sale records + mark audit completed
    const sideOps: Array<(b: ReturnType<typeof writeBatch>) => void> = [];
    for (const outcome of appliedOutcomes) {
      if (outcome.saleAdded) {
        const s = outcome.saleAdded;
        const saleId = s.id || makeSafeId('sale');
        sideOps.push((b) => {
          b.set(doc(db, 'inventories', uid, 'sales', saleId), {
            ownerId: uid,
            sheetId: s.s,
            sph: s.r.slice(0, 20),
            cyl: s.c.slice(0, 20),
            qty: Math.max(1, Math.min(100000, Math.floor(s.n))),
            kind: s.kind ?? 'correction',
            recordedAtMs: s.t,
            createdAt: serverTimestamp(),
          });
        });
      }
      if (outcome.finishedAdded) {
        const f = outcome.finishedAdded;
        const fId = finishedDocId(f.s, f.r, f.c);
        sideOps.push((b) => {
          b.set(doc(db, 'inventories', uid, 'finished', fId), {
            ownerId: uid,
            sheetId: f.s,
            sph: f.r.slice(0, 20),
            cyl: f.c.slice(0, 20),
            recordedAtMs: f.t,
            createdAt: serverTimestamp(),
          });
        });
      }
      if (outcome.finishedRemovedId) {
        const remId = outcome.finishedRemovedId;
        sideOps.push((b) => {
          b.delete(doc(db, 'inventories', uid, 'finished', remId));
        });
      }
    }

    sideOps.push((b) => {
      if (existingAudit.exists()) {
        b.update(auditRef, buildAuditUpdateDoc(audit));
      } else {
        b.set(auditRef, buildAuditCreateDoc(uid, audit));
      }
    });

    for (let i = 0; i < sideOps.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = sideOps.slice(i, i + BATCH_CHUNK_LIMIT);
      const b = writeBatch(db);
      for (const fn of chunk) fn(b);
      await b.commit();
    }
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}
