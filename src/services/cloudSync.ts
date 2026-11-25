import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  BarcodeMapping,
  FinishedLens,
  InventoryData,
  LensSheet,
  LowThresholds,
  SaleRecord,
  SheetId,
} from '../types/inventory';
import {
  barcodeDocId,
  createDefaultSheets,
  finishedDocId,
  sanitizeLowThresholds,
  SHEET_IDS,
  type QuantityChangeOutcome,
} from '../utils/inventoryLogic';

const MAX_MAP_ENTRIES = 2500;
const BATCH_CHUNK_LIMIT = 400;

function sanitizeQuantitiesMap(q: Record<string, number>): Record<string, number> {
  const clean: Record<string, number> = {};
  let count = 0;
  for (const [key, val] of Object.entries(q)) {
    if (count >= MAX_MAP_ENTRIES) break;
    const n = Math.floor(Number(val) || 0);
    if (n > 0 && key.includes('|')) {
      clean[key] = n;
      count += 1;
    }
  }
  return clean;
}

function makeSafeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

export async function bootstrapInventoryToCloud(uid: string, localData: InventoryData): Promise<void> {
  const rootPath = `inventories/${uid}`;
  try {
    const batch = writeBatch(db);
    const rootRef = doc(db, 'inventories', uid);

    batch.set(rootRef, {
      ownerId: uid,
      saleMode: Boolean(localData.saleMode),
      lowThresholds: sanitizeLowThresholds(localData.lowThresholds),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const sheetId of SHEET_IDS) {
      const sheet = localData.sheets[sheetId];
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

    // Write finished, sales, and barcode mappings in safe chunks
    const extraOps: Array<
      | { type: 'finished'; item: FinishedLens }
      | { type: 'sale'; item: SaleRecord }
      | { type: 'barcode'; item: BarcodeMapping }
    > = [
      ...localData.finished.map((item) => ({ type: 'finished' as const, item })),
      ...localData.sales.map((item) => ({ type: 'sale' as const, item })),
      ...Object.values(localData.barcodes || {}).map((item) => ({
        type: 'barcode' as const,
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
          const id = makeSafeId('sale');
          chunkBatch.set(doc(db, 'inventories', uid, 'sales', id), {
            ownerId: uid,
            sheetId: s.s,
            sph: s.r.slice(0, 20),
            cyl: s.c.slice(0, 20),
            qty: Math.max(1, Math.min(100000, Math.floor(s.n))),
            recordedAtMs: Number(s.t) || Date.now(),
            createdAt: serverTimestamp(),
          });
        } else {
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
        }
      }
      await chunkBatch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, rootPath);
  }
}

export interface CloudListenersCallbacks {
  onData: (updater: (prev: InventoryData) => InventoryData) => void;
  onReady: () => void;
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
    handleFirestoreError(error, OperationType.GET, rootPath);
  }

  let gotRoot = false;
  let gotSheets = false;
  let gotFinished = false;
  let gotSales = false;
  let gotBarcodes = false;

  const checkReady = () => {
    if (gotRoot && gotSheets && gotFinished && gotSales && gotBarcodes) {
      callbacks.onReady();
    }
  };

  const unsubRoot = onSnapshot(
    rootRef,
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      gotRoot = true;
      callbacks.onData((prev) => ({
        ...prev,
        saleMode: typeof d.saleMode === 'boolean' ? d.saleMode : prev.saleMode,
        lowThresholds: d.lowThresholds
          ? sanitizeLowThresholds(d.lowThresholds as Partial<Record<SheetId, unknown>>)
          : prev.lowThresholds,
        _t: Date.now(),
      }));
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
    (snap) => {
      gotSheets = true;
      const defaults = createDefaultSheets();
      callbacks.onData((prev) => {
        const nextSheets = { ...prev.sheets };
        for (const docSnap of snap.docs) {
          const d = docSnap.data();
          const sId = docSnap.id as SheetId;
          if (!SHEET_IDS.includes(sId)) continue;
          const fallback = defaults[sId];
          nextSheets[sId] = {
            name: typeof d.name === 'string' && d.name ? d.name : fallback.name,
            rows: Array.isArray(d.rows) && d.rows.length ? (d.rows as string[]) : fallback.rows,
            cols: Array.isArray(d.cols) && d.cols.length ? (d.cols as string[]) : fallback.cols,
            q: d.quantities && typeof d.quantities === 'object' ? (d.quantities as Record<string, number>) : {},
          };
        }
        return { ...prev, sheets: nextSheets, _t: Date.now() };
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
    (snap) => {
      gotFinished = true;
      const finishedList: FinishedLens[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            s: d.sheetId as SheetId,
            r: String(d.sph),
            c: String(d.cyl),
            t: Number(d.recordedAtMs) || Date.now(),
          };
        })
        .filter((f) => SHEET_IDS.includes(f.s))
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
  const unsubSales = onSnapshot(
    query(collection(db, 'inventories', uid, 'sales'), where('ownerId', '==', uid)),
    (snap) => {
      gotSales = true;
      const salesList: SaleRecord[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            s: d.sheetId as SheetId,
            r: String(d.sph),
            c: String(d.cyl),
            n: Math.max(1, Number(d.qty) || 1),
            t: Number(d.recordedAtMs) || Date.now(),
          };
        })
        .filter((s) => SHEET_IDS.includes(s.s))
        .sort((a, b) => b.t - a.t);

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
    (snap) => {
      gotBarcodes = true;
      const nextBarcodes: Record<string, BarcodeMapping> = {};
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        const sId = d.sheetId as SheetId;
        const code = String(d.code || '').trim();
        if (!code || !SHEET_IDS.includes(sId)) continue;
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

  return () => {
    unsubRoot();
    unsubSheets();
    unsubFinished();
    unsubSales();
    unsubBarcodes();
  };
}

export async function syncQuantityMutation(
  uid: string,
  sheetId: SheetId,
  nextSheet: LensSheet,
  outcome: QuantityChangeOutcome,
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'inventories', uid, 'sheets', sheetId), {
      quantities: sanitizeQuantitiesMap(nextSheet.q),
      updatedAt: serverTimestamp(),
    });

    if (outcome.saleAdded) {
      const s = outcome.saleAdded;
      batch.set(doc(db, 'inventories', uid, 'sales', makeSafeId('sale')), {
        ownerId: uid,
        sheetId: s.s,
        sph: s.r.slice(0, 20),
        cyl: s.c.slice(0, 20),
        qty: Math.max(1, Math.min(100000, Math.floor(s.n))),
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
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function pushLocalInventoryToCloud(
  uid: string,
  localData: InventoryData,
): Promise<void> {
  const rootPath = `inventories/${uid}`;
  try {
    const existingRoot = await getDoc(doc(db, 'inventories', uid));
    if (!existingRoot.exists()) {
      await bootstrapInventoryToCloud(uid, localData);
      return;
    }

    const [finishedSnap, salesSnap, barcodesSnap] = await Promise.all([
      getDocs(query(collection(db, 'inventories', uid, 'finished'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'inventories', uid, 'sales'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'inventories', uid, 'barcodes'), where('ownerId', '==', uid))),
    ]);

    const existingFinishedIds = finishedSnap.docs.map((d) => d.id);
    const existingSaleIds = salesSnap.docs.map((d) => d.id);
    const existingBarcodeIds = barcodesSnap.docs.map((d) => d.id);

    await syncReplaceAllToCloud(
      uid,
      localData,
      existingFinishedIds,
      existingSaleIds,
      existingBarcodeIds,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, rootPath);
  }
}

export async function syncAxisMutation(
  uid: string,
  sheetId: SheetId,
  nextSheet: LensSheet,
  removedFinishedIds: string[],
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'inventories', uid, 'sheets', sheetId), {
      rows: nextSheet.rows.slice(0, 100),
      cols: nextSheet.cols.slice(0, 100),
      quantities: sanitizeQuantitiesMap(nextSheet.q),
      updatedAt: serverTimestamp(),
    });

    for (const fId of removedFinishedIds) {
      batch.delete(doc(db, 'inventories', uid, 'finished', fId));
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncRestockFinished(
  uid: string,
  sheetId: SheetId,
  nextSheet: LensSheet,
  finishedId: string,
): Promise<void> {
  const path = `inventories/${uid}/sheets/${sheetId}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'inventories', uid, 'sheets', sheetId), {
      quantities: sanitizeQuantitiesMap(nextSheet.q),
      updatedAt: serverTimestamp(),
    });
    batch.delete(doc(db, 'inventories', uid, 'finished', finishedId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncDropFinished(uid: string, finishedId: string): Promise<void> {
  const path = `inventories/${uid}/finished/${finishedId}`;
  try {
    await deleteDoc(doc(db, 'inventories', uid, 'finished', finishedId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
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
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncLowThresholds(uid: string, lowThresholds: LowThresholds): Promise<void> {
  const path = `inventories/${uid}`;
  try {
    await updateDoc(doc(db, 'inventories', uid), {
      lowThresholds: sanitizeLowThresholds(lowThresholds),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncClearSales(uid: string, saleIds: string[]): Promise<void> {
  const path = `inventories/${uid}/sales`;
  try {
    for (let i = 0; i < saleIds.length; i += BATCH_CHUNK_LIMIT) {
      const chunk = saleIds.slice(i, i + BATCH_CHUNK_LIMIT);
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, 'inventories', uid, 'sales', id));
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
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
    handleFirestoreError(error, OperationType.WRITE, path);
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
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncReplaceAllToCloud(
  uid: string,
  nextData: InventoryData,
  existingFinishedIds: string[],
  existingSaleIds: string[],
  existingBarcodeIds: string[] = [],
): Promise<void> {
  const path = `inventories/${uid}`;
  try {
    const existingRoot = await getDoc(doc(db, 'inventories', uid));
    if (!existingRoot.exists()) {
      await bootstrapInventoryToCloud(uid, nextData);
      return;
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'inventories', uid), {
      saleMode: Boolean(nextData.saleMode),
      lowThresholds: sanitizeLowThresholds(nextData.lowThresholds),
      updatedAt: serverTimestamp(),
    });

    for (const sId of SHEET_IDS) {
      const sheet = nextData.sheets[sId];
      batch.update(doc(db, 'inventories', uid, 'sheets', sId), {
        name: sheet.name.slice(0, 40) || sId,
        rows: sheet.rows.slice(0, 100),
        cols: sheet.cols.slice(0, 100),
        quantities: sanitizeQuantitiesMap(sheet.q),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    // Delete old finished, sales & barcodes, then write imported ones
    const deleteTargets: Array<{ col: 'finished' | 'sales' | 'barcodes'; id: string }> = [
      ...existingFinishedIds.map((id) => ({ col: 'finished' as const, id })),
      ...existingSaleIds.map((id) => ({ col: 'sales' as const, id })),
      ...existingBarcodeIds.map((id) => ({ col: 'barcodes' as const, id })),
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
    > = [
      ...nextData.finished.map((item) => ({ type: 'finished' as const, item })),
      ...nextData.sales.map((item) => ({ type: 'sale' as const, item })),
      ...Object.values(nextData.barcodes || {}).map((item) => ({
        type: 'barcode' as const,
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
          writeBatchOps.set(doc(db, 'inventories', uid, 'sales', makeSafeId('sale')), {
            ownerId: uid,
            sheetId: s.s,
            sph: s.r.slice(0, 20),
            cyl: s.c.slice(0, 20),
            qty: Math.max(1, Math.min(100000, Math.floor(s.n))),
            recordedAtMs: Number(s.t) || Date.now(),
            createdAt: serverTimestamp(),
          });
        } else {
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
        }
      }
      await writeBatchOps.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
