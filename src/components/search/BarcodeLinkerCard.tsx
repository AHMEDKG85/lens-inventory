import { Link2, X } from 'lucide-react';
import type { InventoryData, SheetId } from '../../types/inventory';

interface BarcodeLinkerCardProps {
  unlinkedCode: string;
  data: InventoryData;
  orderedSheetIds: SheetId[];
  linkSheet: SheetId;
  linkSph: string;
  linkCyl: string;
  linkError: string;
  onChangeSheet: (nextSheet: SheetId) => void;
  onChangeSph: (sph: string) => void;
  onChangeCyl: (cyl: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function BarcodeLinkerCard({
  unlinkedCode,
  data,
  orderedSheetIds,
  linkSheet,
  linkSph,
  linkCyl,
  linkError,
  onChangeSheet,
  onChangeSph,
  onChangeCyl,
  onSubmit,
  onClose,
}: BarcodeLinkerCardProps) {
  return (
    <div
      aria-label="ربط باركود جديد بعدسة"
      className="bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-xl p-4 space-y-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-slate-100">
            <Link2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
            <span>باركود غير مربوط بعد:</span>
            <span dir="ltr" className="font-mono px-2 py-0.5 text-xs bg-slate-100 dark:bg-slate-800 rounded">
              {unlinkedCode}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            اختر نوع ومقاس العدسة لربطه بهذا الباركود مرة واحدة، وبعدها سيفتح تفاصيل العدسة وتحديث الكمية فور مسحه.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="إغلاق ربط الباركود"
          className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
        <div className="space-y-1">
          <label htmlFor="link-sheet" className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
            النوع
          </label>
          <select
            id="link-sheet"
            value={linkSheet}
            onChange={(e) => onChangeSheet(e.target.value as SheetId)}
            className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          >
            {orderedSheetIds.map((id) => (
              <option key={id} value={id}>
                {data.sheets[id]?.name || id}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="link-sph" className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
            SPH
          </label>
          <select
            id="link-sph"
            dir="ltr"
            value={linkSph}
            onChange={(e) => onChangeSph(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          >
            {(data.sheets[linkSheet]?.rows || ['plano']).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="link-cyl" className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
            CYL
          </label>
          <select
            id="link-cyl"
            dir="ltr"
            value={linkCyl}
            onChange={(e) => onChangeCyl(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          >
            {(data.sheets[linkSheet]?.cols || ['plano']).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={onSubmit}
          className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
        >
          ربط الباركود وفتح العدسة
        </button>
      </div>

      {linkError && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {linkError}
        </p>
      )}
    </div>
  );
}
