import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  browserPopupRedirectResolver,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { CheckCircle2, WifiOff } from 'lucide-react';
import { auth, googleProvider } from './firebase';
import { AddSheetModal } from './components/AddSheetModal';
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
  pushLocalInventoryToCloud,
  subscribeToCloudInventory,
  syncAxisMutation,
  syncBarcodeMapping,
  syncClearSales,
  syncCreateCustomSheet,
  syncDeleteCustomSheet,
  syncDropFinished,
  syncLowThresholds,
  syncQuantityMutation,
  syncRemoveBarcodeMapping,
  syncRenameSheet,
  syncRestockFinished,
  syncSaleMode,
} from './services/cloudSync';
import type {
  AuthErrorDetails,
  AxisType,
  CellHighlight,
  FinishedLens,
  InventoryData,
  SheetId,
  SyncStatus,
  TabId,
} from './types/inventory';
import {
  addAxisValue,
  addCustomSheet,
  type AddSheetOptions,
  applyQuantityChange,
  barcodeDocId,
  buildRedirectBlockedAuthError,
  computeLowStockAlerts,
  createInitialInventory,
  deleteCustomSheet,
  finishedDocId,
  formatFirebaseAuthError,
  getOrderedSheetIds,
  isCoreSheetId,
  isOfflineOrNetworkError,
  linkBarcodeToLens,
  LOCAL_STORAGE_KEY,
  markLensArrived,
  normalizeBarcodeValue,
  parseLegacyOrCurrentBackup,
  parsePendingSyncState,
  PENDING_REDIRECT_AUTH_KEY,
  PENDING_SYNC_STORAGE_KEY,
  type PendingSyncState,
  removeAxisValue,
  renameSheet,
  sanitizeLowThresholds,
  serializeBackup,
  serializePendingSyncState,
  shouldFlagRedirectSessionLost,
  THEME_STORAGE_KEY,
} from './utils/inventoryLogic';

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

function loadInitialPendingSync(): PendingSyncState {
  try {
    return parsePendingSyncState(localStorage.getItem(PENDING_SYNC_STORAGE_KEY));
  } catch {
    return { pending: false, uid: null, updatedAt: 0, changesCount: 0 };
  }
}

export default function App() {
  const [data, setData] = useState<InventoryData>(loadInitialData);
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
  const [pendingSync, setPendingSync] = useState<PendingSyncState>(loadInitialPendingSync);
  const [autoSyncedBanner, setAutoSyncedBanner] = useState(false);
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const authInFlightRef = useRef(false);
  const autoSyncingRef = useRef(false);
  const pendingSyncRef = useRef(pendingSync);
  pendingSyncRef.current = pendingSync;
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

  // Persist locally on every state update
  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, serializeBackup(data));
    } catch {
      // Ignore storage quota errors
    }
  }, [data]);

  // Persist pending offline sync state
  useEffect(() => {
    try {
      localStorage.setItem(PENDING_SYNC_STORAGE_KEY, serializePendingSyncState(pendingSync));
    } catch {
      // Ignore storage quota errors
    }
  }, [pendingSync]);

  // Auto-hide auto-synced confirmation toast
  useEffect(() => {
    if (!autoSyncedBanner) return;
    const timer = window.setTimeout(() => setAutoSyncedBanner(false), 5000);
    return () => window.clearTimeout(timer);
  }, [autoSyncedBanner]);

  const markOfflinePending = useCallback((uid: string) => {
    setPendingSync((prev) => ({
      pending: true,
      uid,
      updatedAt: Date.now(),
      changesCount: (prev.uid === uid || !prev.uid ? prev.changesCount : 0) + 1,
    }));
  }, []);

  const clearOfflinePending = useCallback(() => {
    setPendingSync({ pending: false, uid: null, updatedAt: 0, changesCount: 0 });
  }, []);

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

  // Automatic retry probe when pending offline edits exist or flaky network dropped
  useEffect(() => {
    if (!user) return;
    if (!pendingSync.pending && isOnline) return;

    const triggerRetry = () => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        reportNetworkOnline();
        setRetryTick((t) => t + 1);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') triggerRetry();
    };

    window.addEventListener('focus', triggerRetry);
    document.addEventListener('visibilitychange', handleVisibility);
    const interval = window.setInterval(triggerRetry, 15000);

    return () => {
      window.removeEventListener('focus', triggerRetry);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(interval);
    };
  }, [user, pendingSync.pending, isOnline]);

  // Real-time Firestore Subscription + Automatic Reconnect Sync
  useEffect(() => {
    let unsubFirestore: (() => void) | null = null;
    let cancelled = false;

    if (!user) {
      setSyncStatus(isOnline ? 'local' : 'offline');
      return () => {
        cancelled = true;
      };
    }

    if (!isOnline) {
      setSyncError('');
      setSyncStatus(pendingSyncRef.current.pending ? 'pending' : 'offline');
      return () => {
        cancelled = true;
      };
    }

    const connectAndSync = async () => {
      setSyncError('');
      const hasPendingForUser =
        pendingSyncRef.current.pending &&
        (!pendingSyncRef.current.uid || pendingSyncRef.current.uid === user.uid);

      if (hasPendingForUser && !autoSyncingRef.current) {
        autoSyncingRef.current = true;
        setSyncStatus('syncing');
        try {
          await pushLocalInventoryToCloud(user.uid, dataRef.current);
          if (cancelled) return;
          reportNetworkOnline();
          clearOfflinePending();
          setAutoSyncedBanner(true);
        } catch (err) {
          if (cancelled) return;
          if (!navigator.onLine || isOfflineOrNetworkError(err)) {
            reportNetworkOffline();
            setSyncStatus('pending');
            return;
          }
          setSyncStatus('error');
          setSyncError(err instanceof Error ? err.message : 'تعذر مزامنة التعديلات المعلقة');
          return;
        } finally {
          autoSyncingRef.current = false;
        }
      } else {
        setSyncStatus('connecting');
      }

      if (cancelled) return;

      try {
        const unsub = await subscribeToCloudInventory(user.uid, dataRef.current, {
          onData: (updater) => {
            if (!cancelled && !pendingSyncRef.current.pending) {
              setData((prev) => updater(prev));
            }
          },
          onReady: () => {
            if (!cancelled) {
              reportNetworkOnline();
              setSyncStatus(pendingSyncRef.current.pending ? 'pending' : 'synced');
            }
          },
          onError: (err) => {
            if (!cancelled) {
              if (!navigator.onLine || isOfflineOrNetworkError(err)) {
                reportNetworkOffline();
                setSyncStatus(pendingSyncRef.current.pending ? 'pending' : 'offline');
                setSyncError('');
              } else {
                setSyncStatus('error');
                setSyncError(err.message);
              }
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
            setSyncStatus(pendingSyncRef.current.pending ? 'pending' : 'offline');
            setSyncError('');
          } else {
            setSyncStatus('error');
            setSyncError(err instanceof Error ? err.message : 'تعذر الاتصال بقاعدة البيانات السحابية');
          }
        }
      }
    };

    void connectAndSync();

    return () => {
      cancelled = true;
      if (unsubFirestore) unsubFirestore();
    };
  }, [user, isOnline, retryTick, clearOfflinePending]);

  const runCloudTask = useCallback(
    async (task: () => Promise<void>) => {
      if (!user) return;
      if (!isOnline || pendingSyncRef.current.pending) {
        markOfflinePending(user.uid);
        setSyncStatus('pending');
        setSyncError('');
        return;
      }

      setSyncStatus('syncing');
      setSyncError('');
      try {
        await task();
        reportNetworkOnline();
        setSyncStatus('synced');
      } catch (err) {
        if (!navigator.onLine || isOfflineOrNetworkError(err)) {
          reportNetworkOffline();
          markOfflinePending(user.uid);
          setSyncStatus('pending');
          setSyncError('');
          return;
        }
        setSyncStatus('error');
        setSyncError(err instanceof Error ? err.message : 'فشلت المزامنة السحابية');
      }
    },
    [user, isOnline, markOfflinePending],
  );

  const handleQuantityChange = useCallback(
    (sheetId: SheetId, sph: string, cyl: string, rawVal: string) => {
      const outcome = applyQuantityChange(dataRef.current, sheetId, sph, cyl, rawVal);
      if (!outcome.changed) return;

      setData(outcome.nextData);
      if (user) {
        void runCloudTask(() =>
          syncQuantityMutation(user.uid, sheetId, outcome.nextData.sheets[sheetId], outcome),
        );
      }
    },
    [user, runCloudTask],
  );

  const handleToggleSaleMode = useCallback(
    (enabled: boolean) => {
      setData((prev) => ({ ...prev, saleMode: enabled, _t: Date.now() }));
      if (user) {
        void runCloudTask(() => syncSaleMode(user.uid, enabled));
      }
    },
    [user, runCloudTask],
  );

  const handleUpdateThreshold = useCallback(
    (sheetId: SheetId, value: number) => {
      const orderedIds = getOrderedSheetIds(dataRef.current);
      const nextThresholds = sanitizeLowThresholds(
        {
          ...dataRef.current.lowThresholds,
          [sheetId]: value,
        },
        orderedIds,
      );
      setData((prev) => ({
        ...prev,
        lowThresholds: nextThresholds,
        _t: Date.now(),
      }));
      if (user) {
        void runCloudTask(() => syncLowThresholds(user.uid, nextThresholds, orderedIds));
      }
    },
    [user, runCloudTask],
  );

  const handleAddSheet = useCallback(
    (options: AddSheetOptions) => {
      const outcome = addCustomSheet(dataRef.current, options);
      if (!outcome.ok || !outcome.newSheetId || !outcome.newSheet) {
        return { ok: false, error: outcome.error };
      }

      setData(outcome.nextData);
      setHighlight(null);
      setActiveTab(outcome.newSheetId);

      if (user) {
        const newId = outcome.newSheetId;
        const newSheet = outcome.newSheet;
        const nextOrder = outcome.nextData.sheetOrder;
        const nextThresholds = outcome.nextData.lowThresholds;
        void runCloudTask(() =>
          syncCreateCustomSheet(user.uid, newId, newSheet, nextOrder, nextThresholds),
        );
      }
      return { ok: true };
    },
    [user, runCloudTask],
  );

  const handleRenameSheet = useCallback(
    (sheetId: SheetId, newName: string) => {
      const outcome = renameSheet(dataRef.current, sheetId, newName);
      if (!outcome.ok || !outcome.name) {
        return { ok: false, error: outcome.error };
      }
      setData(outcome.nextData);
      if (user) {
        const cleanName = outcome.name;
        void runCloudTask(() => syncRenameSheet(user.uid, sheetId, cleanName));
      }
      return { ok: true };
    },
    [user, runCloudTask],
  );

  const handleDeleteSheet = useCallback(
    (sheetId: SheetId) => {
      const outcome = deleteCustomSheet(dataRef.current, sheetId);
      if (!outcome.ok) {
        return { ok: false, error: outcome.error };
      }
      setData(outcome.nextData);
      setHighlight(null);
      setActiveTab((prev) =>
        prev === sheetId ? outcome.nextData.sheetOrder[0] || 'minus' : prev,
      );
      if (user) {
        const nextOrder = outcome.nextData.sheetOrder;
        const nextThresholds = outcome.nextData.lowThresholds;
        const removedFinishedIds = outcome.removedFinishedIds;
        const removedBarcodeIds = outcome.removedBarcodeIds;
        void runCloudTask(() =>
          syncDeleteCustomSheet(
            user.uid,
            sheetId,
            nextOrder,
            nextThresholds,
            removedFinishedIds,
            removedBarcodeIds,
          ),
        );
      }
      return { ok: true };
    },
    [user, runCloudTask],
  );

  const handleUpdateStock = useCallback(
    (sheetId: SheetId, sph: string, cyl: string, nextQty: number) => {
      handleQuantityChange(sheetId, sph, cyl, String(Math.max(1, Math.floor(nextQty))));
    },
    [handleQuantityChange],
  );

  const handleAddAxis = useCallback(
    (sheetId: SheetId, axisType: AxisType, val: string) => {
      const outcome = addAxisValue(dataRef.current, sheetId, axisType, val);
      if (!outcome.ok) return { ok: false, error: outcome.error };

      setData(outcome.nextData);
      if (user) {
        void runCloudTask(() =>
          syncAxisMutation(
            user.uid,
            sheetId,
            outcome.nextData.sheets[sheetId],
            outcome.removedFinishedIds,
          ),
        );
      }
      return { ok: true };
    },
    [user, runCloudTask],
  );

  const handleRemoveAxis = useCallback(
    (sheetId: SheetId, axisType: AxisType, val: string) => {
      const outcome = removeAxisValue(dataRef.current, sheetId, axisType, val);
      if (!outcome.ok) return { ok: false, error: outcome.error };

      setData(outcome.nextData);
      if (user) {
        void runCloudTask(() =>
          syncAxisMutation(
            user.uid,
            sheetId,
            outcome.nextData.sheets[sheetId],
            outcome.removedFinishedIds,
          ),
        );
      }
      return { ok: true };
    },
    [user, runCloudTask],
  );

  const handleArrived = useCallback(
    (item: FinishedLens, qty: number) => {
      const outcome = markLensArrived(dataRef.current, item.s, item.r, item.c, qty);
      if (!outcome.ok) return;

      setData(outcome.nextData);
      if (user) {
        const docId = item.id || finishedDocId(item.s, item.r, item.c);
        void runCloudTask(() =>
          syncRestockFinished(user.uid, item.s, outcome.nextData.sheets[item.s], docId),
        );
      }
    },
    [user, runCloudTask],
  );

  const handleDropFinished = useCallback(
    (item: FinishedLens) => {
      const docId = item.id || finishedDocId(item.s, item.r, item.c);
      setData((prev) => ({
        ...prev,
        _t: Date.now(),
        finished: prev.finished.filter((f) => !(f.s === item.s && f.r === item.r && f.c === item.c)),
      }));
      if (user) {
        void runCloudTask(() => syncDropFinished(user.uid, docId));
      }
    },
    [user, runCloudTask],
  );

  const handleJumpToCell = useCallback((sheetId: SheetId, sph: string, cyl: string) => {
    setActiveTab(sheetId);
    setHighlight({ s: sheetId, r: sph, c: cyl });
  }, []);

  const handleQuickSellOne = useCallback(
    (sheetId: SheetId, sph: string, cyl: string, currentQty: number) => {
      handleQuantityChange(sheetId, sph, cyl, String(Math.max(0, currentQty - 1)));
    },
    [handleQuantityChange],
  );

  const handleSetExactQuantity = useCallback(
    (sheetId: SheetId, sph: string, cyl: string, nextQty: number) => {
      handleQuantityChange(sheetId, sph, cyl, String(Math.max(0, Math.floor(nextQty))));
    },
    [handleQuantityChange],
  );

  const handleLinkBarcode = useCallback(
    (rawCode: string, sheetId: SheetId, sph: string, cyl: string) => {
      const outcome = linkBarcodeToLens(dataRef.current, rawCode, sheetId, sph, cyl);
      if (!outcome.ok || !outcome.mapping) {
        return { ok: false, error: outcome.error };
      }
      setData(outcome.nextData);
      if (user) {
        const mapping = outcome.mapping;
        void runCloudTask(() => syncBarcodeMapping(user.uid, mapping));
      }
      return { ok: true };
    },
    [user, runCloudTask],
  );

  const handleUnlinkBarcode = useCallback(
    (rawCode: string) => {
      const code = normalizeBarcodeValue(rawCode);
      const existing = dataRef.current.barcodes?.[code];
      if (!existing) return;
      const bId = existing.id || barcodeDocId(code);
      setData((prev) => {
        const nextBarcodes = { ...prev.barcodes };
        delete nextBarcodes[code];
        return { ...prev, barcodes: nextBarcodes, _t: Date.now() };
      });
      if (user) {
        void runCloudTask(() => syncRemoveBarcodeMapping(user.uid, bId));
      }
    },
    [user, runCloudTask],
  );

  const handleClearSales = useCallback(() => {
    const saleIds = dataRef.current.sales
      .map((s) => s.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    setData((prev) => ({ ...prev, sales: [], _t: Date.now() }));
    if (user && saleIds.length > 0) {
      void runCloudTask(() => syncClearSales(user.uid, saleIds));
    }
  }, [user, runCloudTask]);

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
    clearOfflinePending();
    await signOut(auth);
  }, [clearOfflinePending]);

  const handlePushNow = useCallback(async () => {
    if (!user) return;
    if (!isOnline) {
      markOfflinePending(user.uid);
      setSyncStatus('pending');
      return;
    }
    setSyncStatus('syncing');
    setSyncError('');
    try {
      await pushLocalInventoryToCloud(user.uid, dataRef.current);
      clearOfflinePending();
      setSyncStatus('synced');
    } catch (err) {
      if (!navigator.onLine || isOfflineOrNetworkError(err)) {
        markOfflinePending(user.uid);
        setSyncStatus('pending');
        setSyncError('');
        return;
      }
      setSyncStatus('error');
      const msg = err instanceof Error ? err.message : 'فشلت المزامنة السحابية';
      setSyncError(msg);
      throw err;
    }
  }, [user, isOnline, markOfflinePending, clearOfflinePending]);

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
        setData(imported);

        if (user) {
          if (!isOnline) {
            markOfflinePending(user.uid);
            setSyncStatus('pending');
            return {
              ok: true,
              message: 'تم استرجاع النسخة محليًا وستتم مزامنتها تلقائيًا عند عودة الإنترنت.',
            };
          }
          setSyncStatus('syncing');
          setSyncError('');
          try {
            await pushLocalInventoryToCloud(user.uid, imported);
            clearOfflinePending();
            setSyncStatus('synced');
            return { ok: true, message: 'تم استرجاع النسخة الاحتياطية ومزامنتها مع السحابة بنجاح.' };
          } catch (err) {
            if (!navigator.onLine || isOfflineOrNetworkError(err)) {
              markOfflinePending(user.uid);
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
    [user, isOnline, markOfflinePending, clearOfflinePending],
  );

  const lowStockAlerts = useMemo(() => computeLowStockAlerts(data), [data]);
  const orderedSheetIds = useMemo(() => getOrderedSheetIds(data), [data]);
  const sheetTabs = useMemo(
    () => orderedSheetIds.map((id) => ({ id, name: data.sheets[id]?.name || id })),
    [orderedSheetIds, data.sheets],
  );

  const activeSheet =
    activeTab !== 'fin' && activeTab !== 'search' && activeTab !== 'stats' && activeTab !== 'cloud' && activeTab !== 'qr'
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
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        user={user}
        syncStatus={syncStatus}
        isOnline={isOnline}
        pendingChangesCount={pendingSync.pending ? pendingSync.changesCount : 0}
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
            onQuickSellOne={handleQuickSellOne}
            onSetQuantity={handleSetExactQuantity}
            onLinkBarcode={handleLinkBarcode}
            onUnlinkBarcode={handleUnlinkBarcode}
          />
        )}

        {activeTab === 'qr' && <QrCatalogView data={data} />}

        {activeTab === 'stats' && (
          <MonthlyStatsView data={data} onClearSales={handleClearSales} />
        )}

        {activeTab === 'cloud' && (
          <CloudSyncView
            user={user}
            syncStatus={syncStatus}
            syncError={syncError}
            isOnline={isOnline}
            pendingSync={pendingSync}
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

      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-4 z-40 max-w-sm flex items-center gap-2 rounded-xl bg-amber-600 text-white px-3.5 py-2 text-xs font-medium shadow-lg print:hidden"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            وضع الأوفلاين — العمل محفوظ محليًا
            {user && pendingSync.pending
              ? ` (${pendingSync.changesCount} تعديل بانتظار الإنترنت للمزامنة التلقائية)`
              : ' وسيُزامَن تلقائيًا عند عودة الإنترنت'}
          </span>
        </div>
      )}

      {isOnline && autoSyncedBanner && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-4 z-40 max-w-sm flex items-center gap-2 rounded-xl bg-emerald-600 text-white px-3.5 py-2 text-xs font-medium shadow-lg print:hidden"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>عاد الإنترنت — تمت المزامنة التلقائية لتعديلات الأوفلاين بنجاح.</span>
        </div>
      )}
    </div>
  );
}
