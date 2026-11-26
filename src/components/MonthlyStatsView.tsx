import { useMemo, useState } from 'react';
import { Flame, Snail, Trash2, TrendingUp } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DailySalesPoint, InventoryData } from '../types/inventory';
import {
  computeLast30DaysSalesTrend,
  computeMonthlyStats,
  formatLensName,
  getOrderedSheetIds,
  toLocalYearMonth,
} from '../utils/inventoryLogic';

interface MonthlyStatsViewProps {
  data: InventoryData;
  onClearSales: () => void;
}

interface ChartTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: DailySalesPoint }>;
  data: InventoryData;
}

function SalesTrendTooltip({ active, payload, data }: ChartTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0].payload;
  const orderedIds = getOrderedSheetIds(data);
  return (
    <div
      dir="rtl"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs shadow-sm space-y-1 text-slate-800 dark:text-slate-100"
    >
      <div className="font-mono font-semibold text-slate-900 dark:text-white" dir="ltr">
        {point.dateKey}
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-500 dark:text-slate-400">الإجمالي:</span>
        <strong className="font-mono tabular-nums text-blue-600 dark:text-blue-400">
          {point.total}
        </strong>
      </div>
      <div className="pt-1 border-t border-slate-100 dark:border-slate-800 space-y-0.5 text-[11px] text-slate-600 dark:text-slate-300">
        {orderedIds.map((id) => {
          const val = point.bySheet?.[id] ?? 0;
          if (val <= 0 && !['minus', 'plus', 'mix'].includes(id)) return null;
          return (
            <div key={id} className="flex items-center justify-between gap-4">
              <span dir="auto">{data.sheets[id]?.name || id}</span>
              <span className="font-mono tabular-nums">{val}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MonthlyStatsView({ data, onClearSales }: MonthlyStatsViewProps) {
  const [month, setMonth] = useState(() => toLocalYearMonth(Date.now()));
  const [confirmClear, setConfirmClear] = useState(false);

  const stats = useMemo(() => computeMonthlyStats(data, month), [data, month]);
  const salesTrend = useMemo(() => computeLast30DaysSalesTrend(data.sales), [data.sales]);

  return (
    <section className="space-y-5 max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
            إحصائيات الشهر
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            <span>
              إجمالي القطع المباعة:{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {stats.totalSoldUnits}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              مقاسات مباعة:{' '}
              <strong className="font-mono tabular-nums text-blue-600 dark:text-blue-400">
                {stats.distinctSoldCount}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              مقاسات لم تُبع:{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {stats.slowMoving.length}
              </strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="stats-month" className="text-sm text-slate-600 dark:text-slate-300">
            الشهر:
          </label>
          <input
            id="stats-month"
            type="month"
            dir="ltr"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="px-3 py-1.5 text-sm font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          />

          {data.sales.length > 0 && !confirmClear && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/60 hover:bg-red-50 dark:hover:bg-red-950/50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              <span>مسح سجل المبيعات</span>
            </button>
          )}
        </div>
      </div>

      {confirmClear && (
        <div
          role="alertdialog"
          aria-labelledby="clear-sales-title"
          className="flex flex-wrap items-center justify-between gap-3 p-4 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl"
        >
          <p id="clear-sales-title" className="text-sm font-medium text-red-900 dark:text-red-200">
            هل تريد مسح سجل المبيعات بالكامل نهائيًا؟ لا يمكن التراجع عن هذا الإجراء.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClearSales();
                setConfirmClear(false);
              }}
              className="px-3.5 py-1.5 text-sm font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors"
            >
              تأكيد المسح
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="px-3 py-1.5 text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors"
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {/* Last 30 Days Sales Trend Chart (Recharts) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
              اتجاهات المبيعات خلال آخر 30 يومًا
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            <span>
              إجمالي آخر 30 يومًا:{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {salesTrend.total30Days}
              </strong>
            </span>
            {salesTrend.peakDay && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  أعلى يوم مبيعًا:{' '}
                  <strong className="font-mono tabular-nums text-blue-600 dark:text-blue-400" dir="ltr">
                    {salesTrend.peakDay.label} ({salesTrend.peakDay.total})
                  </strong>
                </span>
              </>
            )}
          </div>
        </div>

        {salesTrend.total30Days === 0 ? (
          <div className="h-[220px] flex items-center justify-center text-center px-4 text-sm text-slate-500 dark:text-slate-400">
            لا توجد مبيعات مسجلة خلال آخر 30 يومًا. عند تقليل الكميات مع تفعيل وضع البيع سيظهر الرسم البياني تلقائيًا.
          </div>
        ) : (
          <div dir="ltr" className="w-full min-w-0 h-[280px] pt-1">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={salesTrend.days} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="salesTrendGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#2563eb" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#2563eb" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.25} vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickLine={false}
                  axisLine={{ stroke: '#cbd5e1', strokeOpacity: 0.4 }}
                  interval="preserveStartEnd"
                  minTickGap={22}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickLine={false}
                  axisLine={false}
                  width={36}
                />
                <Tooltip content={<SalesTrendTooltip data={data} />} />
                <Area
                  type="monotone"
                  dataKey="total"
                  stroke="#2563eb"
                  strokeWidth={2.2}
                  fill="url(#salesTrendGradient)"
                  isAnimationActive={false}
                  dot={(props) => {
                    const { cx, cy, payload } = props as {
                      cx?: number;
                      cy?: number;
                      payload?: DailySalesPoint;
                    };
                    if (typeof cx !== 'number' || typeof cy !== 'number' || !payload || payload.total <= 0) {
                      return <g key={`empty-${payload?.dateKey ?? Math.random()}`} />;
                    }
                    return (
                      <circle
                        key={`dot-${payload.dateKey}`}
                        cx={cx}
                        cy={cy}
                        r={4}
                        fill="#2563eb"
                        stroke="#ffffff"
                        strokeWidth={1.5}
                      />
                    );
                  }}
                  activeDot={{ r: 5, fill: '#2563eb', stroke: '#ffffff', strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Fast Moving */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
            <Flame className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              عدسات بتخلص بسرعة (الأكثر بيعًا)
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300">
                  <th scope="col" className="px-4 py-2.5">العدسة</th>
                  <th scope="col" className="px-4 py-2.5">الكمية المباعة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {stats.fastMoving.length === 0 ? (
                  <tr>
                    <td colSpan={2} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                      لا توجد مبيعات مسجلة في هذا الشهر.
                    </td>
                  </tr>
                ) : (
                  stats.fastMoving.map((item) => (
                    <tr key={`${item.sheetId}|${item.sph}|${item.cyl}`}>
                      <td className="px-4 py-2.5 font-mono text-slate-900 dark:text-slate-100" dir="ltr">
                        <div className="text-right">
                          {formatLensName(data.sheets[item.sheetId]?.name || item.sheetId, item.sph, item.cyl)}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                        {item.sold}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Slow Moving */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
            <Snail className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              الأقل مبيعًا خلال الشهر
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300">
                  <th scope="col" className="px-4 py-2.5">العدسة</th>
                  <th scope="col" className="px-4 py-2.5">الكمية المباعة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {stats.slowMoving.length === 0 ? (
                  <tr>
                    <td colSpan={2} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                      لا توجد مبيعات كافية للمقارنة في هذا الشهر.
                    </td>
                  </tr>
                ) : (
                  stats.slowMoving.map((item) => (
                    <tr key={`${item.sheetId}|${item.sph}|${item.cyl}`}>
                      <td className="px-4 py-2.5 font-mono text-slate-900 dark:text-slate-100" dir="ltr">
                        <div className="text-right">
                          {formatLensName(data.sheets[item.sheetId]?.name || item.sheetId, item.sph, item.cyl)}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {item.sold}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <p className="text-xs text-slate-500 dark:text-slate-400">
        تُحسب الأكثر والأقل مبيعًا من حركات البيع المسجلة خلال الشهر المحدد. إضافة المخزون لا تُسجّل كمبيعات.
      </p>
    </section>
  );
}
