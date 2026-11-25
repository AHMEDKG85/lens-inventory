import { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { SheetId, SheetTemplateType } from '../types/inventory';
import type { AddSheetOptions } from '../utils/inventoryLogic';

interface AddSheetModalProps {
  isOpen: boolean;
  existingSheets: Array<{ id: SheetId; name: string }>;
  onClose: () => void;
  onCreate: (options: AddSheetOptions) => { ok: boolean; error?: string };
}

export function AddSheetModal({
  isOpen,
  existingSheets,
  onClose,
  onCreate,
}: AddSheetModalProps) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<SheetTemplateType>('standard');
  const [copyFromSheetId, setCopyFromSheetId] = useState<SheetId>(
    existingSheets[0]?.id || 'minus',
  );
  const [threshold, setThreshold] = useState('2');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setName('');
    setTemplate('standard');
    setCopyFromSheetId(existingSheets[0]?.id || 'minus');
    setThreshold('2');
    setError('');
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, existingSheets]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedThreshold = Number.parseInt(threshold, 10);
    const result = onCreate({
      name,
      template,
      copyFromSheetId: template === 'copy' ? copyFromSheetId : undefined,
      lowThreshold: Number.isFinite(parsedThreshold) && parsedThreshold >= 1 ? parsedThreshold : 2,
    });
    if (!result.ok) {
      setError(result.error || 'تعذر إضافة الصفحة');
      return;
    }
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-sheet-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        dir="rtl"
        className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Plus className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <h2
              id="add-sheet-modal-title"
              className="text-base font-bold text-slate-900 dark:text-slate-100"
            >
              إضافة صفحة عدسات جديدة
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق نافذة إضافة صفحة"
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="new-sheet-name"
              className="block text-sm font-semibold text-slate-800 dark:text-slate-200"
            >
              اسم الصفحة الجديدة
            </label>
            <input
              ref={inputRef}
              id="new-sheet-name"
              type="text"
              dir="auto"
              maxLength={40}
              placeholder="مثال: -b.n أو Blue Cut أو 1.61"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError('');
              }}
              className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
            />
            <p className="text-xs text-slate-500 dark:text-slate-400">
              يمكنك استخدام أي اسم باللغة العربية أو الإنجليزية أو الرموز، ويمكنك تعديله لاحقًا.
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="new-sheet-template"
              className="block text-sm font-semibold text-slate-800 dark:text-slate-200"
            >
              مقاسات الجدول المبدئية (SPH / CYL)
            </label>
            <select
              id="new-sheet-template"
              value={template}
              onChange={(e) => setTemplate(e.target.value as SheetTemplateType)}
              className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
            >
              <option value="standard">الجدول القياسي (plano إلى 6.00 / CYL إلى 4.00)</option>
              <option value="copy">نسخ المقاسات من صفحة حالية</option>
              <option value="minimal">جدول مبدئي (plano فقط)</option>
            </select>
          </div>

          {template === 'copy' && (
            <div className="space-y-1.5">
              <label
                htmlFor="copy-from-sheet"
                className="block text-xs font-semibold text-slate-600 dark:text-slate-300"
              >
                نسخ الصفوف والأعمدة من:
              </label>
              <select
                id="copy-from-sheet"
                value={copyFromSheetId}
                onChange={(e) => setCopyFromSheetId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
              >
                {existingSheets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="new-sheet-threshold"
              className="block text-sm font-semibold text-slate-800 dark:text-slate-200"
            >
              الحد الأدنى لتنبيه المخزون المنخفض
            </label>
            <input
              id="new-sheet-threshold"
              type="number"
              min={1}
              max={1000}
              inputMode="numeric"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              className="w-28 px-3 py-2 text-sm font-mono tabular-nums text-center bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
            />
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>إنشاء الصفحة</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
