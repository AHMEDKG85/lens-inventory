import type { RefObject } from 'react';
import { AlertTriangle, ImageUp, QrCode, RefreshCw, X } from 'lucide-react';

interface BarcodeScannerPanelProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  imageInputRef: RefObject<HTMLInputElement | null>;
  cameraError: string;
  cameraReady: boolean;
  devicesCount: number;
  manualBarcode: string;
  onManualBarcodeChange: (value: string) => void;
  onResolveCode: (code: string) => void;
  onCycleCamera: () => void;
  onRetryCamera: () => void;
  onClose: () => void;
  onScanImage: (file: File | undefined) => void;
}

export function BarcodeScannerPanel({
  videoRef,
  imageInputRef,
  cameraError,
  cameraReady,
  devicesCount,
  manualBarcode,
  onManualBarcodeChange,
  onResolveCode,
  onCycleCamera,
  onRetryCamera,
  onClose,
  onScanImage,
}: BarcodeScannerPanelProps) {
  return (
    <div
      aria-label="ماسح QR والباركود بالكاميرا"
      className="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-900/70 rounded-xl p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <QrCode className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
          <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
            توجيه الكاميرا نحو كود QR أو باركود العدسة
          </h2>
        </div>

        <div className="flex items-center gap-2">
          {devicesCount > 1 && (
            <button
              type="button"
              onClick={onCycleCamera}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>تبديل الكاميرا</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق الكاميرا"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>إغلاق</span>
          </button>
        </div>
      </div>

      {!cameraError ? (
        <div className="relative w-full max-w-lg mx-auto aspect-video bg-slate-950 rounded-xl overflow-hidden border border-slate-800">
          <video ref={videoRef} muted playsInline autoPlay className="w-full h-full object-cover" />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-3/4 h-1/2 border-2 border-blue-400/80 rounded-lg" />
          </div>
          {!cameraReady && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/75 text-xs text-slate-200">
              جاري تشغيل الكاميرا...
            </div>
          )}
        </div>
      ) : (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs sm:text-sm rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/70 text-amber-900 dark:text-amber-200"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>{cameraError}</span>
          </div>
          <button
            type="button"
            onClick={onRetryCamera}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-md hover:bg-amber-100/60 dark:hover:bg-amber-900/40 transition-colors shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
        <div className="flex-1 flex items-center gap-2">
          <input
            type="text"
            dir="ltr"
            aria-label="إدخال كود QR أو باركود يدويًا"
            value={manualBarcode}
            onChange={(e) => onManualBarcodeChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onResolveCode(manualBarcode);
            }}
            placeholder='أو أدخل كود QR / باركود (مثال: 6221034567890 أو -b.n 1.25/0.50)'
            className="w-full px-3 py-2 text-xs sm:text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
          />
          <button
            type="button"
            onClick={() => onResolveCode(manualBarcode)}
            className="px-3 py-2 text-xs sm:text-sm font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            تطبيق الكود
          </button>
        </div>

        <div>
          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-slate-700 dark:text-slate-200 rounded-lg transition-colors whitespace-nowrap"
          >
            <ImageUp className="w-4 h-4" aria-hidden="true" />
            <span>مسح من صورة</span>
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => void onScanImage(e.target.files?.[0])}
          />
        </div>
      </div>
    </div>
  );
}
