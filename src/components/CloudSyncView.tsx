import { useRef, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Download,
  LogIn,
  LogOut,
  RefreshCw,
  Upload,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { SyncStatus } from '../types/inventory';

interface CloudSyncViewProps {
  user: User | null;
  syncStatus: SyncStatus;
  syncError: string;
  onGoogleSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onPushNow: () => Promise<void>;
  onExportBackup: () => void;
  onImportBackup: (file: File) => Promise<{ ok: boolean; message: string }>;
}

export function CloudSyncView({
  user,
  syncStatus,
  syncError,
  onGoogleSignIn,
  onSignOut,
  onPushNow,
  onExportBackup,
  onImportBackup,
}: CloudSyncViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSignIn = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await onGoogleSignIn();
    } catch (e) {
      setFeedback({
        type: 'err',
        text: e instanceof Error ? e.message : 'تعذر تسجيل الدخول عبر Google',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePush = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await onPushNow();
      setFeedback({ type: 'ok', text: 'تم تحديث السحابة ومزامنة جميع البيانات بنجاح.' });
    } catch (e) {
      setFeedback({
        type: 'err',
        text: e instanceof Error ? e.message : 'تعذر الرفع إلى السحابة',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setFeedback(null);
    const res = await onImportBackup(file);
    setFeedback({ type: res.ok ? 'ok' : 'err', text: res.message });
    setBusy(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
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
            <Cloud
              className={`w-5 h-5 ${
                user ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
              }`}
              aria-hidden="true"
            />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {user ? 'متصل ومتزامن لحظيًا' : 'الوضع المحلي (غير متصل بالسحابة)'}
            </h2>
          </div>
          {user && (
            <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
              {syncStatus === 'syncing' ? 'جاري المزامنة...' : 'مفعّل'}
            </span>
          )}
        </div>

        {!user ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              تُحفظ تعديلاتك حاليًا على هذا الجهاز فقط. سجّل الدخول بحساب Google لرفع مخزونك الحالي ومزامنته تلقائيًا عبر جميع أجهزتك.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={handleSignIn}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-lg transition-colors"
            >
              <LogIn className="w-4 h-4" aria-hidden="true" />
              <span>تسجيل الدخول بحساب Google</span>
            </button>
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
                أي تعديل في الكميات أو العدسات الخلصانة أو المبيعات يُحفظ تلقائيًا ويظهر على باقي الأجهزة فورًا.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handlePush}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-lg transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>مزامنة الآن</span>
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
            </div>
          </div>
        )}

        {(syncError || feedback) && (
          <div
            role={feedback?.type === 'err' || syncError ? 'alert' : 'status'}
            className={`text-sm p-3 rounded-lg border ${
              feedback?.type === 'ok' && !syncError
                ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {feedback?.type === 'ok' && !syncError && (
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span>{syncError || feedback?.text}</span>
            </div>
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
            onChange={(e) => void handleFileChange(e.target.files?.[0])}
          />
        </div>
      </div>
    </section>
  );
}
