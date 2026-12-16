export type CoreSheetId = 'minus' | 'plus' | 'mix';

export type SheetId = string;

export type ReservedTabId = 'fin' | 'search' | 'stats' | 'cloud' | 'qr' | 'audit';

export type TabId = SheetId | ReservedTabId;

export type LowThresholds = Record<SheetId, number>;

export interface LensSheet {
  name: string;
  rows: string[];
  cols: string[];
  q: Record<string, number>;
}

export interface FinishedLens {
  id?: string;
  s: SheetId;
  r: string;
  c: string;
  t: number;
}

export type MovementKind = 'sale' | 'correction' | 'damaged' | 'return' | 'receive';

export interface SaleRecord {
  id?: string;
  t: number;
  s: SheetId;
  r: string;
  c: string;
  n: number;
  kind?: MovementKind;
}

export interface BarcodeMapping {
  id?: string;
  code: string;
  s: SheetId;
  r: string;
  c: string;
  t: number;
}

export interface MonthlySummary {
  yearMonth: string;
  totalSoldUnits: number;
  returnUnits?: number;
  distinctSoldCount: number;
  bySheet: Record<SheetId, number>;
  updatedAtMs: number;
}

export type AuditStatus = 'in_progress' | 'completed';

export interface AuditSession {
  id: string;
  sheetId: SheetId;
  sheetName: string;
  status: AuditStatus;
  counts: Record<string, number>;
  variancesCount: number;
  appliedToStock: boolean;
  startedAtMs: number;
  completedAtMs?: number;
}

export interface InventoryData {
  sheets: Record<SheetId, LensSheet>;
  sheetOrder: SheetId[];
  finished: FinishedLens[];
  sales: SaleRecord[];
  saleMode: boolean;
  lowThresholds: LowThresholds;
  barcodes: Record<string, BarcodeMapping>;
  monthlySummaries?: Record<string, MonthlySummary>;
  audits?: AuditSession[];
  _t?: number;
}

export type BarcodeLookupResult =
  | {
      kind: 'matched';
      source: 'mapping' | 'structured';
      code: string;
      sheetId: SheetId;
      sph: string;
      cyl: string;
      qty: number;
      isFinished: boolean;
      lowThreshold: number;
    }
  | {
      kind: 'unlinked';
      code: string;
    }
  | {
      kind: 'invalid';
      code: string;
    };

export interface AuthErrorDetails {
  code: string;
  isUnauthorizedDomain: boolean;
  isPopupIssue: boolean;
  isRedirectStorageBlocked?: boolean;
  domain: string;
  message: string;
}

export interface CellHighlight {
  s: SheetId;
  r: string;
  c: string;
}

export type AxisType = 'row' | 'col';
export type AxisMode = 'add' | 'del';
export type SheetTemplateType = 'standard' | 'copy' | 'minimal';

export type SyncStatus =
  | 'local'
  | 'connecting'
  | 'synced'
  | 'syncing'
  | 'offline'
  | 'pending'
  | 'error';

export interface SearchResultItem {
  sheetId: SheetId;
  sph: string;
  cyl: string;
  qty: number;
  isFinished: boolean;
}

export interface LowStockAlertItem {
  sheetId: SheetId;
  sph: string;
  cyl: string;
  qty: number;
  threshold: number;
  severity: 'critical' | 'warning';
  coverageDays?: number | null;
}

export interface MonthlyFastItem {
  sheetId: SheetId;
  sph: string;
  cyl: string;
  sold: number;
  coverageDays?: number | null;
}

export interface MonthlySlowItem {
  sheetId: SheetId;
  sph: string;
  cyl: string;
  qty: number;
  lastSaleAt: number | null;
  sold: number;
}

export interface MonthlyStatsResult {
  fastMoving: MonthlyFastItem[];
  slowMoving: MonthlySlowItem[];
  totalSoldUnits: number;
  distinctSoldCount: number;
  slowDays: number;
  fromSummary?: boolean;
}

export interface DailySalesPoint {
  dateKey: string;
  label: string;
  total: number;
  minus: number;
  plus: number;
  mix: number;
  bySheet: Record<SheetId, number>;
}

export interface SalesTrend30DaysResult {
  days: DailySalesPoint[];
  total30Days: number;
  peakDay: DailySalesPoint | null;
}

export type PrintMode = 'detailed' | 'finished-only';

export interface StockedLensPrintItem {
  sheetId: SheetId;
  sph: string;
  cyl: string;
  qty: number;
  threshold: number;
  isLow: boolean;
}

export interface SheetInventoryReportGroup {
  sheetId: SheetId;
  sheetName: string;
  threshold: number;
  totalUnits: number;
  stockedCount: number;
  lowCount: number;
  items: StockedLensPrintItem[];
}

export interface DetailedInventoryReport {
  groups: SheetInventoryReportGroup[];
  totalUnits: number;
  totalStockedPowers: number;
  totalLowCount: number;
  totalFinishedCount: number;
}

export interface FinishedPrintGroup {
  sheetId: SheetId;
  sheetName: string;
  items: FinishedLens[];
}


