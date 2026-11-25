import { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'card';
}

export function PWAInstallButton({ variant = 'compact' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const iosModal = showIOSGuide && (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ios-install-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xl space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 id="ios-install-title" className="text-base font-bold text-slate-900 dark:text-slate-100">
            تثبيت التطبيق على iPhone / iPad
          </h3>
          <button
            type="button"
            onClick={() => setShowIOSGuide(false)}
            aria-label="إغلاق دليل التثبيت"
            className="p-1 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <ol className="text-sm text-slate-600 dark:text-slate-300 space-y-1.5 list-decimal list-inside leading-relaxed">
          <li>
            افتح التطبيق في متصفح <strong>Safari</strong> واضغط على زر <strong>المشاركة (Share)</strong> أسفل الشاشة.
          </li>
          <li>
            اختر <strong>إضافة إلى الشاشة الرئيسية (Add to Home Screen)</strong>.
          </li>
          <li>سيعمل التطبيق فورًا كبرنامج مستقل حتى عند انقطاع الإنترنت.</li>
        </ol>
        <button
          type="button"
          onClick={() => setShowIOSGuide(false)}
          className="w-full rounded-lg bg-slate-100 dark:bg-slate-800 py-2 text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
        >
          حسناً
        </button>
      </div>
    </div>
  );

  if (variant === 'card') {
    if (isInstallable) {
      return (
        <button
          type="button"
          onClick={() => void install()}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>تثبيت التطبيق على الجهاز (للعمل أوفلاين)</span>
        </button>
      );
    }

    if (isIOS) {
      return (
        <>
          <button
            type="button"
            onClick={() => setShowIOSGuide(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-slate-800 dark:text-slate-200 rounded-lg transition-colors"
          >
            <Smartphone className="w-4 h-4" aria-hidden="true" />
            <span>طريقة التثبيت على iPhone / iPad</span>
          </button>
          {iosModal}
        </>
      );
    }

    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="تثبيت التطبيق للعمل أوفلاين"
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors shrink-0"
      >
        <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span className="hidden sm:inline">تثبيت التطبيق</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="تثبيت التطبيق على iOS"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">تثبيت</span>
        </button>
        {iosModal}
      </>
    );
  }

  return null;
}
