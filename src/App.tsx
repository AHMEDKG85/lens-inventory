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
import { auth, googleProvider } from './firebase';
import { CloudSyncView } from './components/CloudSyncView';
import { FinishedLensesView } from './components/FinishedLensesView';
import { MonthlyStatsView } from './components/MonthlyStatsView';
import { SearchLensesView } from './components/SearchLensesView';
import { SheetMatrixView } from './components/SheetMatrixView';
import { TopNav } from './components/TopNav';
import {
  subscribeToCloudInventory,
  syncAxisMutation,
  syncBarcodeMapping,
  syncClearSales,
  syncDropFinished,
  syncLowThresholds,
  syncQuantityMutation,
  syncRemoveBarcodeMapping,
  syncReplaceAllToCloud,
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
  applyQuantityChange,
  barcodeDocId,
  buildRedirectBlockedAuthError,
  computeLowStockAlerts,
  createInitialInventory,
  finishedDocId,
  formatFirebaseAuthError,
  linkBarcodeToLens,
  LOCAL_STORAGE_KEY,
  markLensArrived,
  normalizeBarcodeValue,
  parseLegacyOrCurrentBackup,
  PENDING_REDIRECT_AUTH_KEY,
  removeAxisValue,
  sanitizeLowThresholds,
  serializeBackup,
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

export default function App() {
  const [data, setData] = useState<InventoryData>(loadInitialData);
  const [activeTab, setActiveTab] = useState<TabId>('minus');
  const [theme, setTheme] = useState<'light' | 'dark'>(loadInitialTheme);
  const [highlight, setHighlight] = useState<CellHighlight | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('local');
  const [syncError, setSyncError] = useState('');
  const [authErrorDetails, setAuthErrorDetails] = useState<AuthErrorDetails | null>(null);

  const authInFlightRef = useRef(false);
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

  // Firebase Auth & Real-time Firestore Subscription
  useEffect(() => {
    let unsubFirestore: (() => void) | null = null;
    let cancelled = false;

    const unsubAuth = onAuthStateChanged(auth, async (nextUser) => {
      if (unsubFirestore) {
        unsubFirestore();
        unsubFirestore = null;
      }

      setUser(nextUser);
      setSyncError('');
      if (nextUser) {
        setAuthErrorDetails(null);
      }

      if (!nextUser) {
        setSyncStatus('local');
        return;
      }

      setSyncStatus('connecting');
      try {
        const unsub = await subscribeToCloudInventory(nextUser.uid, dataRef.current, {
          onData: (updater) => {
            if (!cancelled) {
              setData((prev) => updater(prev));
            }
          },
          onReady: () => {
            if (!cancelled) {
              setSyncStatus('synced');
            }
          },
          onError: (err) => {
            if (!cancelled) {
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
          setSyncStatus('error');
          setSyncError(err instanceof Error ? err.message : 'تعذر الاتصال بقاعدة البيانات السحابية');
        }
      }
    });

    // Complete redirect sign-in flow when returning from Google OAuth redirect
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
        try {
          sessionStorage.removeItem(PENDING_REDIRECT_AUTH_KEY);
        } catch {
          // Ignore storage errors
        }
        const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
        setAuthErrorDetails(formatFirebaseAuthError(err, hostname));
        setActiveTab('cloud');
      });

    return () => {
      cancelled = true;
      unsubAuth();
      if (unsubFirestore) unsubFirestore();
    };
  }, []);

  const runCloudTask = useCallback(async (task: () => Promise<void>) => {
    setSyncStatus('syncing');
    setSyncError('');
    try {
      await task();
      setSyncStatus('synced');
    } catch (err) {
      setSyncStatus('error');
      setSyncError(err instanceof Error ? err.message : 'فشلت المزامنة السحابية');
    }
  }, []);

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
      const nextThresholds = sanitizeLowThresholds({
        ...dataRef.current.lowThresholds,
        [sheetId]: value,
      });
      setData((prev) => ({
        ...prev,
        lowThresholds: nextThresholds,
        _t: Date.now(),
      }));
      if (user) {
        void runCloudTask(() => syncLowThresholds(user.uid, nextThresholds));
      }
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
    await signOut(auth);
  }, []);

  const handlePushNow = useCallback(async () => {
    if (!user) return;
    const current = dataRef.current;
    const finishedIds = current.finished
      .map((f) => f.id || finishedDocId(f.s, f.r, f.c))
      .filter(Boolean);
    const saleIds = current.sales
      .map((s) => s.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const barcodeIds = Object.values(current.barcodes || {})
      .map((b) => b.id || barcodeDocId(b.code))
      .filter(Boolean);
    await runCloudTask(() =>
      syncReplaceAllToCloud(user.uid, current, finishedIds, saleIds, barcodeIds),
    );
  }, [user, runCloudTask]);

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
        const prev = dataRef.current;
        setData(imported);

        if (user) {
          const existingFinishedIds = prev.finished
            .map((f) => f.id || finishedDocId(f.s, f.r, f.c))
            .filter(Boolean);
          const existingSaleIds = prev.sales
            .map((s) => s.id)
            .filter((id): id is string => typeof id === 'string' && id.length > 0);
          const existingBarcodeIds = Object.values(prev.barcodes || {})
            .map((b) => b.id || barcodeDocId(b.code))
            .filter(Boolean);
          await runCloudTask(() =>
            syncReplaceAllToCloud(
              user.uid,
              imported,
              existingFinishedIds,
              existingSaleIds,
              existingBarcodeIds,
            ),
          );
          return { ok: true, message: 'تم استرجاع النسخة الاحتياطية ومزامنتها مع السحابة بنجاح.' };
        }
        return { ok: true, message: 'تم استرجاع النسخة الاحتياطية بنجاح على هذا الجهاز.' };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : 'الملف غير صالح أو تالف.',
        };
      }
    },
    [user, runCloudTask],
  );

  const lowStockAlerts = useMemo(() => computeLowStockAlerts(data), [data]);

  const selectTab = (tab: TabId) => {
    setHighlight(null);
    setActiveTab(tab);
  };

  return (
    <div dir="rtl" className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 print:min-h-0 print:bg-white print:text-slate-900">
      <TopNav
        activeTab={activeTab}
        onSelectTab={selectTab}
        finishedCount={data.finished.length}
        lowAlertCount={lowStockAlerts.length}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        user={user}
        syncStatus={syncStatus}
      />

      <main className="max-w-[1440px] mx-auto px-3 sm:px-6 py-4 sm:py-6 print:max-w-none print:px-0 print:py-0">
        {(activeTab === 'minus' || activeTab === 'plus' || activeTab === 'mix') && (
          <SheetMatrixView
            sheetId={activeTab}
            sheet={data.sheets[activeTab]}
            saleMode={data.saleMode}
            lowThreshold={data.lowThresholds[activeTab]}
            highlight={highlight}
            onToggleSaleMode={handleToggleSaleMode}
            onQuantityChange={handleQuantityChange}
            onAddAxis={handleAddAxis}
            onRemoveAxis={handleRemoveAxis}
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

        {activeTab === 'stats' && (
          <MonthlyStatsView data={data} onClearSales={handleClearSales} />
        )}

        {activeTab === 'cloud' && (
          <CloudSyncView
            user={user}
            syncStatus={syncStatus}
            syncError={syncError}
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
    </div>
  );
}
