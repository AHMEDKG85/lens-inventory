import { useEffect, useRef, useState } from 'react';
import { Minus, PackagePlus, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type {
  AxisMode,
  AxisType,
  CellHighlight,
  LensSheet,
  MovementKind,
  SheetId,
} from '../types/inventory';
import { cellKey, computeSheetSummary, normalizeArabicDigits } from '../utils/inventoryLogic';

interface MatrixCellInputProps {
  sheetName: string;
  sph: string;
  cyl: string;
  rowIndex: number;
  colIndex: number;
  qty: number;
  lowThreshold: number;
  isHighlighted: boolean;
  registerInputRef: (rowIndex: number, colIndex: number, el: HTMLInputElement | null) => void;
  onNavigate: (rowIndex: number, colIndex: number, dRow: number, dCol: number) => void;
  onClearError: () => void;
  onFocusCell?: (sph: string, cyl: string) => void;
  onCommit: (sph: string, cyl: string, value: string) => boolean;
}

function MatrixCellInput({
  sheetName,
  sph,
  cyl,
  rowIndex,
  colIndex,
  qty,
  lowThreshold,
  isHighlighted,
  registerInputRef,
  onNavigate,
  onClearError,
  onFocusCell,
  onCommit,
}: MatrixCellInputProps) {
  const [draft, setDraft] = useState(qty > 0 ? String(qty) : '');
  const [isEditing, setIsEditing] = useState(false);
  const cellRef = useRef<HTMLTableCellElement>(null);

  useEffect(() => {
    if (!isEditing) {
      setDraft(qty > 0 ? String(qty) : '');
    }
  }, [qty, isEditing]);

  useEffect(() => {
    if (isHighlighted && cellRef.current) {
      cellRef.current.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    }
  }, [isHighlighted]);

  const commit = () => {
    setIsEditing(false);
    const currentStr = qty > 0 ? String(qty) : '';
    if (draft.trim() !== currentStr) {
      const ok = onCommit(sph, cyl, draft);
      if (!ok) {
        setDraft(currentStr);
      }
    }
  };

  let stateClass =
    'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/70';
  if (qty > lowThreshold) {
    stateClass =
      'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-950 dark:text-emerald-100';
  } else if (qty > 0) {
    stateClass =
      'bg-amber-50 dark:bg-amber-950/60 text-amber-950 dark:text-amber-100';
  }

  return (
    <td
      ref={cellRef}
      data-highlighted={isHighlighted ? 'true' : undefined}
      className={`border border-slate-200 dark:border-slate-800 p-0 w-[56px] min-w-[56px] transition-colors ${stateClass} ${
        isHighlighted ? 'ring-2 ring-inset ring-amber-500 bg-amber-100/80 dark:bg-amber-900/70' : ''
      }`}
    >
      <input
        ref={(el) => registerInputRef(rowIndex, colIndex, el)}
        type="text"
        inputMode="numeric"
        aria-label={`${sheetName} SPH ${sph} CYL ${cyl}`}
        value={draft}
        onFocus={(e) => {
          setIsEditing(true);
          onFocusCell?.(sph, cyl);
          e.currentTarget.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onNavigate(rowIndex, colIndex, 1, 0);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            onNavigate(rowIndex, colIndex, 1, 0);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            onNavigate(rowIndex, colIndex, -1, 0);
          } else if (e.key === 'ArrowRight') {
            const input = e.currentTarget;
            const atRightEdge =
              (input.selectionStart === 0 && input.selectionEnd === input.value.length) ||
              input.selectionEnd === input.value.length;
            if (atRightEdge) {
              e.preventDefault();
              onNavigate(rowIndex, colIndex, 0, 1);
            }
          } else if (e.key === 'ArrowLeft') {
            const input = e.currentTarget;
            const atLeftEdge =
              (input.selectionStart === 0 && input.selectionEnd === input.value.length) ||
              input.selectionStart === 0;
            if (atLeftEdge) {
              e.preventDefault();
              onNavigate(rowIndex, colIndex, 0, -1);
            }
          } else if (e.key === 'Escape') {
            setDraft(qty > 0 ? String(qty) : '');
            setIsEditing(false);
            onClearError();
            e.currentTarget.blur();
          }
        }}
        className="w-[56px] h-9 bg-transparent text-center font-mono tabular-nums text-sm focus:outline-none focus:bg-blue-50/70 dark:focus:bg-blue-950/70"
      />
    </td>
  );
}

interface SheetMatrixViewProps {
  sheetId: SheetId;
  sheet: LensSheet;
  isCoreSheet: boolean;
  saleMode: boolean;
  lowThreshold: number;
  highlight: CellHighlight | null;
  onToggleSaleMode: (enabled: boolean) => void;
  onQuantityChange: (
    sheetId: SheetId,
    sph: string,
    cyl: string,
    val: string,
    movementKind?: MovementKind,
  ) => { ok: boolean; error?: string };
  onReceiveOrReturn: (
    sheetId: SheetId,
    sph: string,
    cyl: string,
    deltaStr: string,
    kind: 'receive' | 'return',
  ) => { ok: boolean; error?: string };
  onAddAxis: (sheetId: SheetId, axisType: AxisType, val: string) => { ok: boolean; error?: string };
  onRemoveAxis: (sheetId: SheetId, axisType: AxisType, val: string) => { ok: boolean; error?: string };
  onRenameSheet: (sheetId: SheetId, newName: string) => { ok: boolean; error?: string };
  onDeleteSheet: (sheetId: SheetId) => { ok: boolean; error?: string };
}

export function SheetMatrixView({
  sheetId,
  sheet,
  isCoreSheet,
  saleMode,
  lowThreshold,
  highlight,
  onToggleSaleMode,
  onQuantityChange,
  onReceiveOrReturn,
  onAddAxis,
  onRemoveAxis,
  onRenameSheet,
  onDeleteSheet,
}: SheetMatrixViewProps) {
  const [axisEditor, setAxisEditor] = useState<{
    type: AxisType;
    mode: AxisMode;
    value: string;
    error: string;
  } | null>(null);
  const [renameEditor, setRenameEditor] = useState<{ value: string; error: string } | null>(null);
  const [confirmDeleteSheet, setConfirmDeleteSheet] = useState(false);
  const [cellError, setCellError] = useState<string>('');
  const [pendingDecrease, setPendingDecrease] = useState<{
    sph: string;
    cyl: string;
    oldQty: number;
    newVal: string;
    newQty: number;
  } | null>(null);
  const [receivePanelOpen, setReceivePanelOpen] = useState(false);
  const [receiveSph, setReceiveSph] = useState(() => sheet.rows[0] || 'plano');
  const [receiveCyl, setReceiveCyl] = useState(() => sheet.cols[0] || 'plano');
  const [receiveQty, setReceiveQty] = useState('');
  const [receiveKind, setReceiveKind] = useState<'receive' | 'return'>('receive');
  const [receiveError, setReceiveError] = useState('');

  const axisInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const cellInputsRef = useRef(new Map<string, HTMLInputElement>());

  const registerCellInput = (rowIndex: number, colIndex: number, el: HTMLInputElement | null) => {
    const key = `${rowIndex}:${colIndex}`;
    if (el) cellInputsRef.current.set(key, el);
    else cellInputsRef.current.delete(key);
  };

  const handleCellNavigate = (rowIndex: number, colIndex: number, dRow: number, dCol: number) => {
    const nextRow = Math.max(0, Math.min(sheet.rows.length - 1, rowIndex + dRow));
    const nextCol = Math.max(0, Math.min(sheet.cols.length - 1, colIndex + dCol));
    if (nextRow === rowIndex && nextCol === colIndex) {
      cellInputsRef.current.get(`${rowIndex}:${colIndex}`)?.blur();
      return;
    }
    cellInputsRef.current.get(`${nextRow}:${nextCol}`)?.focus();
  };

  const summary = computeSheetSummary(sheet, lowThreshold);

  useEffect(() => {
    setAxisEditor(null);
    setRenameEditor(null);
    setConfirmDeleteSheet(false);
    setCellError('');
    setPendingDecrease(null);
    setReceiveSph(sheet.rows[0] || 'plano');
    setReceiveCyl(sheet.cols[0] || 'plano');
    setReceiveError('');
  }, [sheetId, sheet.rows, sheet.cols]);

  const axisEditorKey = axisEditor ? `${axisEditor.type}:${axisEditor.mode}` : '';
  const isRenameOpen = Boolean(renameEditor);

  useEffect(() => {
    if (axisEditorKey) {
      axisInputRef.current?.focus();
    }
  }, [axisEditorKey]);

  useEffect(() => {
    if (isRenameOpen) {
      renameInputRef.current?.focus();
    }
  }, [isRenameOpen]);

  const openEditor = (type: AxisType, mode: AxisMode) => {
    setAxisEditor({ type, mode, value: '', error: '' });
  };

  const submitAxis = () => {
    if (!axisEditor) return;
    const result =
      axisEditor.mode === 'add'
        ? onAddAxis(sheetId, axisEditor.type, axisEditor.value)
        : onRemoveAxis(sheetId, axisEditor.type, axisEditor.value);

    if (!result.ok) {
      setAxisEditor({ ...axisEditor, error: result.error || 'قيمة غير صالحة' });
      return;
    }
    setAxisEditor(null);
  };

  const submitRename = () => {
    if (!renameEditor) return;
    const result = onRenameSheet(sheetId, renameEditor.value);
    if (!result.ok) {
      setRenameEditor({ ...renameEditor, error: result.error || 'اسم غير صالح' });
      return;
    }
    setRenameEditor(null);
  };

  const handleCellCommit = (sph: string, cyl: string, rawVal: string): boolean => {
    setCellError('');
    const normalized = normalizeArabicDigits(rawVal).trim();
    const oldQty = sheet.q[cellKey(sph, cyl)] || 0;

    if (normalized !== '' && !/^\d+$/.test(normalized)) {
      const res = onQuantityChange(sheetId, sph, cyl, rawVal);
      if (!res.ok) {
        setCellError(res.error || 'اكتب رقمًا صحيحًا (٠ أو أكبر)');
      }
      return false;
    }

    if (normalized !== '' && saleMode) {
      const nextQty = Number(normalized);
      if (Number.isSafeInteger(nextQty) && nextQty < oldQty) {
        setPendingDecrease({ sph, cyl, oldQty, newVal: normalized, newQty: nextQty });
        return true;
      }
    }

    const res = onQuantityChange(sheetId, sph, cyl, rawVal);
    if (!res.ok) {
      setCellError(res.error || 'تعذر حفظ الكمية');
      return false;
    }
    return true;
  };

  const confirmDecreaseKind = (kind: 'sale' | 'correction' | 'damaged') => {
    if (!pendingDecrease) return;
    const res = onQuantityChange(
      sheetId,
      pendingDecrease.sph,
      pendingDecrease.cyl,
      pendingDecrease.newVal,
      kind,
    );
    if (!res.ok && res.error) {
      setCellError(res.error);
    }
    setPendingDecrease(null);
  };

  const submitReceiveOrReturn = () => {
    setReceiveError('');
    const res = onReceiveOrReturn(sheetId, receiveSph, receiveCyl, receiveQty, receiveKind);
    if (!res.ok) {
      setReceiveError(res.error || 'اكتب كمية صحيحة أكبر من صفر');
      return;
    }
    setReceiveQty('');
  };

  return (
    <section className="space-y-3">
      {/* Header & Unboxed Summary Metadata */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100" dir="auto">
              {sheet.name}
            </h1>
            <button
              type="button"
              onClick={() => {
                setConfirmDeleteSheet(false);
                setRenameEditor({ value: sheet.name, error: '' });
              }}
              aria-label="تعديل اسم الصفحة"
              title="تعديل اسم الصفحة"
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">تعديل الاسم</span>
            </button>
            {!isCoreSheet && (
              <button
                type="button"
                onClick={() => {
                  setRenameEditor(null);
                  setConfirmDeleteSheet(true);
                }}
                aria-label="حذف الصفحة"
                title="حذف الصفحة"
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 rounded-md transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">حذف الصفحة</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            <span>
              إجمالي القطع:{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {summary.totalUnits}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              مقاسات متوفرة:{' '}
              <strong className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {summary.stockedPowers}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              مخزون منخفض:{' '}
              <strong className="font-mono tabular-nums text-amber-700 dark:text-amber-400">
                {summary.lowStockPowers}
              </strong>
            </span>
          </div>
        </div>

        {/* Legend (Text + Color) */}
        <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-emerald-100 dark:bg-emerald-900 border border-emerald-300 dark:border-emerald-700" />
            <span>متوفر (&gt;{lowThreshold})</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-amber-100 dark:bg-amber-900 border border-amber-300 dark:border-amber-700" />
            <span>منخفض (1-{lowThreshold})</span>
          </span>
        </div>
      </div>

      {/* Inline Sheet Rename Editor */}
      {renameEditor && (
        <div className="flex flex-wrap items-center gap-2 p-3 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-900 rounded-xl">
          <label htmlFor="sheet-rename-input" className="text-sm font-medium text-slate-800 dark:text-slate-200">
            الاسم الجديد للصفحة:
          </label>
          <input
            ref={renameInputRef}
            id="sheet-rename-input"
            type="text"
            dir="auto"
            maxLength={40}
            value={renameEditor.value}
            onChange={(e) => setRenameEditor({ value: e.target.value, error: '' })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitRename();
              if (e.key === 'Escape') setRenameEditor(null);
            }}
            className="px-3 py-1.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg w-48 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
          />
          <button
            type="button"
            onClick={submitRename}
            className="px-3.5 py-1.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
          >
            حفظ الاسم
          </button>
          <button
            type="button"
            onClick={() => setRenameEditor(null)}
            className="px-3 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          >
            إلغاء
          </button>
          {renameEditor.error && (
            <span role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
              {renameEditor.error}
            </span>
          )}
        </div>
      )}

      {/* Inline Custom Sheet Delete Confirmation */}
      {confirmDeleteSheet && !isCoreSheet && (
        <div
          role="alertdialog"
          aria-labelledby="delete-sheet-confirm-title"
          className="flex flex-wrap items-center justify-between gap-3 p-3.5 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl"
        >
          <p id="delete-sheet-confirm-title" className="text-sm font-medium text-red-900 dark:text-red-200">
            هل تريد حذف صفحة &quot;{sheet.name}&quot; بالكامل؟ سيتم حذف جدولها والخلصانة المرتبطة بها.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onDeleteSheet(sheetId);
                setConfirmDeleteSheet(false);
              }}
              className="px-3.5 py-1.5 text-sm font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors"
            >
              تأكيد الحذف
            </button>
            <button
              type="button"
              onClick={() => setConfirmDeleteSheet(false)}
              className="px-3 py-1.5 text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors"
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {/* Controls Toolbar */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openEditor('row', 'add')}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg hover:border-blue-500 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>صف أفقي (SPH)</span>
          </button>
          <button
            type="button"
            onClick={() => openEditor('col', 'add')}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg hover:border-blue-500 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>عمود (CYL)</span>
          </button>
          <button
            type="button"
            onClick={() => openEditor('row', 'del')}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg hover:border-red-500 transition-colors whitespace-nowrap shrink-0"
          >
            <Minus className="w-3.5 h-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
            <span>حذف صف</span>
          </button>
          <button
            type="button"
            onClick={() => openEditor('col', 'del')}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg hover:border-red-500 transition-colors whitespace-nowrap shrink-0"
          >
            <Minus className="w-3.5 h-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
            <span>حذف عمود</span>
          </button>
          <button
            type="button"
            onClick={() => setReceivePanelOpen((prev) => !prev)}
            className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium border rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              receivePanelOpen
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:border-emerald-500 text-emerald-700 dark:text-emerald-400'
            }`}
          >
            <PackagePlus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>استلام بضاعة (+n)</span>
          </button>
        </div>

        <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-slate-700 dark:text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={saleMode}
            onChange={(e) => onToggleSaleMode(e.target.checked)}
            className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
          />
          <span>النقص في الكمية = بيع (الزيادة أو مسح الخانة لا تُحسب)</span>
        </label>
      </div>

      {/* Inline Receive / Return (+n) Panel */}
      {receivePanelOpen && (
        <div className="flex flex-wrap items-end gap-2.5 p-3 bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/70 rounded-xl">
          <div className="space-y-1">
            <label htmlFor="receive-kind" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              نوع الحركة
            </label>
            <select
              id="receive-kind"
              value={receiveKind}
              onChange={(e) => setReceiveKind(e.target.value as 'receive' | 'return')}
              className="px-2.5 py-1.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              <option value="receive">استلام بضاعة (+n)</option>
              <option value="return">مرتجع عميل (+n)</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="receive-sph" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              SPH
            </label>
            <select
              id="receive-sph"
              dir="ltr"
              value={receiveSph}
              onChange={(e) => setReceiveSph(e.target.value)}
              className="px-2.5 py-1.5 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              {sheet.rows.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="receive-cyl" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              CYL
            </label>
            <select
              id="receive-cyl"
              dir="ltr"
              value={receiveCyl}
              onChange={(e) => setReceiveCyl(e.target.value)}
              className="px-2.5 py-1.5 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg"
            >
              {sheet.cols.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="receive-qty" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              الكمية المضافة (الحالي: {sheet.q[cellKey(receiveSph, receiveCyl)] || 0})
            </label>
            <input
              id="receive-qty"
              type="text"
              inputMode="numeric"
              dir="ltr"
              placeholder="+5"
              value={receiveQty}
              onChange={(e) => {
                setReceiveQty(e.target.value);
                if (receiveError) setReceiveError('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitReceiveOrReturn();
              }}
              className="w-24 px-2.5 py-1.5 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg"
            />
          </div>
          <button
            type="button"
            onClick={submitReceiveOrReturn}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors"
          >
            {receiveKind === 'return' ? <RotateCcw className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            <span>{receiveKind === 'return' ? 'تسجيل مرتجع' : 'إضافة للمخزون'}</span>
          </button>
          <button
            type="button"
            onClick={() => setReceivePanelOpen(false)}
            aria-label="إغلاق لوحة الاستلام"
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
          {receiveError && (
            <span role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
              {receiveError}
            </span>
          )}
        </div>
      )}

      {/* Quick Decrease Movement Kind Chooser */}
      {pendingDecrease && (
        <div
          role="dialog"
          aria-label="تحديد سبب نقص الكمية"
          className="flex flex-wrap items-center justify-between gap-2.5 p-3 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-xl"
        >
          <span className="text-xs sm:text-sm font-medium text-slate-900 dark:text-slate-100">
            نقص المخزون في{' '}
            <strong dir="ltr" className="font-mono">
              SPH {pendingDecrease.sph} / CYL {pendingDecrease.cyl}
            </strong>{' '}
            (من <strong className="font-mono">{pendingDecrease.oldQty}</strong> إلى{' '}
            <strong className="font-mono">{pendingDecrease.newQty}</strong>):
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => confirmDecreaseKind('sale')}
              className="px-3 py-1 text-xs sm:text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
            >
              بيع (افتراضي)
            </button>
            <button
              type="button"
              onClick={() => confirmDecreaseKind('correction')}
              className="px-3 py-1 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
            >
              تصحيح
            </button>
            <button
              type="button"
              onClick={() => confirmDecreaseKind('damaged')}
              className="px-3 py-1 text-xs sm:text-sm font-medium bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800 hover:bg-amber-200/70 rounded-lg transition-colors"
            >
              تلف
            </button>
            <button
              type="button"
              onClick={() => setPendingDecrease(null)}
              className="px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300 hover:underline"
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {cellError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs sm:text-sm font-medium bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 rounded-lg"
        >
          <span>{cellError}</span>
          <button
            type="button"
            onClick={() => setCellError('')}
            aria-label="إغلاق رسالة الخطأ"
            className="p-0.5 hover:opacity-75"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Inline Axis Editor */}
      {axisEditor && (
        <div className="flex flex-wrap items-center gap-2 p-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
          <label htmlFor="axis-value-input" className="text-sm font-medium text-slate-800 dark:text-slate-200">
            {axisEditor.mode === 'add' ? 'إضافة' : 'حذف'}{' '}
            {axisEditor.type === 'row' ? 'صف (SPH)' : 'عمود (CYL)'}:
          </label>
          <input
            ref={axisInputRef}
            id="axis-value-input"
            type="text"
            dir="ltr"
            placeholder="مثال 6.25"
            value={axisEditor.value}
            onChange={(e) => setAxisEditor({ ...axisEditor, value: e.target.value, error: '' })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitAxis();
              if (e.key === 'Escape') setAxisEditor(null);
            }}
            className="px-3 py-1.5 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg w-32 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
          />
          <button
            type="button"
            onClick={submitAxis}
            className={`px-3.5 py-1.5 text-sm font-medium text-white rounded-lg transition-colors whitespace-nowrap ${
              axisEditor.mode === 'add'
                ? 'bg-blue-600 hover:bg-blue-700'
                : 'bg-red-600 hover:bg-red-700'
            }`}
          >
            {axisEditor.mode === 'add' ? 'إضافة' : 'حذف نهائي'}
          </button>
          <button
            type="button"
            onClick={() => setAxisEditor(null)}
            className="px-3 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          >
            إلغاء
          </button>
          {axisEditor.error && (
            <span role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
              {axisEditor.error}
            </span>
          )}
        </div>
      )}

      <p className="text-xs text-slate-500 dark:text-slate-400">
        اكتب الكمية في الخانة واضغط Enter أو انتقل لخانة أخرى للحفظ الفوري. عند وصول الكمية إلى 0 تنتقل العدسة تلقائيًا لصفحة &quot;العدسات الخلصانة&quot;.
      </p>

      {/* Optical Prescription Grid (always LTR inside matrix so SPH/CYL align properly) */}
      <div
        dir="ltr"
        className="w-fit max-w-full overflow-auto max-h-[70vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl"
      >
        <table className="border-collapse w-auto">
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky top-0 left-0 z-20 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-2 text-xs font-mono font-semibold text-slate-600 dark:text-slate-300 w-[76px] min-w-[76px] whitespace-nowrap"
              >
                SPH \ CYL
              </th>
              {sheet.cols.map((col) => (
                <th
                  key={col}
                  scope="col"
                  className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-1 py-2 text-xs font-mono font-semibold text-slate-700 dark:text-slate-200 w-[56px] min-w-[56px]"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((row, rowIndex) => (
              <tr key={row}>
                <th
                  scope="row"
                  className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-800/95 border border-slate-200 dark:border-slate-700 px-2 py-1.5 text-xs font-mono font-semibold text-slate-700 dark:text-slate-200 text-center w-[76px] min-w-[76px]"
                >
                  {row}
                </th>
                {sheet.cols.map((col, colIndex) => {
                  const qty = sheet.q[cellKey(row, col)] || 0;
                  const isHighlighted = Boolean(
                    highlight && highlight.s === sheetId && highlight.r === row && highlight.c === col,
                  );
                  return (
                    <MatrixCellInput
                      key={col}
                      sheetName={sheet.name}
                      sph={row}
                      cyl={col}
                      rowIndex={rowIndex}
                      colIndex={colIndex}
                      qty={qty}
                      lowThreshold={lowThreshold}
                      isHighlighted={isHighlighted}
                      registerInputRef={registerCellInput}
                      onNavigate={handleCellNavigate}
                      onClearError={() => setCellError('')}
                      onFocusCell={(s, c) => {
                        setReceiveSph(s);
                        setReceiveCyl(c);
                      }}
                      onCommit={handleCellCommit}
                    />
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
