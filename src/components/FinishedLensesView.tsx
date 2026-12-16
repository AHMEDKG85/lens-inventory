import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  EyeOff,
  FileSpreadsheet,
  FileText,
  PackageCheck,
  Printer,
  ShoppingCart,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  FinishedLens,
  InventoryData,
  LensSheet,
  LowStockAlertItem,
  LowThresholds,
  PrintMode,
  SheetId,
} from '../types/inventory';
import {
  buildFinishedCsv,
  buildPurchaseOrderCsv,
  buildPurchaseOrderRows,
  buildStockCsv,
  computeDetailedInventoryReport,
  DEFAULT_SHEET_THRESHOLD,
  downloadCsvFile,
  formatLensName,
  formatPurchaseOrderWhatsappText,
  getOrderedSheetIds,
  groupFinishedLensesBySheet,
} from '../utils/inventoryLogic';

interface FinishedLensesViewProps {
  data: InventoryData;
  finished: FinishedLens[];
  lowAlerts: LowStockAlertItem[];
  lowThresholds: LowThresholds;
  sheets: Record<SheetId, LensSheet>;
  onUpdateThreshold: (sheetId: SheetId, value: number) => void;
  onUpdateStock: (sheetId: SheetId, sph: string, cyl: string, nextQty: number) => void;
  onJumpToCell: (sheetId: SheetId, sph: string, cyl: string) => void;
  onArrived: (item: FinishedLens, qty: number) => void;
  onDrop: (item: FinishedLens) => void;
}

export function FinishedLensesView({
  data,
  finished,
  lowAlerts,
  lowThresholds,
  sheets,
  onUpdateThreshold,
  onUpdateStock,
  onJumpToCell,
  onArrived,
  onDrop,
}: FinishedLensesViewProps) {
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [restockInputs, setRestockInputs] = useState<Record<string, string>>({});
  const [restockErrors, setRestockErrors] = useState<Record<string, string>>({});
  const orderedSheetIds = useMemo(() => getOrderedSheetIds(data), [data]);
  const [thresholdDrafts, setThresholdDrafts] = useState<Record<SheetId, string>>(() => {
    const initial: Record<SheetId, string> = {};
    for (const id of orderedSheetIds) {
      initial[id] = String(lowThresholds[id] ?? DEFAULT_SHEET_THRESHOLD);
    }
    return initial;
  });

  const [printMode, setPrintMode] = useState<PrintMode>('detailed');
  const [printedAt, setPrintedAt] = useState<string>(() =>
    new Date().toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }),
  );
  const [includeFinishedInPo, setIncludeFinishedInPo] = useState(true);
  const [poOverrides, setPoOverrides] = useState<Record<string, number>>({});
  const [poCopied, setPoCopied] = useState(false);

  useEffect(() => {
    const next: Record<SheetId, string> = {};
    for (const id of orderedSheetIds) {
      next[id] = String(lowThresholds[id] ?? DEFAULT_SHEET_THRESHOLD);
    }
    setThresholdDrafts(next);
  }, [orderedSheetIds, lowThresholds]);

  const detailedReport = useMemo(() => computeDetailedInventoryReport(data), [data]);
  const finishedGroups = useMemo(
    () => groupFinishedLensesBySheet(finished, sheets, data.sheetOrder),
    [finished, sheets, data.sheetOrder],
  );
  const poRows = useMemo(() => {
    const base = buildPurchaseOrderRows(data, lowAlerts, includeFinishedInPo);
    return base.map((row) => ({
      ...row,
      suggestedQty:
        row.key in poOverrides ? Math.max(0, poOverrides[row.key]) : row.suggestedQty,
    }));
  }, [data, lowAlerts, includeFinishedInPo, poOverrides]);

  const handleCopyWhatsappPo = async () => {
    const text = formatPurchaseOrderWhatsappText(poRows);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setPoCopied(true);
      window.setTimeout(() => setPoCopied(false), 2500);
    } catch {
      // Fallback ignored in restricted clipboard contexts
    }
  };

  const keyOf = (s: SheetId, r: string, c: string) => `${s}|${r}|${c}`;

  const criticalCount = lowAlerts.filter((a) => a.severity === 'critical').length;
  const warningCount = lowAlerts.length - criticalCount;

  const triggerPrint = (mode: PrintMode) => {
    setPrintMode(mode);
    setPrintedAt(new Date().toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }));
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.print();
      });
    });
  };

  const handleThresholdChange = (sheetId: SheetId, raw: string) => {
    setThresholdDrafts((prev) => ({ ...prev, [sheetId]: raw }));
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed >= 1) {
      onUpdateThreshold(sheetId, Math.min(1000, parsed));
    }
  };

  const handleThresholdBlur = (sheetId: SheetId) => {
    const parsed = Number.parseInt(thresholdDrafts[sheetId] || '', 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
      setThresholdDrafts((prev) => ({
        ...prev,
        [sheetId]: String(lowThresholds[sheetId]),
      }));
      return;
    }
    const clamped = Math.min(1000, parsed);
    setThresholdDrafts((prev) => ({ ...prev, [sheetId]: String(clamped) }));
    if (clamped !== lowThresholds[sheetId]) {
      onUpdateThreshold(sheetId, clamped);
    }
  };

  const handleLowRestock = (alert: LowStockAlertItem) => {
    const key = keyOf(alert.sheetId, alert.sph, alert.cyl);
    const parsed = Number.parseInt(restockInputs[key] || '', 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      setRestockErrors((prev) => ({ ...prev, [key]: 'اكتب كمية أكبر من صفر' }));
      return;
    }
    setRestockErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setRestockInputs((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    onUpdateStock(alert.sheetId, alert.sph, alert.cyl, parsed);
  };

  const handleArrive = (item: FinishedLens) => {
    const key = keyOf(item.s, item.r, item.c);
    const parsed = Number.parseInt(inputs[key] || '', 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      setErrors((prev) => ({ ...prev, [key]: 'اكتب عدد أكبر من صفر' }));
      return;
    }
    setErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setInputs((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    onArrived(item, parsed);
  };

  return (
    <>
      <div className="space-y-8 max-w-5xl print:hidden">
        {/* Low Stock Visual Alert System */}
        <section className="space-y-4" aria-labelledby="low-stock-heading">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <h1 id="low-stock-heading" className="text-lg font-bold text-slate-900 dark:text-slate-100">
                تنبيهات المخزون المنخفض
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                <span>
                  إجمالي التنبيهات:{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {lowAlerts.length}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  حرج (قطعة واحدة):{' '}
                  <strong className="font-mono tabular-nums text-red-600 dark:text-red-400">
                    {criticalCount}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  منخفض:{' '}
                  <strong className="font-mono tabular-nums text-amber-700 dark:text-amber-400">
                    {warningCount}
                  </strong>
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadCsvFile(
                    `lens-stock-${new Date().toISOString().slice(0, 10)}.csv`,
                    buildStockCsv(data),
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                <span>تصدير المخزون CSV</span>
              </button>
              <button
                type="button"
                onClick={() => triggerPrint('detailed')}
                aria-label="طباعة التقرير المفصل للعدسات والجرد"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Printer className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
                <span>طباعة التقرير المفصل</span>
              </button>
              <button
                type="button"
                onClick={() => triggerPrint('finished-only')}
                aria-label="طباعة العدسات الخلصانة بالمقاسات فقط"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>طباعة الخلصانة بالمقاسات ({finished.length})</span>
              </button>
            </div>
          </div>

        {/* Per-Type Minimum Threshold Settings */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
            <SlidersHorizontal className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
            <span>الحد الأدنى للتنبيه لكل نوع عدسة</span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            يظهر التنبيه تلقائيًا لأي عدسة متوفرة تقل كميتها عن الحد الأدنى المحدد أو تساويه.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {orderedSheetIds.map((sId) => {
              const sheetName = sheets[sId]?.name || sId;
              const inputId = `threshold-${sId}`;
              return (
                <div
                  key={sId}
                  className="flex items-center justify-between gap-3 px-3 py-2 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 rounded-lg"
                >
                  <label
                    htmlFor={inputId}
                    dir="auto"
                    className="text-sm font-mono font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap"
                  >
                    {sheetName}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-slate-500 dark:text-slate-400">≤</span>
                    <input
                      id={inputId}
                      type="number"
                      min={1}
                      max={1000}
                      inputMode="numeric"
                      aria-label={`الحد الأدنى لعدسات ${sheetName}`}
                      value={thresholdDrafts[sId] ?? String(lowThresholds[sId] ?? DEFAULT_SHEET_THRESHOLD)}
                      onChange={(e) => handleThresholdChange(sId, e.target.value)}
                      onBlur={() => handleThresholdBlur(sId)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      className="w-20 px-2.5 py-1 text-sm font-mono tabular-nums text-center bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Visual Alert Banner + Low Stock Table */}
        {lowAlerts.length === 0 ? (
          <div className="bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/70 rounded-xl p-5 flex items-center gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <p className="text-sm text-emerald-900 dark:text-emerald-200">
              جميع المقاسات المتوفرة أعلى من الحد الأدنى المحدد حاليًا.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div
              role="status"
              className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-xl border ${
                criticalCount > 0
                  ? 'bg-red-50/80 dark:bg-red-950/35 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-100'
                  : 'bg-amber-50/80 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/70 text-amber-900 dark:text-amber-100'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-medium">
                {criticalCount > 0 ? (
                  <AlertOctagon className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                )}
                <span>
                  يوجد <strong className="font-mono tabular-nums">{lowAlerts.length}</strong> مقاس وصل إلى كمية منخفضة ويحتاج لإعادة التوريد.
                </span>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="hidden md:grid md:grid-cols-[minmax(190px,1.5fr)_95px_110px_170px_135px] gap-3 px-4 py-3 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <div>العدسة</div>
                <div>الحالة</div>
                <div>الكمية / الحد</div>
                <div>تحديث الكمية</div>
                <div>الجدول</div>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {lowAlerts.map((alert) => {
                  const key = keyOf(alert.sheetId, alert.sph, alert.cyl);
                  const label = formatLensName(
                    sheets[alert.sheetId]?.name || alert.sheetId,
                    alert.sph,
                    alert.cyl,
                  );
                  const isCritical = alert.severity === 'critical';
                  const pct = Math.min(100, Math.round((alert.qty / Math.max(1, alert.threshold)) * 100));
                  const err = restockErrors[key];

                  return (
                    <div
                      key={key}
                      className={`grid grid-cols-1 md:grid-cols-[minmax(190px,1.5fr)_95px_110px_170px_135px] gap-3 md:items-center px-4 py-3.5 transition-colors ${
                        isCritical
                          ? 'bg-red-50/35 dark:bg-red-950/15 hover:bg-red-50/70 dark:hover:bg-red-950/30'
                          : 'bg-amber-50/25 dark:bg-amber-950/10 hover:bg-amber-50/50 dark:hover:bg-amber-950/25'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 md:block">
                        <div className="font-mono font-medium text-slate-900 dark:text-slate-100 text-right" dir="ltr">
                          {label}
                        </div>
                        <div className="md:hidden shrink-0">
                          {isCritical ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-md bg-red-100 dark:bg-red-950/80 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/80">
                              <AlertOctagon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>حرج</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-md bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/80">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>منخفض</span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="hidden md:block whitespace-nowrap">
                        {isCritical ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-md bg-red-100 dark:bg-red-950/80 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/80">
                            <AlertOctagon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>حرج</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-md bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/80">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>منخفض</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between md:flex-col md:items-start gap-2 md:gap-1">
                        <span className="font-mono tabular-nums text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                          <span className="md:hidden text-slate-500 dark:text-slate-400 font-normal">المخزون: </span>
                          {alert.qty} / {alert.threshold}
                        </span>
                        <div className="w-24 md:w-20 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-sm overflow-hidden">
                          <div
                            className={`h-full ${isCritical ? 'bg-red-600' : 'bg-amber-500'}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        {alert.coverageDays !== null && alert.coverageDays !== undefined && (
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                            تغطية: ~{alert.coverageDays} يوم
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 md:contents">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={1}
                              inputMode="numeric"
                              aria-label={`الكمية الجديدة للعدسة ${label}`}
                              value={restockInputs[key] || ''}
                              onChange={(e) => {
                                setRestockInputs((prev) => ({ ...prev, [key]: e.target.value }));
                                if (err) {
                                  setRestockErrors((prev) => {
                                    const next = { ...prev };
                                    delete next[key];
                                    return next;
                                  });
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleLowRestock(alert);
                              }}
                              placeholder="الكمية"
                              className="w-20 px-2 py-1 text-sm font-mono tabular-nums bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
                            />
                            <button
                              type="button"
                              onClick={() => handleLowRestock(alert)}
                              aria-label={`تزويد ${label}`}
                              className="px-2.5 py-1 text-xs sm:text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
                            >
                              تزويد
                            </button>
                          </div>
                          {err && (
                            <span role="alert" className="text-xs text-red-600 dark:text-red-400">
                              {err}
                            </span>
                          )}
                        </div>

                        <div className="whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onJumpToCell(alert.sheetId, alert.sph, alert.cyl)}
                            aria-label={`افتح في الجدول ${label}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <span>افتح في الجدول</span>
                            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Purchase Order Builder */}
      {poRows.length > 0 && (
        <section className="space-y-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5" aria-labelledby="po-heading">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <h2 id="po-heading" className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>قائمة طلب الشراء المقترحة ({poRows.length})</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                يمكنك تعديل الكميات المطلوبة ثم نسخ القائمة للواتساب أو تصديرها كملف CSV للمورّد.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeFinishedInPo}
                  onChange={(e) => setIncludeFinishedInPo(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                />
                <span>تضمين الخلصانة</span>
              </label>

              <button
                type="button"
                onClick={() => void handleCopyWhatsappPo()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors whitespace-nowrap"
              >
                {poCopied ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>{poCopied ? 'تم النسخ للواتساب' : 'نسخ لواتساب'}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  downloadCsvFile(
                    `purchase-order-${new Date().toISOString().slice(0, 10)}.csv`,
                    buildPurchaseOrderCsv(poRows),
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 rounded-lg transition-colors whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span>تصدير CSV</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300">
                  <th scope="col" className="px-3 py-2">العدسة</th>
                  <th scope="col" className="px-3 py-2">الحالي / الحد</th>
                  <th scope="col" className="px-3 py-2">التغطية</th>
                  <th scope="col" className="px-3 py-2">الكمية المطلوبة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {poRows.map((row) => (
                  <tr key={`po-${row.key}`}>
                    <td className="px-3 py-2 font-mono text-right" dir="ltr">
                      {formatLensName(row.sheetName, row.sph, row.cyl)}
                    </td>
                    <td className="px-3 py-2 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {row.currentQty} / {row.threshold}
                    </td>
                    <td className="px-3 py-2 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {row.coverageDays === null ? '—' : row.coverageDays === 0 ? 'نفذت' : `~${row.coverageDays} ي`}
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min={0}
                        max={10000}
                        aria-label={`الكمية المطلوبة لـ ${row.sheetName} ${row.sph} ${row.cyl}`}
                        value={row.suggestedQty}
                        onChange={(e) => {
                          const n = Math.max(0, Math.floor(Number(e.target.value) || 0));
                          setPoOverrides((prev) => ({ ...prev, [row.key]: n }));
                        }}
                        className="w-20 px-2 py-1 text-sm font-mono tabular-nums text-center bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:border-blue-500"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Finished (Out of Stock) Lenses List */}
      <section className="space-y-4" aria-labelledby="finished-lenses-heading">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
          <div className="space-y-1">
            <h2 id="finished-lenses-heading" className="text-lg font-bold text-slate-900 dark:text-slate-100">
              العدسات الخلصانة ({finished.length})
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              اكتب الكمية الواصلة واضغط &quot;وصلت&quot; لإعادتها إلى مكانها في الجدول تلقائيًا.
            </p>
          </div>
          {finished.length > 0 && (
            <button
              type="button"
              onClick={() =>
                downloadCsvFile(
                  `finished-lenses-${new Date().toISOString().slice(0, 10)}.csv`,
                  buildFinishedCsv(data),
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 rounded-lg transition-colors whitespace-nowrap"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span>تصدير الخلصانة CSV</span>
            </button>
          )}
        </div>

        {finished.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-2">
            <PackageCheck className="w-9 h-9 text-emerald-600 dark:text-emerald-400 mx-auto" aria-hidden="true" />
            <p className="text-base font-bold text-slate-900 dark:text-slate-100">
              لا توجد عدسات خلصانة حاليًا
            </p>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              عندما تصل كمية أي عدسة في الجداول إلى 0 ستظهر هنا تلقائيًا لمتابعة توريدها.
            </p>
          </div>
        ) : (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th scope="col" className="px-4 py-3">العدسة</th>
                    <th scope="col" className="px-4 py-3">تاريخ الخلاص</th>
                    <th scope="col" className="px-4 py-3">وصل كام؟</th>
                    <th scope="col" className="px-4 py-3">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                  {finished.map((item) => {
                    const key = keyOf(item.s, item.r, item.c);
                    const label = formatLensName(sheets[item.s]?.name || item.s, item.r, item.c);
                    const dateStr = new Date(item.t).toLocaleDateString('ar-EG');
                    const err = errors[key];

                    return (
                      <tr key={key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100" dir="ltr">
                          <div className="text-right font-mono">{label}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {dateStr}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-col gap-1">
                            <input
                              type="number"
                              min={1}
                              inputMode="numeric"
                              aria-label={`الكمية الواصلة للعدسة ${label}`}
                              value={inputs[key] || ''}
                              onChange={(e) => {
                                setInputs((prev) => ({ ...prev, [key]: e.target.value }));
                                if (err) {
                                  setErrors((prev) => {
                                    const next = { ...prev };
                                    delete next[key];
                                    return next;
                                  });
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleArrive(item);
                              }}
                              placeholder="الكمية"
                              className="w-24 px-2.5 py-1.5 text-sm font-mono tabular-nums bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
                            />
                            {err && (
                              <span role="alert" className="text-xs text-red-600 dark:text-red-400">
                                {err}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleArrive(item)}
                              aria-label={`وصلت ${label}`}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
                            >
                              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                              <span>وصلت</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onDrop(item)}
                              aria-label={`إخفاء ${label}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
                            >
                              <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>إخفاء</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
      </div>

      {/* Dedicated Print Report Sheet (Visible only in @media print) */}
      <div
        id="print-report-sheet"
        data-print-mode={printMode}
        className="hidden print:block text-slate-900 bg-white space-y-5"
      >
        <header className="pb-3 border-b-2 border-slate-900 flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-slate-900">
              {printMode === 'finished-only'
                ? 'مخزن العدسات — كشف العدسات التي نفذت بالمقاسات'
                : 'مخزن العدسات — التقرير المفصل للجرد والمخزون'}
            </h1>
            <p className="text-xs text-slate-600">
              {printMode === 'finished-only'
                ? 'قائمة مخصصة بالعدسات الخلصانة مرتبة حسب النوع والمقاسات (SPH / CYL) لإعادة التوريد.'
                : 'تقرير شامل يتضمن ملخص الجرد الحالي بالمقاسات، تنبيهات المخزون المنخفض، والعدسات الخلصانة.'}
            </p>
          </div>
          <div className="text-left text-xs text-slate-600 space-y-0.5 shrink-0">
            <div>
              تاريخ الطباعة: <strong className="font-mono text-slate-900">{printedAt}</strong>
            </div>
            <div>
              {printMode === 'finished-only' ? (
                <>
                  إجمالي المقاسات الخلصانة:{' '}
                  <strong className="font-mono tabular-nums text-slate-900">{finished.length}</strong>
                </>
              ) : (
                <>
                  إجمالي القطع:{' '}
                  <strong className="font-mono tabular-nums text-slate-900">
                    {detailedReport.totalUnits}
                  </strong>
                </>
              )}
            </div>
          </div>
        </header>

        {printMode === 'finished-only' ? (
          <div className="space-y-5">
            {finishedGroups.length === 0 ? (
              <div className="border border-slate-300 rounded-lg p-6 text-center text-sm text-slate-700">
                لا توجد عدسات خلصانة (نفذت) حاليًا.
              </div>
            ) : (
              finishedGroups.map((group) => (
                <section key={group.sheetId} className="space-y-2 print-avoid-break">
                  <div className="flex items-center justify-between border-b border-slate-300 pb-1">
                    <h2 className="text-sm font-bold text-slate-900" dir="ltr">
                      {group.sheetName}
                    </h2>
                    <span className="text-xs text-slate-600">
                      عدد المقاسات: <strong className="font-mono tabular-nums">{group.items.length}</strong>
                    </span>
                  </div>

                  <table className="w-full border-collapse text-xs print-table">
                    <thead>
                      <tr className="bg-slate-100 border border-slate-300 text-slate-800">
                        <th className="border border-slate-300 px-2.5 py-1.5 text-center w-10">#</th>
                        <th className="border border-slate-300 px-3 py-1.5 text-center font-mono">SPH</th>
                        <th className="border border-slate-300 px-3 py-1.5 text-center font-mono">CYL</th>
                        <th className="border border-slate-300 px-3 py-1.5 text-center">تاريخ الخلاص</th>
                        <th className="border border-slate-300 px-3 py-1.5 text-center w-36">الكمية المطلوبة</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.items.map((item, idx) => (
                        <tr key={`${item.s}|${item.r}|${item.c}`}>
                          <td className="border border-slate-300 px-2.5 py-1.5 text-center font-mono tabular-nums text-slate-600">
                            {idx + 1}
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-semibold" dir="ltr">
                            {item.r}
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-semibold" dir="ltr">
                            {item.c}
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-center text-slate-700">
                            {new Date(item.t).toLocaleDateString('ar-EG')}
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5" />
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ))
            )}

            <footer className="pt-4 border-t border-slate-300 text-xs text-slate-600 flex items-center justify-between gap-4 print-avoid-break">
              <span>ملاحظات التوريد: ....................................................................................</span>
              <span>التوقيع: ........................</span>
            </footer>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Inventory Summary Grid */}
            <div className="grid grid-cols-4 gap-3 print-avoid-break">
              <div className="border border-slate-300 rounded-md p-2.5">
                <div className="text-[11px] text-slate-600">إجمالي القطع بالمخزن</div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {detailedReport.totalUnits}
                </div>
              </div>
              <div className="border border-slate-300 rounded-md p-2.5">
                <div className="text-[11px] text-slate-600">المقاسات المتوفرة</div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {detailedReport.totalStockedPowers}
                </div>
              </div>
              <div className="border border-slate-300 rounded-md p-2.5">
                <div className="text-[11px] text-slate-600">تنبيهات المخزون المنخفض</div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {detailedReport.totalLowCount}
                </div>
              </div>
              <div className="border border-slate-300 rounded-md p-2.5">
                <div className="text-[11px] text-slate-600">العدسات الخلصانة</div>
                <div className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {detailedReport.totalFinishedCount}
                </div>
              </div>
            </div>

            {/* Low Stock Alerts Summary in Detailed Print */}
            {lowAlerts.length > 0 && (
              <section className="space-y-2">
                <h2 className="text-sm font-bold text-slate-900 border-b border-slate-300 pb-1">
                  تنبيهات المخزون المنخفض ({lowAlerts.length})
                </h2>
                <table className="w-full border-collapse text-xs print-table">
                  <thead>
                    <tr className="bg-slate-100 border border-slate-300">
                      <th className="border border-slate-300 px-3 py-1.5 text-right">العدسة</th>
                      <th className="border border-slate-300 px-3 py-1.5 text-center">الحالة</th>
                      <th className="border border-slate-300 px-3 py-1.5 text-center">الكمية الحالية</th>
                      <th className="border border-slate-300 px-3 py-1.5 text-center">الحد الأدنى</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lowAlerts.map((alert) => (
                      <tr key={`print-low-${alert.sheetId}|${alert.sph}|${alert.cyl}`}>
                        <td className="border border-slate-300 px-3 py-1.5 font-mono text-right" dir="ltr">
                          {formatLensName(sheets[alert.sheetId]?.name || alert.sheetId, alert.sph, alert.cyl)}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-semibold">
                          {alert.severity === 'critical' ? 'حرج' : 'منخفض'}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono tabular-nums">
                          {alert.qty}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono tabular-nums">
                          {alert.threshold}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}

            {/* Finished Lenses Summary in Detailed Print */}
            {finishedGroups.length > 0 && (
              <section className="space-y-2">
                <h2 className="text-sm font-bold text-slate-900 border-b border-slate-300 pb-1">
                  العدسات الخلصانة — نفذت ({finished.length})
                </h2>
                <table className="w-full border-collapse text-xs print-table">
                  <thead>
                    <tr className="bg-slate-100 border border-slate-300">
                      <th className="border border-slate-300 px-3 py-1.5 text-right">النوع</th>
                      <th className="border border-slate-300 px-3 py-1.5 text-center font-mono">SPH</th>
                      <th className="border border-slate-300 px-3 py-1.5 text-center font-mono">CYL</th>
                      <th className="border border-slate-300 px-3 py-1.5 text-center">تاريخ الخلاص</th>
                    </tr>
                  </thead>
                  <tbody>
                    {finishedGroups.flatMap((group) =>
                      group.items.map((item) => (
                        <tr key={`print-fin-${item.s}|${item.r}|${item.c}`}>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-right" dir="ltr">
                            {group.sheetName}
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-center font-mono" dir="ltr">
                            {item.r}
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-center font-mono" dir="ltr">
                            {item.c}
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-center">
                            {new Date(item.t).toLocaleDateString('ar-EG')}
                          </td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </section>
            )}

            {/* Detailed Current Stock Breakdown per Lens Type */}
            <section className="space-y-4">
              <h2 className="text-sm font-bold text-slate-900 border-b border-slate-300 pb-1">
                تفاصيل الجرد الحالي بالمقاسات
              </h2>
              {detailedReport.groups.map((group) => (
                <div key={`print-sheet-${group.sheetId}`} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <h3 className="font-bold font-mono text-slate-900" dir="ltr">
                      {group.sheetName}
                    </h3>
                    <div className="text-slate-600">
                      <span>
                        القطع: <strong className="font-mono tabular-nums text-slate-900">{group.totalUnits}</strong>
                      </span>
                      {' · '}
                      <span>
                        المقاسات: <strong className="font-mono tabular-nums text-slate-900">{group.stockedCount}</strong>
                      </span>
                      {' · '}
                      <span>
                        الحد الأدنى: <strong className="font-mono tabular-nums text-slate-900">{group.threshold}</strong>
                      </span>
                    </div>
                  </div>

                  {group.items.length === 0 ? (
                    <p className="text-xs text-slate-500 border border-slate-200 rounded px-3 py-2">
                      لا توجد كميات مسجلة في هذا الجدول حاليًا.
                    </p>
                  ) : (
                    <table className="w-full border-collapse text-xs print-table">
                      <thead>
                        <tr className="bg-slate-100 border border-slate-300">
                          <th className="border border-slate-300 px-3 py-1.5 text-center font-mono">SPH</th>
                          <th className="border border-slate-300 px-3 py-1.5 text-center font-mono">CYL</th>
                          <th className="border border-slate-300 px-3 py-1.5 text-center">الكمية</th>
                          <th className="border border-slate-300 px-3 py-1.5 text-center">الحالة</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.map((item) => (
                          <tr key={`print-stock-${item.sheetId}|${item.sph}|${item.cyl}`}>
                            <td className="border border-slate-300 px-3 py-1 text-center font-mono" dir="ltr">
                              {item.sph}
                            </td>
                            <td className="border border-slate-300 px-3 py-1 text-center font-mono" dir="ltr">
                              {item.cyl}
                            </td>
                            <td className="border border-slate-300 px-3 py-1 text-center font-mono tabular-nums font-semibold">
                              {item.qty}
                            </td>
                            <td className="border border-slate-300 px-3 py-1 text-center">
                              {item.isLow ? 'منخفض' : 'متوفر'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ))}
            </section>
          </div>
        )}
      </div>
    </>
  );
}


