import { useMemo, useState } from 'react';
import { ArrowUpLeft, Search, ShoppingBag } from 'lucide-react';
import type { InventoryData, SheetId } from '../types/inventory';
import { formatLensName, searchLenses, SHEET_IDS } from '../utils/inventoryLogic';

interface SearchLensesViewProps {
  data: InventoryData;
  onJumpToCell: (sheetId: SheetId, sph: string, cyl: string) => void;
  onQuickSellOne: (sheetId: SheetId, sph: string, cyl: string, currentQty: number) => void;
}

export function SearchLensesView({
  data,
  onJumpToCell,
  onQuickSellOne,
}: SearchLensesViewProps) {
  const [sphQuery, setSphQuery] = useState('');
  const [cylQuery, setCylQuery] = useState('');
  const [sheetFilter, setSheetFilter] = useState<SheetId | 'all'>('all');

  const hasQuery = sphQuery.trim().length > 0 || cylQuery.trim().length > 0;

  const results = useMemo(
    () => searchLenses(data, sphQuery, cylQuery, sheetFilter),
    [data, sphQuery, cylQuery, sheetFilter],
  );

  return (
    <section className="space-y-4 max-w-4xl">
      <div className="space-y-1">
        <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
          بحث سريع عن عدسة
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          اكتب SPH أو CYL أو كليهما. يمكنك كتابة علامة <span dir="ltr" className="font-mono">-</span> أو{' '}
          <span dir="ltr" className="font-mono">+</span> قبل SPH لتحديد النوع تلقائيًا، واكتب{' '}
          <span dir="ltr" className="font-mono">plano</span> للعدسات الصفرية.
        </p>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
        <div className="flex items-center gap-2">
          <label htmlFor="search-sph" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            SPH
          </label>
          <input
            id="search-sph"
            type="text"
            dir="ltr"
            placeholder="مثال -1.25"
            value={sphQuery}
            onChange={(e) => setSphQuery(e.target.value)}
            className="w-36 px-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="search-cyl" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            CYL
          </label>
          <input
            id="search-cyl"
            type="text"
            dir="ltr"
            placeholder="مثال 0.50"
            value={cylQuery}
            onChange={(e) => setCylQuery(e.target.value)}
            className="w-36 px-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="search-sheet" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            النوع
          </label>
          <select
            id="search-sheet"
            value={sheetFilter}
            onChange={(e) => setSheetFilter(e.target.value as SheetId | 'all')}
            className="px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          >
            <option value="all">كل الأنواع</option>
            {SHEET_IDS.map((id) => (
              <option key={id} value={id}>
                {data.sheets[id].name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Results Area */}
      {!hasQuery ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-2">
          <Search className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
          <p className="text-sm text-slate-500 dark:text-slate-400">
            ابدأ بكتابة مقاس العدسة لعرض الكمية المتوفرة فورًا.
          </p>
        </div>
      ) : results.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-center">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            لا يوجد مقاس مطابق لهذا البحث في الجداول.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th scope="col" className="px-4 py-3">العدسة</th>
                    <th scope="col" className="px-4 py-3">الحالة</th>
                    <th scope="col" className="px-4 py-3">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                  {results.slice(0, 60).map((item) => {
                    const name = formatLensName(
                      data.sheets[item.sheetId].name,
                      item.sph,
                      item.cyl,
                    );
                    return (
                      <tr
                        key={`${item.sheetId}|${item.sph}|${item.cyl}`}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                      >
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100" dir="ltr">
                          <div className="text-right font-mono">{name}</div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {item.qty > 0 ? (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              متوفر: {item.qty}
                            </span>
                          ) : item.isFinished ? (
                            <span className="font-semibold text-red-600 dark:text-red-400">
                              خلصانة
                            </span>
                          ) : (
                            <span className="text-slate-400 dark:text-slate-500">
                              غير مسجلة
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onJumpToCell(item.sheetId, item.sph, item.cyl)}
                              aria-label={`افتح في الجدول ${name}`}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs sm:text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 rounded-lg transition-colors whitespace-nowrap"
                            >
                              <ArrowUpLeft className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>افتح في الجدول</span>
                            </button>
                            {item.qty > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  onQuickSellOne(item.sheetId, item.sph, item.cyl, item.qty)
                                }
                                aria-label={`بيع 1 ${name}`}
                                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs sm:text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
                              >
                                <ShoppingBag className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>بيع 1</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {results.length > 60 && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              تم عرض أول 60 نتيجة، حدد البحث أكثر لتقليص النتائج.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
