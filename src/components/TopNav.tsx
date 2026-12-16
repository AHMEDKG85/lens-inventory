import {
  AlertTriangle,
  BarChart3,
  ClipboardCheck,
  Cloud,
  CloudOff,
  Glasses,
  Moon,
  PackageX,
  Plus,
  QrCode,
  Search,
  Sun,
  WifiOff,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { SheetId, SyncStatus, TabId } from '../types/inventory';
import { PWAInstallButton } from './PWAInstallButton';

interface TopNavProps {
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
  sheetTabs: Array<{ id: SheetId; name: string }>;
  onOpenAddSheet: () => void;
  finishedCount: number;
  lowAlertCount: number;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  user: User | null;
  syncStatus: SyncStatus;
  isOnline: boolean;
  pendingChangesCount?: number;
  activeAuditCount?: number;
}

export function TopNav({
  activeTab,
  onSelectTab,
  sheetTabs,
  onOpenAddSheet,
  finishedCount,
  lowAlertCount,
  theme,
  onToggleTheme,
  user,
  syncStatus,
  isOnline,
  pendingChangesCount = 0,
  activeAuditCount = 0,
}: TopNavProps) {
  const staticItems: Array<{ id: TabId; label: string; icon?: typeof Search; count?: number }> = [
    { id: 'fin', label: 'الخلصانة', icon: PackageX, count: finishedCount },
    { id: 'search', label: 'بحث', icon: Search },
    { id: 'stats', label: 'الإحصائيات', icon: BarChart3 },
    { id: 'audit', label: 'الجرد', icon: ClipboardCheck, count: activeAuditCount },
    { id: 'qr', label: 'أكواد QR', icon: QrCode },
  ];

  const syncLabel = !isOnline
    ? syncStatus === 'pending' || pendingChangesCount > 0
      ? 'أوفلاين (تعديلات معلقة)'
      : 'أوفلاين'
    : syncStatus === 'syncing' || syncStatus === 'connecting'
      ? 'جاري المزامنة...'
      : syncStatus === 'pending'
        ? 'بانتظار المزامنة...'
        : user
          ? 'متزامن'
          : 'المزامنة السحابية';

  return (
    <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 print:hidden">
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-13 flex items-center justify-between gap-3 sm:gap-6">
        {/* Zone 1: Single-line Brand Title */}
        <div className="flex items-center gap-2 shrink-0">
          <Glasses className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
          <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            مخزن العدسات
          </span>
        </div>

        {/* Zone 2: Desktop Navigation Tabs */}
        <nav
          aria-label="الأقسام الرئيسية"
          className="hidden lg:flex items-center gap-1 overflow-x-auto min-w-0"
        >
          {sheetTabs.map((sheet) => {
            const isActive = activeTab === sheet.id;
            return (
              <button
                key={sheet.id}
                type="button"
                dir="auto"
                onClick={() => onSelectTab(sheet.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                  isActive
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span>{sheet.name}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={onOpenAddSheet}
            aria-label="إضافة صفحة عدسات جديدة"
            title="إضافة صفحة جديدة"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 border border-dashed border-blue-300 dark:border-blue-800 hover:bg-blue-50 dark:hover:bg-blue-950/50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>إضافة صفحة</span>
          </button>

          <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-1 shrink-0" aria-hidden="true" />

          {staticItems.map((item) => {
            const isActive = activeTab === item.id;
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                  isActive
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {Icon && <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />}
                <span>{item.label}</span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span
                    className={`text-xs font-mono tabular-nums ${
                      isActive ? 'text-blue-100' : 'text-red-600 dark:text-red-400 font-semibold'
                    }`}
                  >
                    ({item.count})
                  </span>
                )}
                {item.id === 'fin' && lowAlertCount > 0 && (
                  <span
                    title={`تنبيهات المخزون المنخفض: ${lowAlertCount}`}
                    aria-label={`تنبيهات المخزون المنخفض ${lowAlertCount}`}
                    className={`inline-flex items-center gap-0.5 text-xs font-mono tabular-nums ${
                      isActive ? 'text-amber-200' : 'text-amber-600 dark:text-amber-400 font-semibold'
                    }`}
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{lowAlertCount}</span>
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Install PWA + Primary Cloud Action + Theme Switch */}
        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton variant="compact" />

          <button
            type="button"
            onClick={() => onSelectTab('cloud')}
            aria-current={activeTab === 'cloud' ? 'page' : undefined}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
              activeTab === 'cloud'
                ? 'bg-blue-600 text-white border-blue-600'
                : !isOnline
                  ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/60'
                  : user
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                    : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-transparent hover:bg-slate-800 dark:hover:bg-slate-200'
            }`}
          >
            {!isOnline ? (
              <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : user ? (
              <Cloud className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <CloudOff className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{syncLabel}</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'التبديل إلى الوضع النهاري' : 'التبديل إلى الوضع الليلي'}
            title={theme === 'dark' ? 'وضع نهاري' : 'وضع ليلي'}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile/Tablet Single-Row Tab Strip */}
      <nav
        aria-label="التنقل على الهاتف"
        className="lg:hidden border-t border-slate-100 dark:border-slate-800 px-3 py-1.5 flex items-center gap-1 overflow-x-auto"
      >
        {sheetTabs.map((sheet) => {
          const isActive = activeTab === sheet.id;
          return (
            <button
              key={sheet.id}
              type="button"
              dir="auto"
              onClick={() => onSelectTab(sheet.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                isActive
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span>{sheet.name}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={onOpenAddSheet}
          aria-label="إضافة صفحة جديدة"
          className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 border border-dashed border-blue-300 dark:border-blue-800 rounded-md whitespace-nowrap shrink-0"
        >
          <Plus className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>صفحة</span>
        </button>

        {staticItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                isActive
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span>{item.label}</span>
              {typeof item.count === 'number' && item.count > 0 && (
                <span
                  className={`font-mono tabular-nums ${
                    isActive ? 'text-blue-100' : 'text-red-600 dark:text-red-400 font-semibold'
                  }`}
                >
                  ({item.count})
                </span>
              )}
              {item.id === 'fin' && lowAlertCount > 0 && (
                <span
                  aria-label={`تنبيهات المخزون المنخفض ${lowAlertCount}`}
                  className={`inline-flex items-center gap-0.5 font-mono tabular-nums ${
                    isActive ? 'text-amber-200' : 'text-amber-600 dark:text-amber-400 font-semibold'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>{lowAlertCount}</span>
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
