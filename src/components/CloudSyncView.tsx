import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  LogIn,
  LogOut,
  RefreshCw,
  Upload,
  WifiOff,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { AuthErrorDetails, SyncStatus } from '../types/inventory';
import { formatFirebaseAuthError } from '../utils/inventoryLogic';
import { PWAInstallButton } from './PWAInstallButton';

interface CloudSyncViewProps {
  user: User | null;
  syncStatus: SyncStatus;
  syncError: string;
  isOnline: boolean;
  initialAuthError?: AuthErrorDetails | null;
  onGoogleSignIn: () => Promise<void>;
  onGoogleRedirectSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onPushNow: () => Promise<void>;
  onExportBackup: () => void;
  onImportBackup: (file: File) => Promise<{ ok: boolean; message: string }>;
}

export function CloudSyncView({
  user,
  syncStatus,
  syncError,
  isOnline,
  initialAuthError,
  onGoogleSignIn,
  onGoogleRedirectSignIn,
  onSignOut,
  onPushNow,
  onExportBackup,
  onImportBackup,
}: CloudSyncViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
    authDetails?: AuthErrorDetails;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [pendingRestoreFile, setPendingRestoreFile] = useState<File | null>(null);
  const [offlineReady, setOfflineReady] = useState(() => {
    if (typeof window === 'undefined') return false;
    return Boolean(window.__PWA_OFFLINE_READY__ || navigator.serviceWorker?.controller);
  });

  useEffect(() => {
    const handleReady = () => setOfflineReady(true);
    window.addEventListener('pwa-offline-ready', handleReady);
    return () => window.removeEventListener('pwa-offline-ready', handleReady);
  }, []);

  const firebaseAuthSettingsUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;
  const isEmbeddedIframe =
    typeof window !== 'undefined' &&
    (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();
  const currentUrl = typeof window !== 'undefined' ? window.location.href : '';

  const activeFeedback =
    feedback ??
    (initialAuthError
      ? {
          type: 'err' as const,
          text: initialAuthError.message,
          authDetails: initialAuthError,
        }
      : null);

  const handleSignIn = async () => {
    setBusy(true);
    setFeedback(null);
    setCopiedDomain(false);
    try {
      await onGoogleSignIn();
    } catch (e) {
      const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
      const details = formatFirebaseAuthError(e, hostname);
      setFeedback({
        type: 'err',
        text: details.message,
        authDetails: details,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRedirectSignIn = async () => {
    setBusy(true);
    setFeedback(null);
    setCopiedDomain(false);
    try {
      await onGoogleRedirectSignIn();
    } catch (e) {
      const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
      const details = formatFirebaseAuthError(e, hostname);
      setFeedback({
        type: 'err',
        text: details.message,
        authDetails: details,
      });
      setBusy(false);
    }
  };

  const handleCopyDomain = async (domain: string) => {
    try {
      await navigator.clipboard.writeText(domain);
      setCopiedDomain(true);
    } catch {
      setCopiedDomain(false);
    }
  };

  const handlePush = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await onPushNow();
      setFeedback({
        type: 'ok',
        text: isOnline
          ? 'تم تحديث السحابة ومزامنة جميع البيانات بنجاح.'
          : 'البيانات محفوظة محليًا الآن وستتم مزامنتها تلقائيًا فور عودة الإنترنت.',
      });
    } catch (e) {
      setFeedback({
        type: 'err',
        text: e instanceof Error ? e.message : 'تعذر الرفع إلى السحابة',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFileSelected = (file: File | undefined) => {
    if (!file) return;
    setFeedback(null);
    setPendingRestoreFile(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestoreFile) return;
    const file = pendingRestoreFile;
    setPendingRestoreFile(null);
    setBusy(true);
    setFeedback(null);
    const res = await onImportBackup(file);
    setFeedback({ type: res.ok ? 'ok' : 'err', text: res.message });
    setBusy(false);
  };

  return (
    <section className="space-y-6 max-w-2xl">
      <div className="space-y-1">
        <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
          المزامنة السحابية الفورية والنسخ الاحتياطي
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          افتح نفس الحساب على هاتفك أو التابلت أو الكمبيوتر لمشاهدة وتعديل مخزن العدسات لحظيًا من أي مكان.
        </p>
      </div>

      {/* Cloud Sync Panel */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {!isOnline ? (
              <WifiOff className="w-5 h-5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            ) : (
              <Cloud
                className={`w-5 h-5 ${
                  user ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                }`}
                aria-hidden="true"
              />
            )}
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {!isOnline
                ? 'وضع الأوفلاين (محفوظ محليًا)'
                : user
                  ? 'متصل ومتزامن لحظيًا'
                  : 'الوضع المحلي (غير متصل بالسحابة)'}
            </h2>
          </div>
          {user && (
            <span
              className={`text-xs font-medium ${
                !isOnline || syncStatus === 'pending'
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {!isOnline
                ? syncStatus === 'pending'
                  ? 'تعديلات محفوظة محليًا بانتظار الإنترنت'
                  : 'يعمل أوفلاين'
                : syncStatus === 'syncing' || syncStatus === 'connecting'
                  ? 'جاري المزامنة...'
                  : syncStatus === 'pending'
                    ? 'بانتظار المزامنة مع الخادم...'
                    : 'متزامن لحظيًا'}
            </span>
          )}
        </div>

        {!isOnline && (
          <div className="text-xs sm:text-sm p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 leading-relaxed">
            الإنترنت غير متصل حاليًا. يمكنك متابعة البيع، وتعديل الكميات، وإضافة صفحات جديدة، ومسح QR والباركود بشكل طبيعي، وسيُحفظ كل شيء على الجهاز وتتم مزامنته تلقائيًا بمجرد عودة الإنترنت.
          </div>
        )}

        {offlineReady && (
          <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 px-3 py-2 rounded-lg">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>التطبيق مخزّن على الجهاز وجاهز للفتح والعمل بالكامل بدون إنترنت (أوفلاين).</span>
          </div>
        )}

        {!user ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              تُحفظ تعديلاتك حاليًا على هذا الجهاز فقط. سجّل الدخول بحساب Google لرفع مخزونك الحالي ومزامنته تلقائيًا عبر جميع أجهزتك.
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={busy || !isOnline}
                onClick={handleSignIn}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-lg transition-colors"
              >
                <LogIn className="w-4 h-4" aria-hidden="true" />
                <span>{isOnline ? 'تسجيل الدخول بحساب Google' : 'تسجيل الدخول يتطلب إنترنت'}</span>
              </button>
              <PWAInstallButton variant="card" />
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="text-sm text-slate-600 dark:text-slate-300 space-y-1">
              <div>
                الحساب المتصل:{' '}
                <strong dir="ltr" className="font-mono text-slate-900 dark:text-slate-100">
                  {user.email || user.displayName}
                </strong>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                أي تعديل في الكميات أو العدسات الخلصانة أو المبيعات يُحفظ تلقائيًا محليًا وعلى السحابة فور توفر الإنترنت.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || !isOnline}
                onClick={handlePush}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-lg transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{isOnline ? 'مزامنة الآن' : 'سيتم التزامن تلقائيًا'}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSignOut()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>تسجيل الخروج</span>
              </button>
              <PWAInstallButton variant="card" />
            </div>
          </div>
        )}

        {(syncError || activeFeedback) && (
          <div
            role={activeFeedback?.type === 'err' || syncError ? 'alert' : 'status'}
            className={`text-sm p-3.5 rounded-lg border space-y-2.5 ${
              activeFeedback?.type === 'ok' && !syncError
                ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
            }`}
          >
            <div className="flex items-start gap-2">
              {activeFeedback?.type === 'ok' && !syncError && (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <span>{syncError || activeFeedback?.text}</span>
            </div>

            {activeFeedback?.authDetails?.isUnauthorizedDomain && !syncError && (
              <div className="pt-2 border-t border-red-200/70 dark:border-red-800/70 space-y-2 text-xs">
                <p>
                  لحل هذه المشكلة عند النشر على Netlify أو Vercel: افتح إعدادات المصادقة في Firebase ثم أضف الدومين التالي داخل{' '}
                  <strong dir="ltr">Authorized domains</strong>:
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code
                    dir="ltr"
                    className="px-2.5 py-1 font-mono bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 rounded text-slate-900 dark:text-slate-100"
                  >
                    {activeFeedback.authDetails.domain}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyDomain(activeFeedback.authDetails!.domain)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 font-medium bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 rounded hover:bg-red-100/60 dark:hover:bg-red-900/40 transition-colors"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{copiedDomain ? 'تم نسخ الدومين' : 'نسخ الدومين'}</span>
                  </button>
                  <a
                    href={firebaseAuthSettingsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 font-medium bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
                  >
                    <span>فتح إعدادات Firebase Console</span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                </div>
              </div>
            )}

            {activeFeedback?.authDetails?.isPopupIssue && !syncError && (
              <div className="pt-2 border-t border-red-200/70 dark:border-red-800/70 space-y-2 text-xs">
                {activeFeedback.authDetails.isRedirectStorageBlocked ? (
                  <p>
                    عند استخدام إعادة التوجيه، تمنع متصفحات Chrome وSafari الحديثة نقل جلسة الدخول من نطاق Firebase إلى نطاق الموقع. استخدم{' '}
                    <strong>تسجيل الدخول بالنافذة المنبثقة</strong> بدلاً من إعادة التوجيه (واسمح بالنوافذ المنبثقة للموقع).
                  </p>
                ) : (
                  <p>
                    يحدث هذا الخطأ عند إغلاق نافذة Google قبل إتمام الدخول، أو عند فتح الموقع من داخل متصفح تطبيقات المحادثة، أو بسبب منع النوافذ المنبثقة.
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSignIn}
                    className="inline-flex items-center gap-1 px-2.5 py-1 font-medium bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors disabled:opacity-60"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>تسجيل الدخول بالنافذة المنبثقة</span>
                  </button>
                  {isEmbeddedIframe ? (
                    currentUrl && (
                      <a
                        href={currentUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 font-medium bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 rounded hover:bg-red-100/60 dark:hover:bg-red-900/40 transition-colors"
                      >
                        <span>فتح في تبويب مستقل لتسجيل الدخول</span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    )
                  ) : (
                    !activeFeedback.authDetails.isRedirectStorageBlocked && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleRedirectSignIn}
                        className="inline-flex items-center gap-1 px-2.5 py-1 font-medium bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 rounded hover:bg-red-100/60 dark:hover:bg-red-900/40 transition-colors disabled:opacity-60"
                      >
                        <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>تجربة إعادة التوجيه</span>
                      </button>
                    )
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* JSON Backup & Restore Panel (Compatible with original HTML file) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          النسخ الاحتياطي ونقل البيانات (JSON)
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          يمكنك تصدير نسخة احتياطية أو استرجاع ملف النسخة الاحتياطية من ملفك السابق بامتداد <span dir="ltr" className="font-mono">.json</span>.
        </p>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onExportBackup}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 rounded-lg transition-colors"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>حفظ نسخة احتياطية</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-slate-800 dark:text-slate-200 rounded-lg transition-colors"
          >
            <Upload className="w-4 h-4" aria-hidden="true" />
            <span>استرجاع نسخة (.json)</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => handleFileSelected(e.target.files?.[0])}
          />
        </div>

        {pendingRestoreFile && (
          <div
            role="alertdialog"
            aria-labelledby="restore-confirm-title"
            className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 space-y-3"
          >
            <p id="restore-confirm-title" className="text-sm font-medium text-amber-950 dark:text-amber-200">
              استرجاع الملف{' '}
              <strong dir="ltr" className="font-mono">
                {pendingRestoreFile.name}
              </strong>{' '}
              سيستبدل بيانات المخزن الحالية{' '}
              {user ? 'وسيستبدل البيانات المحفوظة على السحابة بالكامل' : 'على هذا الجهاز'}. هل تريد المتابعة؟
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmRestore()}
                className="px-3.5 py-1.5 text-sm font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-lg transition-colors disabled:opacity-60"
              >
                تأكيد الاسترجاع والاستبدال
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingRestoreFile(null)}
                className="px-3 py-1.5 text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors"
              >
                إلغاء
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
