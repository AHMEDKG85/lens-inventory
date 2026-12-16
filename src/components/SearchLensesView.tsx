import { useCallback, useMemo, useRef, useState } from 'react';
import { ArrowUpLeft, Camera, Search, ShoppingBag } from 'lucide-react';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import type { InventoryData, MovementKind, SheetId } from '../types/inventory';
import {
  cellKey,
  DEFAULT_SHEET_THRESHOLD,
  formatLensName,
  getOrderedSheetIds,
  normalizeBarcodeValue,
  resolveBarcodeLookup,
  sanitizeLowThresholds,
  searchLenses,
} from '../utils/inventoryLogic';
import { BarcodeLinkerCard } from './search/BarcodeLinkerCard';
import { BarcodeScannerPanel } from './search/BarcodeScannerPanel';
import { SelectedLensCard, type ActiveLensDetails } from './search/SelectedLensCard';

interface SearchLensesViewProps {
  data: InventoryData;
  onJumpToCell: (sheetId: SheetId, sph: string, cyl: string) => void;
  onStepQuantity: (
    sheetId: SheetId,
    sph: string,
    cyl: string,
    delta: number,
    movementKind: MovementKind,
  ) => void;
  onSetQuantity: (
    sheetId: SheetId,
    sph: string,
    cyl: string,
    rawVal: string,
  ) => { ok: boolean; error?: string };
  onLinkBarcode: (
    rawCode: string,
    sheetId: SheetId,
    sph: string,
    cyl: string,
  ) => { ok: boolean; error?: string };
  onUnlinkBarcode: (rawCode: string) => void;
}

interface SelectedLensTarget {
  sheetId: SheetId;
  sph: string;
  cyl: string;
  barcodeCode?: string;
  barcodeSource?: 'mapping' | 'structured';
}

export function SearchLensesView({
  data,
  onJumpToCell,
  onStepQuantity,
  onSetQuantity,
  onLinkBarcode,
  onUnlinkBarcode,
}: SearchLensesViewProps) {
  const [sphQuery, setSphQuery] = useState('');
  const [cylQuery, setCylQuery] = useState('');
  const [sheetFilter, setSheetFilter] = useState<SheetId | 'all'>('all');

  const [manualBarcode, setManualBarcode] = useState('');
  const [scanFeedback, setScanFeedback] = useState('');

  const orderedSheetIds = useMemo(() => getOrderedSheetIds(data), [data]);
  const defaultSheetId = orderedSheetIds[0] || 'minus';

  const [selectedLens, setSelectedLens] = useState<SelectedLensTarget | null>(null);
  const [unlinkedCode, setUnlinkedCode] = useState('');
  const [linkSheet, setLinkSheet] = useState<SheetId>(defaultSheetId);
  const [linkSph, setLinkSph] = useState(() => data.sheets[defaultSheetId]?.rows[0] || 'plano');
  const [linkCyl, setLinkCyl] = useState(() => data.sheets[defaultSheetId]?.cols[0] || 'plano');
  const [linkError, setLinkError] = useState('');

  const dataRef = useRef(data);
  dataRef.current = data;

  const stopCameraRef = useRef<() => void>(() => {});
  const setScannerOpenRef = useRef<(open: boolean) => void>(() => {});

  const handleResolvedCode = useCallback((rawCode: string) => {
    const code = normalizeBarcodeValue(rawCode);
    if (!code) return;

    const lookup = resolveBarcodeLookup(dataRef.current, code);
    setManualBarcode(code);
    setLinkError('');

    if (lookup.kind === 'matched') {
      setUnlinkedCode('');
      setSelectedLens({
        sheetId: lookup.sheetId,
        sph: lookup.sph,
        cyl: lookup.cyl,
        barcodeCode: lookup.code,
        barcodeSource: lookup.source,
      });
      setSheetFilter(lookup.sheetId);
      setSphQuery(lookup.sph);
      setCylQuery(lookup.cyl);
      setScanFeedback(`تم التعرف على الكود: ${lookup.code}`);
      stopCameraRef.current();
      setScannerOpenRef.current(false);
    } else if (lookup.kind === 'unlinked') {
      setSelectedLens(null);
      setUnlinkedCode(lookup.code);
      const fallbackSheet = getOrderedSheetIds(dataRef.current)[0] || 'minus';
      setLinkSheet(fallbackSheet);
      setLinkSph(dataRef.current.sheets[fallbackSheet]?.rows[0] || 'plano');
      setLinkCyl(dataRef.current.sheets[fallbackSheet]?.cols[0] || 'plano');
      setScanFeedback(`تم مسح الكود (${lookup.code}) — غير مرتبط بمقاس بعد`);
      stopCameraRef.current();
      setScannerOpenRef.current(false);
    }
  }, []);

  const scanner = useBarcodeScanner(handleResolvedCode);
  stopCameraRef.current = scanner.stopCamera;
  setScannerOpenRef.current = scanner.setScannerOpen;

  const hasQuery = sphQuery.trim().length > 0 || cylQuery.trim().length > 0;
  const results = useMemo(
    () => searchLenses(data, sphQuery, cylQuery, sheetFilter),
    [data, sphQuery, cylQuery, sheetFilter],
  );

  const activeLensDetails: ActiveLensDetails | null = useMemo(() => {
    if (!selectedLens) return null;
    const sheet = data.sheets[selectedLens.sheetId];
    if (!sheet) return null;
    const qty = sheet.q[cellKey(selectedLens.sph, selectedLens.cyl)] || 0;
    const isFinished = data.finished.some(
      (f) => f.s === selectedLens.sheetId && f.r === selectedLens.sph && f.c === selectedLens.cyl,
    );
    const thresholds = sanitizeLowThresholds(data.lowThresholds, orderedSheetIds);
    const threshold = thresholds[selectedLens.sheetId] ?? DEFAULT_SHEET_THRESHOLD;
    return {
      ...selectedLens,
      sheetName: sheet.name,
      qty,
      isFinished,
      threshold,
      isLow: qty > 0 && qty <= threshold,
    };
  }, [data, orderedSheetIds, selectedLens]);

  const handleLinkSubmit = () => {
    const res = onLinkBarcode(unlinkedCode, linkSheet, linkSph, linkCyl);
    if (!res.ok) {
      setLinkError(res.error || 'تعذر ربط الباركود');
      return;
    }
    const linked = unlinkedCode;
    setUnlinkedCode('');
    setLinkError('');
    setSelectedLens({
      sheetId: linkSheet,
      sph: linkSph,
      cyl: linkCyl,
      barcodeCode: linked,
      barcodeSource: 'mapping',
    });
    setSheetFilter(linkSheet);
    setSphQuery(linkSph);
    setCylQuery(linkCyl);
    setScanFeedback(`باركود مرتبط: ${linked}`);
  };

  return (
    <section className="space-y-4 max-w-4xl">
      <div className="space-y-1">
        <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
          بحث سريع عن عدسة (QR / باركود)
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          اكتب SPH أو CYL أو امسح كود QR أو باركود عبوة العدسة بالكاميرا أو من صورة للوصول السريع لتفاصيلها وتحديث الكمية مباشرة.
        </p>
      </div>

      {/* Filter & Barcode Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor="search-cyl" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              CYL
            </label>
            <input
              id="search-cyl"
              type="text"
              dir="ltr"
              placeholder="مثال 0.50"
              value={cylQuery}
              onChange={(e) => setCylQuery(e.target.value)}
              className="w-32 sm:w-36 px-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="search-sph" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              SPH
            </label>
            <input
              id="search-sph"
              type="text"
              dir="ltr"
              placeholder="مثال -1.25"
              value={sphQuery}
              onChange={(e) => setSphQuery(e.target.value)}
              className="w-32 sm:w-36 px-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="search-sheet" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              النوع
            </label>
            <select
              id="search-sheet"
              value={sheetFilter}
              onChange={(e) => setSheetFilter(e.target.value as SheetId | 'all')}
              className="px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
            >
              <option value="all">كل الأنواع</option>
              {orderedSheetIds.map((id) => (
                <option key={id} value={id}>
                  {data.sheets[id]?.name || id}
                </option>
              ))}
            </select>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            scanner.setCameraError('');
            scanner.setScannerOpen((prev) => !prev);
          }}
          aria-expanded={scanner.scannerOpen}
          aria-label="مسح QR أو باركود بالكاميرا"
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            scanner.scannerOpen
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
              : 'bg-blue-600 hover:bg-blue-700 text-white'
          }`}
        >
          <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{scanner.scannerOpen ? 'إغلاق الماسح' : 'مسح QR / باركود بالكاميرا'}</span>
        </button>
      </div>

      {scanner.scannerOpen && (
        <BarcodeScannerPanel
          videoRef={scanner.videoRef}
          imageInputRef={scanner.imageInputRef}
          cameraError={scanner.cameraError}
          cameraReady={scanner.cameraReady}
          devicesCount={scanner.devices.length}
          manualBarcode={manualBarcode}
          onManualBarcodeChange={setManualBarcode}
          onResolveCode={handleResolvedCode}
          onCycleCamera={scanner.cycleCamera}
          onRetryCamera={() => {
            scanner.setCameraError('');
            scanner.setScannerOpen(false);
            window.requestAnimationFrame(() => scanner.setScannerOpen(true));
          }}
          onClose={() => scanner.setScannerOpen(false)}
          onScanImage={(file) => void scanner.scanImageFile(file)}
        />
      )}

      {unlinkedCode && (
        <BarcodeLinkerCard
          unlinkedCode={unlinkedCode}
          data={data}
          orderedSheetIds={orderedSheetIds}
          linkSheet={linkSheet}
          linkSph={linkSph}
          linkCyl={linkCyl}
          linkError={linkError}
          onChangeSheet={(nextSheet) => {
            setLinkSheet(nextSheet);
            const rows = data.sheets[nextSheet].rows;
            const cols = data.sheets[nextSheet].cols;
            if (!rows.includes(linkSph)) setLinkSph(rows[0] || 'plano');
            if (!cols.includes(linkCyl)) setLinkCyl(cols[0] || 'plano');
          }}
          onChangeSph={setLinkSph}
          onChangeCyl={setLinkCyl}
          onSubmit={handleLinkSubmit}
          onClose={() => setUnlinkedCode('')}
        />
      )}

      {activeLensDetails && (
        <SelectedLensCard
          details={activeLensDetails}
          saleMode={data.saleMode}
          scanFeedback={scanFeedback}
          onJumpToCell={onJumpToCell}
          onStepQty={(delta) => {
            const kind = delta < 0 ? (data.saleMode ? 'sale' : 'correction') : 'receive';
            onStepQuantity(
              activeLensDetails.sheetId,
              activeLensDetails.sph,
              activeLensDetails.cyl,
              delta,
              kind,
            );
          }}
          onSaveDirectQty={(rawVal) =>
            onSetQuantity(
              activeLensDetails.sheetId,
              activeLensDetails.sph,
              activeLensDetails.cyl,
              rawVal,
            )
          }
          onUnlinkBarcode={(code) => {
            onUnlinkBarcode(code);
            setSelectedLens((prev) =>
              prev ? { ...prev, barcodeCode: undefined, barcodeSource: undefined } : null,
            );
            setScanFeedback('');
          }}
          onClose={() => {
            setSelectedLens(null);
            setScanFeedback('');
          }}
        />
      )}

      {/* Results Area */}
      {!hasQuery ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-2">
          <Search className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
          <p className="text-sm text-slate-500 dark:text-slate-400">
            ابدأ بكتابة مقاس العدسة أو اضغط &quot;مسح QR / باركود بالكاميرا&quot; لعرض التفاصيل وتحديث الكمية فورًا.
          </p>
        </div>
      ) : results.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-center">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            لا يوجد مقاس مطابق لهذا البحث في الجداول.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th scope="col" className="px-3 sm:px-4 py-3">العدسة</th>
                    <th scope="col" className="px-3 sm:px-4 py-3">الحالة</th>
                    <th scope="col" className="px-3 sm:px-4 py-3">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                  {results.slice(0, 60).map((item) => {
                    const name = formatLensName(
                      data.sheets[item.sheetId]?.name || item.sheetId,
                      item.sph,
                      item.cyl,
                    );
                    return (
                      <tr
                        key={`${item.sheetId}|${item.sph}|${item.cyl}`}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                      >
                        <td className="px-3 sm:px-4 py-3 font-medium text-slate-900 dark:text-slate-100" dir="ltr">
                          <div className="text-right font-mono">{name}</div>
                        </td>
                        <td className="px-3 sm:px-4 py-3 whitespace-nowrap">
                          {item.qty > 0 ? (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              متوفر: {item.qty}
                            </span>
                          ) : item.isFinished ? (
                            <span className="font-semibold text-red-600 dark:text-red-400">
                              خلصانة
                            </span>
                          ) : (
                            <span className="text-slate-400 dark:text-slate-500">
                              غير مسجلة
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setUnlinkedCode('');
                                setScanFeedback('');
                                setSelectedLens({
                                  sheetId: item.sheetId,
                                  sph: item.sph,
                                  cyl: item.cyl,
                                });
                              }}
                              aria-label={`تفاصيل وتحديث كمية ${name}`}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs sm:text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 rounded-lg transition-colors whitespace-nowrap"
                            >
                              <span>تفاصيل / كمية</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onJumpToCell(item.sheetId, item.sph, item.cyl)}
                              aria-label={`افتح في الجدول ${name}`}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs sm:text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 rounded-lg transition-colors whitespace-nowrap"
                            >
                              <ArrowUpLeft className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>افتح في الجدول</span>
                            </button>
                            {item.qty > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  onStepQuantity(item.sheetId, item.sph, item.cyl, -1, 'sale')
                                }
                                aria-label={`بيع 1 ${name}`}
                                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs sm:text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
                              >
                                <ShoppingBag className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>بيع 1</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {results.length > 60 && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              تم عرض أول 60 نتيجة، حدد البحث أكثر لتقليص النتائج.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
