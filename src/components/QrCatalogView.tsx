import { useEffect, useMemo, useRef, useState } from 'react';
import { BrowserQRCodeSvgWriter } from '@zxing/browser';
import { Download, Printer, QrCode, Search } from 'lucide-react';
import type { InventoryData, SheetId } from '../types/inventory';
import { buildLensQRPayload, getLensQrCatalogItems, getOrderedSheetIds } from '../utils/inventoryLogic';

interface QrCatalogViewProps { data: InventoryData }
type QrItem = ReturnType<typeof getLensQrCatalogItems>[number];

type StickerTemplate = 'standard' | 'label-50x30' | 'label-38x25';

export function QrCatalogView({ data }: QrCatalogViewProps) {
  const [query, setQuery] = useState('');
  const [sheetFilter, setSheetFilter] = useState<SheetId | 'all'>('all');
  const [printTemplate, setPrintTemplate] = useState<StickerTemplate>('standard');
  const qrRefs = useRef(new Map<string, HTMLDivElement>());
  const sheets = useMemo(() => getOrderedSheetIds(data), [data]);

  // One QR per stocked measurement, across minus, plus, mix, and custom sheets.
  // Matrix convention is fixed: each row is SPH and each column is CYL.
  const items = useMemo<QrItem[]>(
    () => getLensQrCatalogItems({ sheets: data.sheets, sheetOrder: data.sheetOrder }),
    [data.sheets, data.sheetOrder],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return items.filter((item) => {
      if (sheetFilter !== 'all' && item.sheetId !== sheetFilter) return false;
      if (!needle) return true;
      return `${item.sheetName} ${item.sph} ${item.cyl}`.toLocaleLowerCase().includes(needle);
    });
  }, [items, query, sheetFilter]);

  useEffect(() => {
    const writer = new BrowserQRCodeSvgWriter();
    for (const item of filtered) {
      const target = qrRefs.current.get(item.key);
      if (!target) continue;
      const payload = buildLensQRPayload(item.sheetId, item.sph, item.cyl, item.sheetName);
      if (target.dataset.generated === payload) continue;
      try {
        const svg = writer.write(payload, 144, 144);
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', `QR ${item.sheetName} — row SPH ${item.sph} — column CYL ${item.cyl}`);
        svg.style.width = '100%';
        svg.style.height = 'auto';
        target.replaceChildren(svg);
        target.dataset.generated = payload;
      } catch {
        target.textContent = 'تعذر إنشاء QR';
      }
    }
  }, [filtered]);

  const setQrRef = (key: string) => (node: HTMLDivElement | null) => {
    if (node) qrRefs.current.set(key, node);
    else qrRefs.current.delete(key);
  };

  const downloadQr = (item: QrItem) => {
    const writer = new BrowserQRCodeSvgWriter();
    const svg = writer.write(buildLensQRPayload(item.sheetId, item.sph, item.cyl, item.sheetName), 512, 512);
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `QR-${item.sheetName}-SPH-${item.sph}-CYL-${item.cyl}.svg`.replace(/[^\w\-.\u0600-\u06FF]/g, '_');
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const isCompactLabel = printTemplate !== 'standard';
  const printGridClass =
    printTemplate === 'label-50x30'
      ? 'print:grid print:grid-cols-3 print:gap-1.5'
      : printTemplate === 'label-38x25'
        ? 'print:grid print:grid-cols-4 print:gap-1'
        : 'print:grid-cols-4 print:gap-2';
  const printCardSizeClass =
    printTemplate === 'label-50x30'
      ? 'qr-print-label-50x30'
      : printTemplate === 'label-38x25'
        ? 'qr-print-label-38x25'
        : '';

  return (
    <section className="space-y-4" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2"><QrCode className="w-6 h-6 text-blue-600" /> دليل QR للعدسات</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">كود مستقل لكل مقاس له رصيد متاح في جميع الصفحات: الموجب والسالب والـ Mix وأي صفحات إضافية. الصف SPH والعمود CYL، مع تضمين بيانات الصفحة والمقاس داخل QR.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="حجم ملصق الطباعة"
            value={printTemplate}
            onChange={(e) => setPrintTemplate(e.target.value as StickerTemplate)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs sm:text-sm"
          >
            <option value="standard">بطاقات قياسية (A4)</option>
            <option value="label-50x30">ملصق حراري 50×30 مم</option>
            <option value="label-38x25">ملصق حراري 38×25 مم</option>
          </select>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-white font-semibold hover:bg-blue-700"><Printer className="w-4 h-4" /> طباعة / حفظ PDF</button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-[1fr_220px] gap-3 print:hidden">
        <label className="relative block"><Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ابحث باسم الصفحة أو SPH أو CYL..." className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-3 pr-10 pl-3 outline-none focus:ring-2 focus:ring-blue-500" /></label>
        <select value={sheetFilter} onChange={(e) => setSheetFilter(e.target.value as SheetId | 'all')} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-3"><option value="all">كل صفحات العدسات</option>{sheets.map((id) => <option key={id} value={id}>{data.sheets[id]?.name || id}</option>)}</select>
      </div>

      <div className="flex flex-wrap gap-3 text-sm text-slate-600 dark:text-slate-300 print:hidden">
        <span className="rounded-lg bg-slate-100 dark:bg-slate-800 px-3 py-2">إجمالي المقاسات المتاحة (كل الصفحات): <b className="tabular-nums">{items.length}</b></span>
        <span className="rounded-lg bg-slate-100 dark:bg-slate-800 px-3 py-2">المعروض: <b className="tabular-nums">{filtered.length}</b></span>
      </div>

      {filtered.length ? <div className={`grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 ${printGridClass}`}>
        {filtered.map((item) => <article key={item.key} className={`print-avoid-break ${printCardSizeClass} rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 flex flex-col items-center text-center shadow-sm`}>
          <div className={`text-sm font-bold text-slate-900 dark:text-white ${isCompactLabel ? 'print:text-[10px] print:leading-tight' : ''}`}>{item.sheetName}</div>
          <div className={`mt-1 text-[11px] font-semibold text-blue-700 dark:text-blue-300 ${isCompactLabel ? 'print:hidden' : ''}`}>{item.sheetId === 'minus' ? 'سالب' : item.sheetId === 'plus' ? 'موجب' : item.sheetId === 'mix' ? 'Mix / مختلط' : 'صفحة إضافية'}</div>
          <div className={`mt-2 grid w-full grid-cols-2 gap-2 text-xs ${isCompactLabel ? 'print:mt-0.5 print:gap-1 print:text-[9px]' : ''}`} aria-label={`مقاسات العدسة: SPH ${item.sph} و CYL ${item.cyl}`}>
            <div className="flex min-w-0 items-center justify-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 print:bg-slate-50 print:border-slate-300 px-2 py-1.5 print:px-1 print:py-0.5">
              <span className="font-bold text-slate-600 dark:text-slate-300 print:text-slate-700">SPH:</span>
              <b dir="ltr" className="font-mono text-slate-900 dark:text-white print:text-slate-900">{item.sph}</b>
            </div>
            <div className="flex min-w-0 items-center justify-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 print:bg-slate-50 print:border-slate-300 px-2 py-1.5 print:px-1 print:py-0.5">
              <span className="font-bold text-slate-600 dark:text-slate-300 print:text-slate-700">CYL:</span>
              <b dir="ltr" className="font-mono text-slate-900 dark:text-white print:text-slate-900">{item.cyl}</b>
            </div>
          </div>
          <div ref={setQrRef(item.key)} className={`w-32 h-32 max-w-full my-2 bg-white p-1 rounded ${printTemplate === 'label-50x30' ? 'print:w-16 print:h-16 print:my-0.5 print:p-0' : printTemplate === 'label-38x25' ? 'print:w-12 print:h-12 print:my-0.5 print:p-0' : ''}`} />
          <div className={`text-xs text-slate-600 dark:text-slate-300 ${isCompactLabel ? 'print:hidden' : ''}`}>الكمية المتاحة: <b className="tabular-nums">{item.qty}</b></div>
          <button type="button" onClick={() => downloadQr(item)} className="mt-2 inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 print:hidden"><Download className="w-3.5 h-3.5" /> تنزيل QR</button>
        </article>)}
      </div> : <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center text-slate-500">لا توجد عدسات بكميات متاحة تطابق البحث الحالي.</div>}
    </section>
  );
}
