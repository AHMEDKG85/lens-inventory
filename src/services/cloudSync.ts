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
  getOrderedSheetIds,
  isCoreSheetId,
  isValidSheetIdFormat,
  MAX_SHEETS,
  sanitizeLowThresholds,
  SHEET_IDS,
  type QuantityChangeOutcome,
} from '../utils/inventoryLogic';

const MAX_MAP_ENTRIES = 2500;
const BATCH_CHUNK_LIMIT = 400;
const CLOUD_OP_TIMEOUT_MS = 7000;

async function withCloudTimeout<T>(promise: Promise<T>, ms = CLOUD_OP_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('network-timeout')), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function throwCloudError(error: unknown, operationType: OperationType, path: string | null): never {
  if (error instanceof Error && error.message === 'network-timeout') {
    throw error;
  }
  handleFirestoreError(error, operationType, path);
}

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

    await withCloudTimeout(batch.commit());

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
      await withCloudTimeout(chunkBatch.commit());
    }
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, rootPath);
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
    const existingRoot = await withCloudTimeout(getDoc(rootRef));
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
    (snap) => {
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
    (snap) => {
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
  const unsubSales = onSnapshot(
    query(collection(db, 'inventories', uid, 'sales'), where('ownerId', '==', uid)),
    (snap) => {
      gotSales = true;
      const salesList: SaleRecord[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            s: String(d.sheetId) as SheetId,
            r: String(d.sph),
            c: String(d.cyl),
            n: Math.max(1, Number(d.qty) || 1),
            t: Number(d.recordedAtMs) || Date.now(),
          };
        })
        .filter((s) => isValidSheetIdFormat(s.s))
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

  return () => {
    unsubRoot();
    unsubSheets();
    unsubFinished();
    unsubSales();
    unsubBarcodes();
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
    await withCloudTimeout(batch.commit());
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
    await withCloudTimeout(
      updateDoc(doc(db, 'inventories', uid, 'sheets', sheetId), {
        name: name.trim().slice(0, 40) || sheetId,
        updatedAt: serverTimestamp(),
      }),
    );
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
    await withCloudTimeout(batch.commit());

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
      await withCloudTimeout(delBatch.commit());
    }
  } catch (error) {
    throwCloudError(error, OperationType.DELETE, path);
  }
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

    await withCloudTimeout(batch.commit());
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
    const existingRoot = await withCloudTimeout(getDoc(doc(db, 'inventories', uid)));
    if (!existingRoot.exists()) {
      await bootstrapInventoryToCloud(uid, localData);
      return;
    }

    const [sheetsSnap, finishedSnap, salesSnap, barcodesSnap] = await withCloudTimeout(
      Promise.all([
        getDocs(query(collection(db, 'inventories', uid, 'sheets'), where('ownerId', '==', uid))),
        getDocs(query(collection(db, 'inventories', uid, 'finished'), where('ownerId', '==', uid))),
        getDocs(query(collection(db, 'inventories', uid, 'sales'), where('ownerId', '==', uid))),
        getDocs(query(collection(db, 'inventories', uid, 'barcodes'), where('ownerId', '==', uid))),
      ]),
    );

    const existingSheetIds = sheetsSnap.docs.map((d) => d.id);
    const existingFinishedIds = finishedSnap.docs.map((d) => d.id);
    const existingSaleIds = salesSnap.docs.map((d) => d.id);
    const existingBarcodeIds = barcodesSnap.docs.map((d) => d.id);

    await syncReplaceAllToCloud(
      uid,
      localData,
      existingFinishedIds,
      existingSaleIds,
      existingBarcodeIds,
      existingSheetIds,
    );
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, rootPath);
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

    await withCloudTimeout(batch.commit());
  } catch (error) {
    throwCloudError(error, OperationType.UPDATE, path);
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
    await withCloudTimeout(batch.commit());
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}

export async function syncDropFinished(uid: string, finishedId: string): Promise<void> {
  const path = `inventories/${uid}/finished/${finishedId}`;
  try {
    await withCloudTimeout(deleteDoc(doc(db, 'inventories', uid, 'finished', finishedId)));
  } catch (error) {
    throwCloudError(error, OperationType.DELETE, path);
  }
}

export async function syncSaleMode(uid: string, saleMode: boolean): Promise<void> {
  const path = `inventories/${uid}`;
  try {
    await withCloudTimeout(
      updateDoc(doc(db, 'inventories', uid), {
        saleMode,
        updatedAt: serverTimestamp(),
      }),
    );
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
    await withCloudTimeout(
      updateDoc(doc(db, 'inventories', uid), {
        lowThresholds: sanitizeLowThresholds(lowThresholds, sheetIds),
        updatedAt: serverTimestamp(),
      }),
    );
  } catch (error) {
    throwCloudError(error, OperationType.UPDATE, path);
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
      await withCloudTimeout(batch.commit());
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
    const existing = await withCloudTimeout(getDoc(ref));
    if (existing.exists()) {
      await withCloudTimeout(
        updateDoc(ref, {
          sheetId: mapping.s,
          sph: mapping.r.slice(0, 20),
          cyl: mapping.c.slice(0, 20),
          recordedAtMs: Number(mapping.t) || Date.now(),
          updatedAt: serverTimestamp(),
        }),
      );
    } else {
      await withCloudTimeout(
        setDoc(ref, {
          ownerId: uid,
          code: mapping.code.slice(0, 128),
          sheetId: mapping.s,
          sph: mapping.r.slice(0, 20),
          cyl: mapping.c.slice(0, 20),
          recordedAtMs: Number(mapping.t) || Date.now(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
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
    await withCloudTimeout(deleteDoc(doc(db, 'inventories', uid, 'barcodes', barcodeId)));
  } catch (error) {
    throwCloudError(error, OperationType.DELETE, path);
  }
}

export async function syncReplaceAllToCloud(
  uid: string,
  nextData: InventoryData,
  existingFinishedIds: string[],
  existingSaleIds: string[],
  existingBarcodeIds: string[] = [],
  existingSheetIds: string[] = [],
): Promise<void> {
  const path = `inventories/${uid}`;
  try {
    const existingRoot = await withCloudTimeout(getDoc(doc(db, 'inventories', uid)));
    if (!existingRoot.exists()) {
      await bootstrapInventoryToCloud(uid, nextData);
      return;
    }

    const orderedIds = getOrderedSheetIds(nextData).slice(0, MAX_SHEETS);
    const existingSheetSet = new Set(
      existingSheetIds.length > 0 ? existingSheetIds : SHEET_IDS,
    );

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

    await withCloudTimeout(batch.commit());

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
      await withCloudTimeout(delBatch.commit());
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
      await withCloudTimeout(writeBatchOps.commit());
    }
  } catch (error) {
    throwCloudError(error, OperationType.WRITE, path);
  }
}
