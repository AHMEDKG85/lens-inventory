import { useEffect, useMemo, useRef, useState } from 'react';
import { BrowserQRCodeSvgWriter } from '@zxing/browser';
import {
  AlertTriangle,
  ArrowUpLeft,
  CheckCircle2,
  Download,
  Minus,
  Plus,
  QrCode,
  Trash2,
  X,
} from 'lucide-react';
import type { SheetId } from '../../types/inventory';
import { buildLensQRPayload, formatLensName } from '../../utils/inventoryLogic';

export interface ActiveLensDetails {
  sheetId: SheetId;
  sheetName: string;
  sph: string;
  cyl: string;
  qty: number;
  isFinished: boolean;
  threshold: number;
  isLow: boolean;
  barcodeCode?: string;
  barcodeSource?: 'mapping' | 'structured';
}

interface SelectedLensCardProps {
  details: ActiveLensDetails;
  saleMode: boolean;
  scanFeedback: string;
  onJumpToCell: (sheetId: SheetId, sph: string, cyl: string) => void;
  onStepQty: (delta: number) => void;
  onSaveDirectQty: (rawVal: string) => { ok: boolean; error?: string };
  onUnlinkBarcode: (code: string) => void;
  onClose: () => void;
}

export function SelectedLensCard({
  details,
  saleMode,
  scanFeedback,
  onJumpToCell,
  onStepQty,
  onSaveDirectQty,
  onUnlinkBarcode,
  onClose,
}: SelectedLensCardProps) {
  const [qtyDraft, setQtyDraft] = useState(String(details.qty));
  const [qtyNotice, setQtyNotice] = useState('');
  const [qtyError, setQtyError] = useState('');
  const [showQrSticker, setShowQrSticker] = useState(false);
  const qrContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQtyDraft(String(details.qty));
  }, [details.sheetId, details.sph, details.cyl, details.qty]);

  useEffect(() => {
    setQtyNotice('');
    setQtyError('');
    setShowQrSticker(false);
  }, [details.sheetId, details.sph, details.cyl]);

  const qrPayload = useMemo(
    () => buildLensQRPayload(details.sheetId, details.sph, details.cyl),
    [details.sheetId, details.sph, details.cyl],
  );

  useEffect(() => {
    const el = qrContainerRef.current;
    if (!el) return;
    if (!showQrSticker || !qrPayload) {
      el.replaceChildren();
      return;
    }
    const writer = new BrowserQRCodeSvgWriter();
    const svgEl = writer.write(qrPayload, 168, 168);
    svgEl.setAttribute('role', 'img');
    svgEl.setAttribute('aria-label', `رمز QR للعدسة ${details.sheetName} ${details.sph} / ${details.cyl}`);
    svgEl.style.width = '168px';
    svgEl.style.height = '168px';
    el.replaceChildren(svgEl);
  }, [showQrSticker, qrPayload, details.sheetName, details.sph, details.cyl]);

  const handleDownloadQrSvg = () => {
    const writer = new BrowserQRCodeSvgWriter();
    const svgEl = writer.write(qrPayload, 256, 256);
    if (!svgEl.getAttribute('xmlns')) {
      svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    }
    const serialized = new XMLSerializer().serializeToString(svgEl);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `lens-qr-${details.sheetId}-${details.sph}-${details.cyl}.svg`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleSave = () => {
    setQtyError('');
    setQtyNotice('');
    const result = onSaveDirectQty(qtyDraft);
    if (!result.ok) {
      setQtyError(result.error || 'اكتب رقمًا صحيحًا (٠ أو أكبر)');
      return;
    }
    const cleanVal = qtyDraft.trim();
    if (cleanVal === '') {
      setQtyDraft('0');
      setQtyNotice('تم مسح الكمية من الخلية.');
    } else {
      setQtyNotice(
        Number(cleanVal) === 0
          ? 'تم تحديث الكمية إلى 0 (نُقلت العدسة إلى الخلصانة).'
          : `تم تحديث الكمية مباشرة إلى ${cleanVal} قطعة.`,
      );
    }
  };

  const handleStep = (delta: number) => {
    setQtyError('');
    onStepQty(delta);
    const optimisticNext = Math.max(0, details.qty + delta);
    setQtyNotice(
      optimisticNext === 0
        ? 'تم تحديث الكمية إلى 0 (نُقلت العدسة إلى الخلصانة).'
        : `تم تحديث الكمية مباشرة إلى ${optimisticNext} قطعة.`,
    );
  };

  return (
    <div
      aria-label="تفاصيل العدسة السريعة وتحديث الكمية"
      className="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-900/70 rounded-xl p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              dir="ltr"
              className="text-base sm:text-lg font-bold font-mono text-slate-900 dark:text-slate-100"
            >
              {formatLensName(details.sheetName, details.sph, details.cyl)}
            </h2>
            {details.qty > 0 ? (
              details.isLow ? (
                <span className="px-2 py-0.5 text-xs font-semibold rounded-md bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                  مخزون منخفض ({details.qty} / {details.threshold})
                </span>
              ) : (
                <span className="px-2 py-0.5 text-xs font-semibold rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                  متوفر ({details.qty})
                </span>
              )
            ) : details.isFinished ? (
              <span className="px-2 py-0.5 text-xs font-semibold rounded-md bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800">
                خلصانة (0)
              </span>
            ) : (
              <span className="px-2 py-0.5 text-xs font-semibold rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                غير مسجلة (0)
              </span>
            )}
          </div>

          {(scanFeedback || details.barcodeCode) && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              {scanFeedback && <span>{scanFeedback}</span>}
              {details.barcodeCode && details.barcodeSource === 'mapping' && (
                <button
                  type="button"
                  onClick={() => {
                    onUnlinkBarcode(details.barcodeCode!);
                    setQtyNotice('تم فك ربط الباركود بهذا المقاس.');
                  }}
                  className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline"
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                  <span>فك ربط الباركود</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowQrSticker((prev) => !prev)}
            aria-expanded={showQrSticker}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs sm:text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 rounded-lg transition-colors whitespace-nowrap"
          >
            <QrCode className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>{showQrSticker ? 'إخفاء QR' : 'عرض كود QR'}</span>
          </button>
          <button
            type="button"
            onClick={() => onJumpToCell(details.sheetId, details.sph, details.cyl)}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs sm:text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 rounded-lg transition-colors whitespace-nowrap"
          >
            <ArrowUpLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>افتح في الجدول</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق تفاصيل العدسة"
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {showQrSticker && (
        <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
          <div
            ref={qrContainerRef}
            className="p-2.5 bg-white rounded-lg border border-slate-200 shrink-0"
          />
          <div className="space-y-2 text-center sm:text-right">
            <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
              ملصق QR الخاص بهذا المقاس
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm">
              يمكنك تنزيل رمز QR وطباعته على عبوة العدسة أو الدرج، وعند مسحه بالكاميرا ستظهر تفاصيل هذا المقاس فورًا حتى بدون إنترنت.
            </p>
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
              <button
                type="button"
                onClick={handleDownloadQrSvg}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-lg transition-colors"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>تنزيل QR (SVG)</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <span className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300">
            تحديث الكمية مباشرة:
          </span>

          <button
            type="button"
            disabled={details.qty <= 0}
            onClick={() => handleStep(-1)}
            aria-label="إنقاص قطعة واحدة"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors"
          >
            <Minus className="w-4 h-4" aria-hidden="true" />
          </button>

          <input
            type="text"
            inputMode="numeric"
            aria-label="الكمية المباشرة للعدسة"
            value={qtyDraft}
            onChange={(e) => {
              setQtyDraft(e.target.value);
              if (qtyError) setQtyError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSave();
            }}
            className="w-20 px-2.5 py-1.5 text-center text-sm font-mono font-semibold tabular-nums bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          />

          <button
            type="button"
            onClick={() => handleStep(1)}
            aria-label="زيادة قطعة واحدة"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={handleSave}
            className="px-3.5 py-1.5 text-xs sm:text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
          >
            حفظ الكمية
          </button>
        </div>

        <div className="text-xs text-slate-500 dark:text-slate-400">
          {saleMode
            ? 'وضع البيع مفعّل: تقليل الكمية يُسجّل تلقائيًا كمبيعات.'
            : 'وضع الجرد فقط: تعديل الكمية لا يُسجّل مبيعات.'}
        </div>
      </div>

      {qtyError && (
        <div
          role="alert"
          className="flex items-center gap-2 text-xs sm:text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/70 px-3 py-2 rounded-lg"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          <span>{qtyError}</span>
        </div>
      )}

      {qtyNotice && (
        <div
          role="status"
          className="flex items-center gap-2 text-xs sm:text-sm text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/70 px-3 py-2 rounded-lg"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <span>{qtyNotice}</span>
        </div>
      )}
    </div>
  );
}
