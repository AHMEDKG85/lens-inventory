import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  History,
  Play,
  ScanBarcode,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { AuditSession, InventoryData, SheetId } from '../types/inventory';
import {
  computeAuditVariances,
  getOrderedSheetIds,
  normalizeArabicDigits,
  resolveBarcodeLookup,
} from '../utils/inventoryLogic';

interface AuditSessionViewProps {
  data: InventoryData;
  onStartAudit: (sheetId: SheetId) => { ok: boolean; error?: string };
  onSetAuditCount: (
    auditId: string,
    sph: string,
    cyl: string,
    rawVal: string,
  ) => { ok: boolean; error?: string };
  onFinalizeAudit: (
    auditId: string,
    applyChanges: boolean,
  ) => { ok: boolean; error?: string };
  onDeleteAudit: (auditId: string) => void;
}

type VarianceFilter = 'all' | 'variance' | 'uncounted';

export function AuditSessionView({
  data,
  onStartAudit,
  onSetAuditCount,
  onFinalizeAudit,
  onDeleteAudit,
}: AuditSessionViewProps) {
  const orderedSheetIds = useMemo(() => getOrderedSheetIds(data), [data]);
  const audits = useMemo(() => data.audits || [], [data.audits]);
  const activeAudits = useMemo(
    () => audits.filter((a) => a.status === 'in_progress'),
    [audits],
  );
  const completedAudits = useMemo(
    () => audits.filter((a) => a.status === 'completed'),
    [audits],
  );

  const [selectedSheetId, setSelectedSheetId] = useState<SheetId>(
    () => activeAudits[0]?.sheetId || orderedSheetIds[0] || 'minus',
  );
  const [selectedAuditId, setSelectedAuditId] = useState<string>(
    () => activeAudits[0]?.id || '',
  );
  const [query, setQuery] = useState('');
  const [barcodeInput, setBarcodeInput] = useState('');
  const [barcodeFeedback, setBarcodeFeedback] = useState('');
  const [filterMode, setFilterMode] = useState<VarianceFilter>('all');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [cellError, setCellError] = useState('');
  const [confirmApply, setConfirmApply] = useState<'apply' | 'close-only' | null>(null);
  const [pendingSelectSheet, setPendingSelectSheet] = useState<SheetId | null>(null);

  useEffect(() => {
    if (pendingSelectSheet) {
      const created = activeAudits.find((a) => a.sheetId === pendingSelectSheet);
      if (created) {
        setSelectedAuditId(created.id);
        setPendingSelectSheet(null);
        return;
      }
    }
    if (!selectedAuditId || !audits.some((a) => a.id === selectedAuditId)) {
      const next = activeAudits[0]?.id || audits[0]?.id || '';
      setSelectedAuditId(next);
    }
  }, [audits, activeAudits, selectedAuditId, pendingSelectSheet]);

  const currentAudit: AuditSession | undefined = useMemo(
    () => audits.find((a) => a.id === selectedAuditId),
    [audits, selectedAuditId],
  );

  useEffect(() => {
    setDrafts({});
    setCellError('');
    setConfirmApply(null);
    setBarcodeFeedback('');
  }, [currentAudit?.id]);

  const summary = useMemo(() => {
    if (!currentAudit) return null;
    return computeAuditVariances(data, currentAudit);
  }, [data, currentAudit]);

  const visibleRows = useMemo(() => {
    if (!summary) return [];
    const needle = normalizeArabicDigits(query).trim().toLowerCase();
    return summary.rows.filter((row) => {
      if (filterMode === 'variance' && row.status !== 'shortage' && row.status !== 'surplus') {
        return false;
      }
      if (filterMode === 'uncounted' && row.status !== 'uncounted') {
        return false;
      }
      if (!needle) return true;
      return `${row.sph} ${row.cyl}`.toLowerCase().includes(needle);
    });
  }, [summary, filterMode, query]);

  const handleStartSession = () => {
    const res = onStartAudit(selectedSheetId);
    if (!res.ok) {
      setCellError(res.error || 'تعذر بدء جلسة الجرد');
      return;
    }
    const existing = activeAudits.find((a) => a.sheetId === selectedSheetId);
    if (existing) {
      setSelectedAuditId(existing.id);
    } else {
      setPendingSelectSheet(selectedSheetId);
    }
  };

  const commitCount = (sph: string, cyl: string, rawVal: string) => {
    if (!currentAudit || currentAudit.status === 'completed') return;
    setCellError('');
    const key = `${sph}|${cyl}`;
    const res = onSetAuditCount(currentAudit.id, sph, cyl, rawVal);
    if (!res.ok) {
      setCellError(res.error || 'اكتب رقمًا صحيحًا (٠ أو أكبر)');
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleBarcodeIncrement = () => {
    if (!currentAudit || currentAudit.status === 'completed') return;
    setBarcodeFeedback('');
    const lookup = resolveBarcodeLookup(data, barcodeInput);
    if (lookup.kind !== 'matched') {
      setBarcodeFeedback('الكود غير معروف أو غير مربوط بعدسة.');
      return;
    }
    if (lookup.sheetId !== currentAudit.sheetId) {
      const sheetName = data.sheets[lookup.sheetId]?.name || lookup.sheetId;
      setBarcodeFeedback(`العدسة تنتمي لصفحة "${sheetName}" وليس هذه الجلسة.`);
      return;
    }
    const key = `${lookup.sph}|${lookup.cyl}`;
    const prevCount = currentAudit.counts[key] ?? 0;
    const nextCount = prevCount + 1;
    const res = onSetAuditCount(currentAudit.id, lookup.sph, lookup.cyl, String(nextCount));
    if (res.ok) {
      setBarcodeInput('');
      setBarcodeFeedback(`تم احتساب SPH ${lookup.sph} / CYL ${lookup.cyl} ← العدد الفعلي: ${nextCount}`);
    }
  };

  return (
    <section className="space-y-6 max-w-6xl">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <ClipboardCheck className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>جلسات الجرد الفعلي</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            قارن الجرد الفعلي على الرف مع رصيد النظام، واعتمد الفروقات كتسوية جرد (correction) دون التأثير على إحصائيات المبيعات.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="اختيار صفحة للجرد"
            value={selectedSheetId}
            onChange={(e) => setSelectedSheetId(e.target.value)}
            className="px-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
          >
            {orderedSheetIds.map((id) => (
              <option key={id} value={id}>
                {data.sheets[id]?.name || id}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleStartSession}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
          >
            <Play className="w-4 h-4" aria-hidden="true" />
            <span>بدء جلسة جرد</span>
          </button>
        </div>
      </div>

      {/* Active & Saved Sessions Selector */}
      {audits.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {audits.map((audit) => {
            const isSelected = audit.id === currentAudit?.id;
            return (
              <button
                key={audit.id}
                type="button"
                onClick={() => setSelectedAuditId(audit.id)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-lg border transition-colors ${
                  isSelected
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-400'
                }`}
              >
                <span dir="auto">{audit.sheetName}</span>
                <span
                  className={`px-1.5 py-0.5 text-[11px] rounded ${
                    audit.status === 'in_progress'
                      ? isSelected
                        ? 'bg-blue-500 text-white'
                        : 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300'
                      : isSelected
                        ? 'bg-blue-500 text-white'
                        : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                  }`}
                >
                  {audit.status === 'in_progress' ? 'جارية' : 'معتمدة'}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!currentAudit || !summary ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-2">
          <ClipboardCheck className="w-9 h-9 text-blue-600 dark:text-blue-400 mx-auto" aria-hidden="true" />
          <p className="text-base font-bold text-slate-900 dark:text-slate-100">
            لا توجد جلسات جرد مفتوحة حاليًا
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            اختر صفحة العدسات من الأعلى واضغط &quot;بدء جلسة جرد&quot; لبدء عدّ المخزون الفعلي ومراجعة الفروقات.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* KPI Summary Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
              <div className="text-xs text-slate-500 dark:text-slate-400">تم جرده</div>
              <div className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {summary.countedCount} / {summary.totalPowers}
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
              <div className="text-xs text-slate-500 dark:text-slate-400">مطابق</div>
              <div className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {summary.matchedCount}
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
              <div className="text-xs text-slate-500 dark:text-slate-400">عجز (نقص)</div>
              <div className="text-lg font-bold font-mono tabular-nums text-red-600 dark:text-red-400">
                {summary.shortageCount}
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
              <div className="text-xs text-slate-500 dark:text-slate-400">زيادة</div>
              <div className="text-lg font-bold font-mono tabular-nums text-blue-600 dark:text-blue-400">
                {summary.surplusCount}
              </div>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
              <div className="text-xs text-slate-500 dark:text-slate-400">متبقي بلا جرد</div>
              <div className="text-lg font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                {summary.uncountedCount}
              </div>
            </div>
          </div>

          {/* Controls: Search, Barcode increment, Filter, Finalize Actions */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="relative block">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="ابحث بالمقاس (SPH أو CYL)..."
                  className="w-full pr-9 pl-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
                />
              </label>

              {currentAudit.status === 'in_progress' && (
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <ScanBarcode className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      type="text"
                      dir="ltr"
                      value={barcodeInput}
                      onChange={(e) => setBarcodeInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleBarcodeIncrement();
                      }}
                      placeholder="امسح الباركود أو QR لإضافة +1 للجرد..."
                      className="w-full pr-9 pl-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleBarcodeIncrement}
                    className="px-3 py-2 text-sm font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-lg whitespace-nowrap"
                  >
                    +1 عدّ
                  </button>
                </div>
              )}
            </div>

            {barcodeFeedback && (
              <div className="text-xs font-medium text-blue-700 dark:text-blue-300">
                {barcodeFeedback}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: `الكل (${summary.totalPowers})` },
                    { id: 'variance', label: `الفروقات فقط (${summary.variancesCount})` },
                    { id: 'uncounted', label: `غير مجرود (${summary.uncountedCount})` },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilterMode(item.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                      filterMode === item.id
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {currentAudit.status === 'in_progress' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setConfirmApply('apply')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs sm:text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors"
                    >
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      <span>اعتماد وتطبيق الفروقات ({summary.variancesCount})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmApply('close-only')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                    >
                      <XCircle className="w-4 h-4" aria-hidden="true" />
                      <span>إغلاق كمرجع فقط</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => onDeleteAudit(currentAudit.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs sm:text-sm font-medium text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/60 hover:bg-red-50 dark:hover:bg-red-950/50 rounded-lg transition-colors"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                  <span>حذف</span>
                </button>
              </div>
            </div>
          </div>

          {confirmApply && currentAudit.status === 'in_progress' && (
            <div
              role="alertdialog"
              aria-labelledby="audit-confirm-title"
              className="flex flex-wrap items-center justify-between gap-3 p-4 bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 rounded-xl"
            >
              <p id="audit-confirm-title" className="text-sm font-medium text-emerald-950 dark:text-emerald-100">
                {confirmApply === 'apply'
                  ? `سيتم تعديل ${summary.variancesCount} مقاسًا في صفحة "${currentAudit.sheetName}" لتطابق الجرد الفعلي وتسجيلها كتصحيح جرد. هل تريد المتابعة؟`
                  : 'سيتم إغلاق جلسة الجرد وحفظ النتيجة في السجل بدون تعديل كميات المخزن الحالية. هل تريد المتابعة؟'}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onFinalizeAudit(currentAudit.id, confirmApply === 'apply');
                    setConfirmApply(null);
                  }}
                  className="px-4 py-1.5 text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg"
                >
                  تأكيد
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmApply(null)}
                  className="px-3 py-1.5 text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
                >
                  إلغاء
                </button>
              </div>
            </div>
          )}

          {cellError && (
            <div
              role="alert"
              className="px-3.5 py-2 text-xs sm:text-sm font-medium bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 rounded-lg"
            >
              {cellError}
            </div>
          )}

          {/* Counts Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th scope="col" className="px-4 py-3 font-mono">SPH</th>
                    <th scope="col" className="px-4 py-3 font-mono">CYL</th>
                    <th scope="col" className="px-4 py-3">رصيد النظام</th>
                    <th scope="col" className="px-4 py-3">الجرد الفعلي</th>
                    <th scope="col" className="px-4 py-3">الفرق</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {visibleRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                        لا توجد مقاسات تطابق التصفية الحالية.
                      </td>
                    </tr>
                  ) : (
                    visibleRows.map((row) => {
                      const savedVal =
                        row.actualQty === null ? '' : String(row.actualQty);
                      const draftVal =
                        row.key in drafts ? drafts[row.key] : savedVal;

                      return (
                        <tr key={row.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-2.5 font-mono font-semibold" dir="ltr">
                            {row.sph}
                          </td>
                          <td className="px-4 py-2.5 font-mono font-semibold" dir="ltr">
                            {row.cyl}
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {row.systemQty}
                          </td>
                          <td className="px-4 py-2.5">
                            {currentAudit.status === 'completed' ? (
                              <span className="font-mono tabular-nums font-semibold">
                                {row.actualQty === null ? '—' : row.actualQty}
                              </span>
                            ) : (
                              <input
                                type="text"
                                inputMode="numeric"
                                dir="ltr"
                                aria-label={`الجرد الفعلي SPH ${row.sph} CYL ${row.cyl}`}
                                value={draftVal}
                                placeholder="—"
                                onChange={(e) =>
                                  setDrafts((prev) => ({ ...prev, [row.key]: e.target.value }))
                                }
                                onBlur={() => {
                                  if (row.key in drafts) {
                                    commitCount(row.sph, row.cyl, drafts[row.key]);
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.currentTarget.blur();
                                  } else if (e.key === 'Escape') {
                                    setDrafts((prev) => {
                                      const next = { ...prev };
                                      delete next[row.key];
                                      return next;
                                    });
                                    e.currentTarget.blur();
                                  }
                                }}
                                className="w-24 px-2.5 py-1 text-sm font-mono tabular-nums text-center bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
                              />
                            )}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            {row.status === 'uncounted' ? (
                              <span className="text-xs text-slate-400">غير مجرود</span>
                            ) : row.status === 'matched' ? (
                              <span className="inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300">
                                مطابق
                              </span>
                            ) : row.status === 'shortage' ? (
                              <span className="inline-flex items-center px-2 py-0.5 text-xs font-mono font-semibold rounded bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300" dir="ltr">
                                {row.delta}
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 text-xs font-mono font-semibold rounded bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300" dir="ltr">
                                +{row.delta}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Completed Audit History */}
      {completedAudits.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <History className="w-4 h-4 text-slate-500" aria-hidden="true" />
            <span>سجل جلسات الجرد السابقة ({completedAudits.length})</span>
          </h2>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs sm:text-sm">
            {completedAudits.map((audit) => (
              <div
                key={audit.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <strong dir="auto">{audit.sheetName}</strong>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {new Date(audit.completedAtMs ?? audit.startedAtMs).toLocaleDateString('ar-EG')}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span>
                    الفروقات: <strong className="font-mono tabular-nums">{audit.variancesCount}</strong>
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className={audit.appliedToStock ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'}>
                    {audit.appliedToStock ? 'طُبِّقت على المخزن' : 'مرجع فقط'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedAuditId(audit.id)}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                >
                  عرض التفاصيل
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
