import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  browserPopupRedirectResolver,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { AlertTriangle, Cloud, RotateCcw, WifiOff, X } from 'lucide-react';
import { auth, googleProvider } from './firebase';
import { AddSheetModal } from './components/AddSheetModal';
import { AuditSessionView } from './components/AuditSessionView';
import { CloudSyncView } from './components/CloudSyncView';
import { FinishedLensesView } from './components/FinishedLensesView';
import { MonthlyStatsView } from './components/MonthlyStatsView';
import { SearchLensesView } from './components/SearchLensesView';
import { QrCatalogView } from './components/QrCatalogView';
import { SheetMatrixView } from './components/SheetMatrixView';
import { TopNav } from './components/TopNav';
import {
  reportNetworkOffline,
  reportNetworkOnline,
  useOnlineStatus,
} from './hooks/useOnlineStatus';
import {
  fetchCloudInventorySnapshot,
  pushLocalInventoryToCloud,
  replaceCloudWithBackupToCloud,
  subscribeToCloudInventory,
  syncAxisMutation,
  syncBarcodeMapping,
  syncClearSales,
  syncCreateCustomSheet,
  syncDeleteAudit,
  syncDeleteCustomSheet,
  syncDropFinished,
  syncFinalizeAuditAndApply,
  syncLowThresholds,
  syncQuantityMutation,
  syncRemoveBarcodeMapping,
  syncRenameSheet,
  syncRestockFinished,
  syncSaleMode,
  syncUndoMutation,
  syncUpsertAudit,
} from './services/cloudSync';
import {
  type CloudEffect,
  createInventoryStoreState,
  inventoryReducer,
} from './state/inventoryReducer';
import type {
  AuthErrorDetails,
  AxisType,
  CellHighlight,
  FinishedLens,
  InventoryData,
  MovementKind,
  SheetId,
  SyncStatus,
  TabId,
} from './types/inventory';
import {
  addAxisValue,
  addCustomSheet,
  type AddSheetOptions,
  applyQuantityChange,
  applyStockDelta,
  buildRedirectBlockedAuthError,
  computeLowStockAlerts,
  computeMonthlySummariesFromSales,
  createAuditSession,
  createInitialInventory,
  deleteCustomSheet,
  finalizeAndApplyAudit,
  formatFirebaseAuthError,
  getOrderedSheetIds,
  hasMeaningfulLocalInventory,
  isCoreSheetId,
  isOfflineOrNetworkError,
  LAST_CLOUD_UID_KEY,
  linkBarcodeToLens,
  LOCAL_STORAGE_KEY,
  mergeLocalAndCloudInventory,
  normalizeArabicDigits,
  parseLegacyOrCurrentBackup,
  PENDING_REDIRECT_AUTH_KEY,
  removeAxisValue,
  renameSheet,
  SALES_LIVE_WINDOW_DAYS,
  serializeBackup,
  setAuditCellCount,
  shouldFlagRedirectSessionLost,
  THEME_STORAGE_KEY,
} from './utils/inventoryLogic';

function compactInventoryForLocalStorage(data: InventoryData, nowMs = Date.now()): InventoryData {
  const cutoffMs = nowMs - SALES_LIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const oldSales = data.sales.filter((s) => s.t < cutoffMs);
  if (oldSales.length === 0) return data;
  const recentSales = data.sales.filter((s) => s.t >= cutoffMs);
  const nextSummaries = computeMonthlySummariesFromSales(oldSales, data.monthlySummaries, nowMs);
  return {
    ...data,
    sales: recentSales,
    monthlySummaries: nextSummaries,
  };
}

function isStorageQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  const code = 'code' in err ? Number((err as { code?: unknown }).code) : 0;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

function loadInitialData(): InventoryData {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      return parseLegacyOrCurrentBackup(raw);
    }
  } catch {
    // Fallback to clean inventory if localStorage is corrupt
  }
  return createInitialInventory();
}

function loadInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage read errors
  }
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

interface CloudConflictPrompt {
  uid: string;
  cloudData: InventoryData;
}

export default function App() {
  const [store, dispatch] = useReducer(inventoryReducer, undefined, () =>
    createInventoryStoreState(loadInitialData()),
  );
  const data = store.data;
  const [activeTab, setActiveTab] = useState<TabId>('minus');
  const [theme, setTheme] = useState<'light' | 'dark'>(loadInitialTheme);
  const [highlight, setHighlight] = useState<CellHighlight | null>(null);

  const isOnline = useOnlineStatus();
  const [user, setUser] = useState<User | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'local',
  );
  const [syncError, setSyncError] = useState('');
  const [authErrorDetails, setAuthErrorDetails] = useState<AuthErrorDetails | null>(null);
  const [cloudConflict, setCloudConflict] = useState<CloudConflictPrompt | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [storageWarning, setStorageWarning] = useState('');
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [subscribeNonce, setSubscribeNonce] = useState(0);

  const authInFlightRef = useRef(false);
  const hasPendingWritesRef = useRef(false);
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;
  const dataRef = useRef(data);
  dataRef.current = data;

  // Sync Tailwind .dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const persistLocalInventory = useCallback((snapshot: InventoryData) => {
    try {
      const compacted = compactInventoryForLocalStorage(snapshot);
      localStorage.setItem(LOCAL_STORAGE_KEY, serializeBackup(compacted));
      setStorageWarning('');
    } catch (err) {
      if (isStorageQuotaError(err)) {
        setStorageWarning(
          'امتلأت مساحة التخزين المحلية للمتصفح (LocalStorage). احفظ نسخة احتياطية JSON أو فعّل المزامنة السحابية حتى لا تُفقد آخر التعديلات.',
        );
      }
    }
  }, []);

  // Debounced local persistence (450ms) + flush on page unload
  useEffect(() => {
    const timer = window.setTimeout(() => {
      persistLocalInventory(data);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [data, persistLocalInventory]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      persistLocalInventory(dataRef.current);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [persistLocalInventory]);

  // Auto-hide Undo toast after 8 seconds
  useEffect(() => {
    if (!store.undoEntry) return;
    const timer = window.setTimeout(() => {
      dispatch({ type: 'DISMISS_UNDO' });
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [store.undoEntry]);

  // Keep syncStatus aligned with network state without recreating active Firestore listeners
  useEffect(() => {
    if (!user) {
      setSyncStatus(isOnline ? 'local' : 'offline');
      return;
    }
    if (!isOnline) {
      setSyncStatus(hasPendingWritesRef.current ? 'pending' : 'offline');
    } else {
      setSyncStatus((prev) =>
        prev === 'offline' || prev === 'pending'
          ? hasPendingWritesRef.current
            ? 'syncing'
            : 'synced'
          : prev,
      );
    }
  }, [isOnline, user]);

  // Firebase Auth listener & redirect completion
  useEffect(() => {
    let cancelled = false;

    const unsubAuth = onAuthStateChanged(auth, (nextUser) => {
      if (cancelled) return;
      setUser(nextUser);
      setSyncError('');
      if (nextUser) {
        setAuthErrorDetails(null);
      }
    });

    // Complete redirect sign-in flow when online and returning from Google OAuth redirect
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void getRedirectResult(auth, browserPopupRedirectResolver)
        .then((cred) => {
          if (cancelled) return;
          let pendingRaw: string | null = null;
          try {
            pendingRaw = sessionStorage.getItem(PENDING_REDIRECT_AUTH_KEY);
            sessionStorage.removeItem(PENDING_REDIRECT_AUTH_KEY);
          } catch {
            // Ignore storage read errors
          }

          if (cred?.user) {
            setUser(cred.user);
            setAuthErrorDetails(null);
            setActiveTab('cloud');
            return;
          }

          if (shouldFlagRedirectSessionLost(pendingRaw, Boolean(auth.currentUser))) {
            const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
            setAuthErrorDetails(buildRedirectBlockedAuthError(hostname));
            setActiveTab('cloud');
          }
        })
        .catch((err) => {
          if (cancelled) return;
          let pendingRaw: string | null = null;
          try {
            pendingRaw = sessionStorage.getItem(PENDING_REDIRECT_AUTH_KEY);
            sessionStorage.removeItem(PENDING_REDIRECT_AUTH_KEY);
          } catch {
            // Ignore storage errors
          }
          if (!navigator.onLine || isOfflineOrNetworkError(err) || !pendingRaw) {
            return;
          }
          const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
          setAuthErrorDetails(formatFirebaseAuthError(err, hostname));
          setActiveTab('cloud');
        });
    }

    return () => {
      cancelled = true;
      unsubAuth();
    };
  }, []);

  // Real-time Firestore Subscription + First Sign-in Conflict Detection
  useEffect(() => {
    let unsubFirestore: (() => void) | null = null;
    let cancelled = false;

    if (!user) {
      hasPendingWritesRef.current = false;
      setCloudConflict(null);
      setSyncStatus(isOnlineRef.current ? 'local' : 'offline');
      return () => {
        cancelled = true;
      };
    }

    const startSubscription = async () => {
      setSyncError('');
      setSyncStatus(
        isOnlineRef.current ? 'connecting' : hasPendingWritesRef.current ? 'pending' : 'offline',
      );

      let lastCloudUid: string | null = null;
      try {
        lastCloudUid = localStorage.getItem(LAST_CLOUD_UID_KEY);
      } catch {
        // Ignore storage read errors
      }

      if (isOnlineRef.current && lastCloudUid !== user.uid) {
        try {
          const snapshot = await fetchCloudInventorySnapshot(user.uid);
          if (cancelled) return;
          if (snapshot.exists && snapshot.data && hasMeaningfulLocalInventory(dataRef.current)) {
            setCloudConflict({ uid: user.uid, cloudData: snapshot.data });
            setSyncStatus('pending');
            return;
          }
          try {
            localStorage.setItem(LAST_CLOUD_UID_KEY, user.uid);
          } catch {
            // Ignore storage write errors
          }
        } catch (err) {
          if (cancelled) return;
          if (!navigator.onLine || isOfflineOrNetworkError(err)) {
            reportNetworkOffline();
          } else {
            setSyncStatus('error');
            setSyncError(err instanceof Error ? err.message : 'تعذر التحقق من بيانات السحابة');
            return;
          }
        }
      }

      if (cancelled) return;

      try {
        const unsub = await subscribeToCloudInventory(user.uid, dataRef.current, {
          onData: (updater) => {
            if (!cancelled) {
              dispatch({ type: 'APPLY_CLOUD_UPDATER', updater });
            }
          },
          onMetadataChange: ({ hasPendingWrites }) => {
            if (cancelled) return;
            hasPendingWritesRef.current = hasPendingWrites;
            if (!navigator.onLine) {
              setSyncStatus(hasPendingWrites ? 'pending' : 'offline');
            } else {
              setSyncStatus(hasPendingWrites ? 'syncing' : 'synced');
            }
          },
          onReady: () => {
            if (cancelled) return;
            reportNetworkOnline();
            try {
              localStorage.setItem(LAST_CLOUD_UID_KEY, user.uid);
            } catch {
              // Ignore storage write errors
            }
            setSyncStatus(hasPendingWritesRef.current ? 'syncing' : 'synced');
          },
          onError: (err) => {
            if (cancelled) return;
            if (!navigator.onLine || isOfflineOrNetworkError(err)) {
              reportNetworkOffline();
              setSyncStatus(hasPendingWritesRef.current ? 'pending' : 'offline');
              setSyncError('');
            } else {
              setSyncStatus('error');
              setSyncError(err.message);
            }
          },
        });
        if (cancelled) {
          unsub();
        } else {
          unsubFirestore = unsub;
        }
      } catch (err) {
        if (!cancelled) {
          if (!navigator.onLine || isOfflineOrNetworkError(err)) {
            reportNetworkOffline();
            setSyncStatus(hasPendingWritesRef.current ? 'pending' : 'offline');
            setSyncError('');
          } else {
            setSyncStatus('error');
            setSyncError(err instanceof Error ? err.message : 'تعذر الاتصال بقاعدة البيانات السحابية');
          }
        }
      }
    };

    void startSubscription();

    return () => {
      cancelled = true;
      if (unsubFirestore) unsubFirestore();
    };
  }, [user, subscribeNonce]);

  const runCloudTask = useCallback(
    async (task: () => Promise<void>) => {
      if (!user) return;
      setSyncError('');
      if (!navigator.onLine) {
        setSyncStatus('pending');
      } else {
        setSyncStatus('syncing');
      }

      try {
        await task();
        if (navigator.onLine) {
          reportNetworkOnline();
          setSyncStatus(hasPendingWritesRef.current ? 'syncing' : 'synced');
        }
      } catch (err) {
        if (!navigator.onLine || isOfflineOrNetworkError(err)) {
          reportNetworkOffline();
          setSyncStatus('pending');
          setSyncError('');
          return;
        }
        setSyncStatus('error');
        setSyncError(err instanceof Error ? err.message : 'فشلت المزامنة السحابية');
      }
    },
    [user],
  );

  const dispatchCloudEffect = useCallback(
    (uid: string, fx: CloudEffect) => {
      switch (fx.type) {
        case 'quantity':
          return syncQuantityMutation(
            uid,
            fx.sheetId,
            fx.sph,
            fx.cyl,
            fx.newQty,
            fx.delta,
            fx.isDelta,
            fx.outcome,
          );
        case 'undo':
          return syncUndoMutation(
            uid,
            fx.sheetId,
            fx.sph,
            fx.cyl,
            fx.restoreQty,
            fx.currentQty,
            fx.saleIdToDelete,
            fx.finishedIdToDelete,
            fx.finishedToRestore,
          );
        case 'saleMode':
          return syncSaleMode(uid, fx.saleMode);
        case 'thresholds':
          return syncLowThresholds(uid, fx.lowThresholds, fx.sheetIds);
        case 'createSheet':
          return syncCreateCustomSheet(uid, fx.sheetId, fx.sheet, fx.sheetOrder, fx.lowThresholds);
        case 'renameSheet':
          return syncRenameSheet(uid, fx.sheetId, fx.name);
        case 'deleteSheet':
          return syncDeleteCustomSheet(
            uid,
            fx.sheetId,
            fx.sheetOrder,
            fx.lowThresholds,
            fx.removedFinishedIds,
            fx.removedBarcodeIds,
          );
        case 'axis':
          return syncAxisMutation(
            uid,
            fx.sheetId,
            fx.nextSheet,
            fx.removedFinishedIds,
            fx.removedCellKeys,
          );
        case 'restockFinished':
          return syncRestockFinished(
            uid,
            fx.sheetId,
            fx.sph,
            fx.cyl,
            fx.newQty,
            fx.finishedId,
          );
        case 'dropFinished':
          return syncDropFinished(uid, fx.finishedId);
        case 'linkBarcode':
          return syncBarcodeMapping(uid, fx.mapping);
        case 'unlinkBarcode':
          return syncRemoveBarcodeMapping(uid, fx.barcodeId);
        case 'clearSales':
          return syncClearSales(uid, fx.saleIds, fx.summariesToSave);
        case 'upsertAudit':
          return syncUpsertAudit(uid, fx.audit);
        case 'finalizeAudit':
          return syncFinalizeAuditAndApply(uid, fx.audit, fx.appliedOutcomes);
        case 'deleteAudit':
          return syncDeleteAudit(uid, fx.auditId);
        default:
          return Promise.resolve();
      }
    },
    [],
  );

  useEffect(() => {
    if (store.pendingEffects.length === 0) return;
    const effects = store.pendingEffects;
    dispatch({ type: 'ACK_CLOUD_EFFECTS', effectIds: effects.map((fx) => fx.id) });
    if (!user) return;
    for (const fx of effects) {
      void runCloudTask(() => dispatchCloudEffect(user.uid, fx));
    }
  }, [store.pendingEffects, user, runCloudTask, dispatchCloudEffect]);

  const handleQuantityChange = useCallback(
    (
      sheetId: SheetId,
      sph: string,
      cyl: string,
      rawVal: string,
      movementKind?: MovementKind,
    ): { ok: boolean; error?: string } => {
      const check = applyQuantityChange(dataRef.current, sheetId, sph, cyl, rawVal, Date.now(), {
        movementKind,
      });
      if (check.error) {
        return { ok: false, error: check.error };
      }
      if (!check.changed) {
        return { ok: true };
      }
      dispatch({
        type: 'SET_QUANTITY',
        sheetId,
        sph,
        cyl,
        rawVal,
        movementKind,
      });
      return { ok: true };
    },
    [],
  );

  const handleReceiveOrReturn = useCallback(
    (
      sheetId: SheetId,
      sph: string,
      cyl: string,
      deltaStr: string,
      kind: 'receive' | 'return',
    ): { ok: boolean; error?: string } => {
      const check = applyStockDelta(dataRef.current, sheetId, sph, cyl, deltaStr, kind);
      if (check.error || !check.changed) {
        return { ok: false, error: check.error || 'تعذر تنفيذ الحركة' };
      }
      const delta = Number(normalizeArabicDigits(deltaStr).trim());
      dispatch({
        type: 'DELTA_QUANTITY',
        sheetId,
        sph,
        cyl,
        delta,
        movementKind: kind,
      });
      return { ok: true };
    },
    [],
  );

  const handleStepQuantity = useCallback(
    (
      sheetId: SheetId,
      sph: string,
      cyl: string,
      delta: number,
      movementKind: MovementKind,
    ) => {
      dispatch({
        type: 'DELTA_QUANTITY',
        sheetId,
        sph,
        cyl,
        delta,
        movementKind,
      });
    },
    [],
  );

  const handleToggleSaleMode = useCallback((enabled: boolean) => {
    dispatch({ type: 'TOGGLE_SALE_MODE', enabled });
  }, []);

  const handleUpdateThreshold = useCallback((sheetId: SheetId, value: number) => {
    dispatch({ type: 'UPDATE_THRESHOLD', sheetId, value });
  }, []);

  const handleAddSheet = useCallback((options: AddSheetOptions) => {
    const check = addCustomSheet(dataRef.current, options);
    if (!check.ok || !check.newSheetId) {
      return { ok: false, error: check.error };
    }
    dispatch({ type: 'ADD_SHEET', options });
    setHighlight(null);
    setActiveTab(check.newSheetId);
    return { ok: true };
  }, []);

  const handleRenameSheet = useCallback((sheetId: SheetId, newName: string) => {
    const check = renameSheet(dataRef.current, sheetId, newName);
    if (!check.ok) {
      return { ok: false, error: check.error };
    }
    dispatch({ type: 'RENAME_SHEET', sheetId, name: newName });
    return { ok: true };
  }, []);

  const handleDeleteSheet = useCallback((sheetId: SheetId) => {
    const check = deleteCustomSheet(dataRef.current, sheetId);
    if (!check.ok) {
      return { ok: false, error: check.error };
    }
    dispatch({ type: 'DELETE_SHEET', sheetId });
    setHighlight(null);
    setActiveTab((prev) =>
      prev === sheetId ? check.nextData.sheetOrder[0] || 'minus' : prev,
    );
    return { ok: true };
  }, []);

  const handleUpdateStock = useCallback(
    (sheetId: SheetId, sph: string, cyl: string, nextQty: number) => {
      handleQuantityChange(sheetId, sph, cyl, String(Math.max(1, Math.floor(nextQty))));
    },
    [handleQuantityChange],
  );

  const handleAddAxis = useCallback((sheetId: SheetId, axisType: AxisType, val: string) => {
    const check = addAxisValue(dataRef.current, sheetId, axisType, val);
    if (!check.ok) return { ok: false, error: check.error };
    dispatch({ type: 'ADD_AXIS', sheetId, axisType, val });
    return { ok: true };
  }, []);

  const handleRemoveAxis = useCallback((sheetId: SheetId, axisType: AxisType, val: string) => {
    const check = removeAxisValue(dataRef.current, sheetId, axisType, val);
    if (!check.ok) return { ok: false, error: check.error };
    dispatch({ type: 'REMOVE_AXIS', sheetId, axisType, val });
    return { ok: true };
  }, []);

  const handleArrived = useCallback((item: FinishedLens, qty: number) => {
    if (!Number.isInteger(qty) || qty <= 0) return;
    dispatch({ type: 'MARK_ARRIVED', item, qty });
  }, []);

  const handleDropFinished = useCallback((item: FinishedLens) => {
    dispatch({ type: 'DROP_FINISHED', item });
  }, []);

  const handleJumpToCell = useCallback((sheetId: SheetId, sph: string, cyl: string) => {
    setActiveTab(sheetId);
    setHighlight({ s: sheetId, r: sph, c: cyl });
  }, []);

  const handleLinkBarcode = useCallback(
    (rawCode: string, sheetId: SheetId, sph: string, cyl: string) => {
      const check = linkBarcodeToLens(dataRef.current, rawCode, sheetId, sph, cyl);
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
      dispatch({ type: 'LINK_BARCODE', rawCode, sheetId, sph, cyl });
      return { ok: true };
    },
    [],
  );

  const handleUnlinkBarcode = useCallback((rawCode: string) => {
    dispatch({ type: 'UNLINK_BARCODE', rawCode });
  }, []);

  const handleClearSales = useCallback(() => {
    dispatch({ type: 'CLEAR_SALES' });
  }, []);

  const handleStartAudit = useCallback((sheetId: SheetId) => {
    const check = createAuditSession(dataRef.current, sheetId);
    if (!check.ok) return { ok: false, error: check.error };
    dispatch({ type: 'START_AUDIT', sheetId });
    return { ok: true };
  }, []);

  const handleSetAuditCount = useCallback(
    (auditId: string, sph: string, cyl: string, rawVal: string) => {
      const check = setAuditCellCount(dataRef.current, auditId, sph, cyl, rawVal);
      if (!check.ok) return { ok: false, error: check.error };
      dispatch({ type: 'SET_AUDIT_COUNT', auditId, sph, cyl, rawVal });
      return { ok: true };
    },
    [],
  );

  const handleFinalizeAudit = useCallback((auditId: string, applyChanges: boolean) => {
    const check = finalizeAndApplyAudit(dataRef.current, auditId, applyChanges);
    if (!check.ok) return { ok: false, error: check.error };
    dispatch({ type: 'FINALIZE_AUDIT', auditId, applyChanges });
    return { ok: true };
  }, []);

  const handleDeleteAudit = useCallback((auditId: string) => {
    dispatch({ type: 'DELETE_AUDIT', auditId });
  }, []);

  const handleGoogleSignIn = useCallback(async () => {
    if (authInFlightRef.current) return;
    authInFlightRef.current = true;
    setAuthErrorDetails(null);
    try {
      try {
        sessionStorage.removeItem(PENDING_REDIRECT_AUTH_KEY);
      } catch {
        // Ignore storage errors
      }
      const cred = await signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);
      if (cred?.user) {
        setUser(cred.user);
      }
    } finally {
      authInFlightRef.current = false;
    }
  }, []);

  const handleGoogleRedirectSignIn = useCallback(async () => {
    if (authInFlightRef.current) return;
    authInFlightRef.current = true;
    setAuthErrorDetails(null);
    try {
      try {
        sessionStorage.setItem(PENDING_REDIRECT_AUTH_KEY, String(Date.now()));
      } catch {
        // Ignore storage errors
      }
      await signInWithRedirect(auth, googleProvider, browserPopupRedirectResolver);
    } finally {
      authInFlightRef.current = false;
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthErrorDetails(null);
    setCloudConflict(null);
    try {
      localStorage.removeItem(LAST_CLOUD_UID_KEY);
    } catch {
      // Ignore storage errors
    }
    await signOut(auth);
  }, []);

  const handleResolveConflict = useCallback(
    async (choice: 'cloud' | 'local' | 'merge') => {
      if (!cloudConflict) return;
      const { uid, cloudData } = cloudConflict;
      setConflictBusy(true);
      setSyncError('');
      try {
        if (choice === 'cloud') {
          dispatch({ type: 'REPLACE_DATA', nextData: cloudData });
        } else if (choice === 'local') {
          await pushLocalInventoryToCloud(uid, dataRef.current);
        } else {
          const merged = mergeLocalAndCloudInventory(dataRef.current, cloudData);
          dispatch({ type: 'REPLACE_DATA', nextData: merged });
          await pushLocalInventoryToCloud(uid, merged);
        }
        try {
          localStorage.setItem(LAST_CLOUD_UID_KEY, uid);
        } catch {
          // Ignore storage write errors
        }
        setCloudConflict(null);
        setSubscribeNonce((n) => n + 1);
      } catch (err) {
        setSyncStatus('error');
        setSyncError(err instanceof Error ? err.message : 'تعذر حل تعارض المزامنة');
      } finally {
        setConflictBusy(false);
      }
    },
    [cloudConflict],
  );

  const handlePushNow = useCallback(async () => {
    if (!user) return;
    if (!isOnline) {
      setSyncStatus('pending');
      return;
    }
    setSyncStatus('syncing');
    setSyncError('');
    try {
      await pushLocalInventoryToCloud(user.uid, dataRef.current);
      setSyncStatus('synced');
    } catch (err) {
      if (!navigator.onLine || isOfflineOrNetworkError(err)) {
        setSyncStatus('pending');
        setSyncError('');
        return;
      }
      setSyncStatus('error');
      const msg = err instanceof Error ? err.message : 'فشلت المزامنة السحابية';
      setSyncError(msg);
      throw err;
    }
  }, [user, isOnline]);

  const handleExportBackup = useCallback(() => {
    const json = serializeBackup(dataRef.current);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `lens-backup-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleImportBackup = useCallback(
    async (file: File): Promise<{ ok: boolean; message: string }> => {
      try {
        const text = await file.text();
        const imported = parseLegacyOrCurrentBackup(text);
        dispatch({ type: 'REPLACE_DATA', nextData: imported });

        if (user) {
          if (!isOnline) {
            setSyncStatus('pending');
            return {
              ok: true,
              message: 'تم استرجاع النسخة محليًا وستتم مزامنتها تلقائيًا عند عودة الإنترنت.',
            };
          }
          setSyncStatus('syncing');
          setSyncError('');
          try {
            await replaceCloudWithBackupToCloud(user.uid, imported);
            setSyncStatus('synced');
            return { ok: true, message: 'تم استرجاع النسخة الاحتياطية ومزامنتها مع السحابة بنجاح.' };
          } catch (err) {
            if (!navigator.onLine || isOfflineOrNetworkError(err)) {
              setSyncStatus('pending');
              return {
                ok: true,
                message: 'تم استرجاع النسخة محليًا وستتم مزامنتها تلقائيًا عند عودة الإنترنت.',
              };
            }
            setSyncStatus('error');
            throw err;
          }
        }
        return { ok: true, message: 'تم استرجاع النسخة الاحتياطية بنجاح على هذا الجهاز.' };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : 'الملف غير صالح أو تالف.',
        };
      }
    },
    [user, isOnline],
  );

  const lowStockAlerts = useMemo(() => computeLowStockAlerts(data), [data]);
  const activeAuditCount = useMemo(
    () => (data.audits || []).filter((a) => a.status === 'in_progress').length,
    [data.audits],
  );
  const orderedSheetIds = useMemo(() => getOrderedSheetIds(data), [data]);
  const sheetTabs = useMemo(
    () => orderedSheetIds.map((id) => ({ id, name: data.sheets[id]?.name || id })),
    [orderedSheetIds, data.sheets],
  );

  const activeSheet =
    activeTab !== 'fin' &&
    activeTab !== 'search' &&
    activeTab !== 'stats' &&
    activeTab !== 'cloud' &&
    activeTab !== 'qr' &&
    activeTab !== 'audit'
      ? data.sheets[activeTab]
      : undefined;

  const selectTab = (tab: TabId) => {
    setHighlight(null);
    setActiveTab(tab);
  };

  return (
    <div dir="rtl" className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 print:min-h-0 print:bg-white print:text-slate-900">
      <TopNav
        activeTab={activeTab}
        onSelectTab={selectTab}
        sheetTabs={sheetTabs}
        onOpenAddSheet={() => setAddSheetOpen(true)}
        finishedCount={data.finished.length}
        lowAlertCount={lowStockAlerts.length}
        activeAuditCount={activeAuditCount}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        user={user}
        syncStatus={syncStatus}
        isOnline={isOnline}
      />

      <main className="max-w-[1440px] mx-auto px-3 sm:px-6 py-4 sm:py-6 print:max-w-none print:px-0 print:py-0">
        {activeSheet && (
          <SheetMatrixView
            sheetId={activeTab}
            sheet={activeSheet}
            isCoreSheet={isCoreSheetId(activeTab)}
            saleMode={data.saleMode}
            lowThreshold={data.lowThresholds[activeTab] ?? 2}
            highlight={highlight}
            onToggleSaleMode={handleToggleSaleMode}
            onQuantityChange={handleQuantityChange}
            onReceiveOrReturn={handleReceiveOrReturn}
            onAddAxis={handleAddAxis}
            onRemoveAxis={handleRemoveAxis}
            onRenameSheet={handleRenameSheet}
            onDeleteSheet={handleDeleteSheet}
          />
        )}

        {activeTab === 'fin' && (
          <FinishedLensesView
            data={data}
            finished={data.finished}
            lowAlerts={lowStockAlerts}
            lowThresholds={data.lowThresholds}
            sheets={data.sheets}
            onUpdateThreshold={handleUpdateThreshold}
            onUpdateStock={handleUpdateStock}
            onJumpToCell={handleJumpToCell}
            onArrived={handleArrived}
            onDrop={handleDropFinished}
          />
        )}

        {activeTab === 'search' && (
          <SearchLensesView
            data={data}
            onJumpToCell={handleJumpToCell}
            onStepQuantity={handleStepQuantity}
            onSetQuantity={handleQuantityChange}
            onLinkBarcode={handleLinkBarcode}
            onUnlinkBarcode={handleUnlinkBarcode}
          />
        )}

        {activeTab === 'qr' && <QrCatalogView data={data} />}

        {activeTab === 'stats' && (
          <MonthlyStatsView data={data} onClearSales={handleClearSales} />
        )}

        {activeTab === 'audit' && (
          <AuditSessionView
            data={data}
            onStartAudit={handleStartAudit}
            onSetAuditCount={handleSetAuditCount}
            onFinalizeAudit={handleFinalizeAudit}
            onDeleteAudit={handleDeleteAudit}
          />
        )}

        {activeTab === 'cloud' && (
          <CloudSyncView
            user={user}
            syncStatus={syncStatus}
            syncError={syncError}
            isOnline={isOnline}
            initialAuthError={authErrorDetails}
            onGoogleSignIn={handleGoogleSignIn}
            onGoogleRedirectSignIn={handleGoogleRedirectSignIn}
            onSignOut={handleSignOut}
            onPushNow={handlePushNow}
            onExportBackup={handleExportBackup}
            onImportBackup={handleImportBackup}
          />
        )}
      </main>

      <AddSheetModal
        isOpen={addSheetOpen}
        existingSheets={sheetTabs}
        onClose={() => setAddSheetOpen(false)}
        onCreate={handleAddSheet}
      />

      {cloudConflict && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cloud-conflict-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 print:hidden"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 sm:p-6 shadow-xl space-y-4">
            <div className="flex items-center gap-2.5 text-slate-900 dark:text-slate-100">
              <Cloud className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
              <h2 id="cloud-conflict-title" className="text-base sm:text-lg font-bold">
                يوجد بيانات مخزن محلية وسحابية — اختر طريقة المتابعة
              </h2>
            </div>

            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              هذا الجهاز يحتوي على بيانات محلية مسجلة مسبقًا، كما يوجد مخزون محفوظ على حسابك السحابي. اختر كيف تريد المزامنة دون فقدان بياناتك:
            </p>

            <div className="space-y-2 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 rounded-xl p-3">
              <div>
                • <strong className="text-slate-800 dark:text-slate-200">استخدام بيانات السحابة:</strong> تحميل المخزون من السحابة إلى هذا الجهاز.
              </div>
              <div>
                • <strong className="text-slate-800 dark:text-slate-200">رفع بيانات هذا الجهاز:</strong> تحديث السحابة ببيانات هذا الجهاز مع الحفاظ على سجل المبيعات التاريخي.
              </div>
              <div>
                • <strong className="text-slate-800 dark:text-slate-200">دمج البيانات:</strong> الاحتفاظ بكميات السحابة مع دمج المبيعات والخلصانة والباركود والصفحات الإضافية بلا تكرار.
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={conflictBusy}
                onClick={() => void handleResolveConflict('cloud')}
                className="px-3.5 py-2 text-sm font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-60"
              >
                استخدام بيانات السحابة
              </button>
              <button
                type="button"
                disabled={conflictBusy}
                onClick={() => void handleResolveConflict('local')}
                className="px-3.5 py-2 text-sm font-medium border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/50 rounded-lg transition-colors disabled:opacity-60"
              >
                رفع بيانات هذا الجهاز
              </button>
              <button
                type="button"
                disabled={conflictBusy}
                onClick={() => void handleResolveConflict('merge')}
                className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors disabled:opacity-60"
              >
                دمج البيانات (مستحسن)
              </button>
            </div>
          </div>
        </div>
      )}

      {storageWarning && (
        <div
          role="alert"
          className="fixed top-16 left-4 z-40 max-w-md flex items-start gap-2.5 rounded-xl bg-red-600 text-white px-4 py-3 text-xs sm:text-sm shadow-lg print:hidden"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span className="flex-1">{storageWarning}</span>
          <button
            type="button"
            onClick={() => setStorageWarning('')}
            aria-label="إغلاق تحذير مساحة التخزين"
            className="p-0.5 text-red-100 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-4 z-40 max-w-sm flex items-center gap-2 rounded-xl bg-amber-600 text-white px-3.5 py-2 text-xs font-medium shadow-lg print:hidden"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            وضع الأوفلاين — العمل محفوظ محليًا
            {user
              ? ' وسيرفع تلقائيًا عبر ذاكرة Firestore عند عودة الإنترنت'
              : ''}
          </span>
        </div>
      )}

      {store.undoEntry && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-40 max-w-sm flex items-center gap-2.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-700 px-3.5 py-2 text-xs sm:text-sm shadow-lg print:hidden"
        >
          <span className="truncate">{store.undoEntry.label}</span>
          <button
            type="button"
            onClick={() => dispatch({ type: 'UNDO_LAST' })}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>تراجع</span>
          </button>
          <button
            type="button"
            onClick={() => dispatch({ type: 'DISMISS_UNDO' })}
            aria-label="إغلاق إشعار التراجع"
            className="p-0.5 text-slate-400 hover:text-white shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
