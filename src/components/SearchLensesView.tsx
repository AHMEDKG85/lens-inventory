import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BrowserMultiFormatReader,
  BrowserQRCodeSvgWriter,
  type IScannerControls,
} from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import {
  AlertTriangle,
  ArrowUpLeft,
  Camera,
  CheckCircle2,
  Download,
  ImageUp,
  Link2,
  Minus,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import type { InventoryData, SheetId } from '../types/inventory';
import {
  buildLensQRPayload,
  cellKey,
  DEFAULT_SHEET_THRESHOLD,
  formatLensName,
  getOrderedSheetIds,
  normalizeBarcodeValue,
  resolveBarcodeLookup,
  sanitizeLowThresholds,
  searchLenses,
} from '../utils/inventoryLogic';

interface SearchLensesViewProps {
  data: InventoryData;
  onJumpToCell: (sheetId: SheetId, sph: string, cyl: string) => void;
  onQuickSellOne: (sheetId: SheetId, sph: string, cyl: string, currentQty: number) => void;
  onSetQuantity: (sheetId: SheetId, sph: string, cyl: string, nextQty: number) => void;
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

interface NativeBarcodeResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement): Promise<NativeBarcodeResult[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

async function createNativeBarcodeDetector(): Promise<NativeBarcodeDetector | null> {
  const Detector = (globalThis as typeof globalThis & {
    BarcodeDetector?: NativeBarcodeDetectorConstructor;
  }).BarcodeDetector;
  if (!Detector) return null;

  try {
    const desiredFormats = [
      'aztec', 'codabar', 'code_39', 'code_93', 'code_128', 'data_matrix',
      'ean_8', 'ean_13', 'itf', 'pdf417', 'qr_code', 'upc_a', 'upc_e',
    ];
    const supported = await Detector.getSupportedFormats?.();
    const formats = supported?.length
      ? desiredFormats.filter((format) => supported.includes(format))
      : undefined;
    if (formats && formats.length === 0) return null;
    return new Detector(formats ? { formats } : undefined);
  } catch {
    return null;
  }
}

function createZXingReader(): BrowserMultiFormatReader {
  const reader = new BrowserMultiFormatReader();
  reader.setHints(
    new Map<DecodeHintType, any>([
      [DecodeHintType.TRY_HARDER, true],
      [
        DecodeHintType.POSSIBLE_FORMATS,
        [
          // The supplied lens package label uses Code 39, so try it first.
          BarcodeFormat.CODE_39,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_93,
          BarcodeFormat.CODABAR,
          BarcodeFormat.ITF,
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.QR_CODE,
          BarcodeFormat.DATA_MATRIX,
          BarcodeFormat.PDF_417,
          BarcodeFormat.AZTEC,
          BarcodeFormat.MICRO_QR_CODE,
          BarcodeFormat.MAXICODE,
          BarcodeFormat.RSS_14,
          BarcodeFormat.RSS_EXPANDED,
        ],
      ],
    ]),
  );
  return reader;
}

function getCameraErrorMessage(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  const msg = err instanceof Error ? err.message : String(err || '');

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /permission/i.test(msg)) {
    return 'تم رفض إذن الكاميرا. اسمح للمتصفح بالوصول إلى الكاميرا ثم أعد المحاولة، أو استخدم خيار مسح صورة أو الإدخال اليدوي.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'لم يتم العثور على كاميرا متصلة بهذا الجهاز. يمكنك مسح باركود من صورة أو إدخال الكود يدويًا.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'الكاميرا مستخدمة حاليًا بواسطة تطبيق آخر. أغلقه ثم أعد المحاولة.';
  }
  return 'تعذر تشغيل الكاميرا حاليًا. يمكنك مسح باركود من صورة أو إدخال الكود يدويًا.';
}

export function SearchLensesView({
  data,
  onJumpToCell,
  onQuickSellOne,
  onSetQuantity,
  onLinkBarcode,
  onUnlinkBarcode,
}: SearchLensesViewProps) {
  const [sphQuery, setSphQuery] = useState('');
  const [cylQuery, setCylQuery] = useState('');
  const [sheetFilter, setSheetFilter] = useState<SheetId | 'all'>('all');

  const [scannerOpen, setScannerOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [manualBarcode, setManualBarcode] = useState('');
  const [scanFeedback, setScanFeedback] = useState('');

  const orderedSheetIds = useMemo(() => getOrderedSheetIds(data), [data]);
  const defaultSheetId = orderedSheetIds[0] || 'minus';

  const [selectedLens, setSelectedLens] = useState<SelectedLensTarget | null>(null);
  const [qtyDraft, setQtyDraft] = useState('');
  const [qtyNotice, setQtyNotice] = useState('');
  const [showQrSticker, setShowQrSticker] = useState(false);

  const [unlinkedCode, setUnlinkedCode] = useState('');
  const [linkSheet, setLinkSheet] = useState<SheetId>(defaultSheetId);
  const [linkSph, setLinkSph] = useState(() => data.sheets[defaultSheetId]?.rows[0] || 'plano');
  const [linkCyl, setLinkCyl] = useState(() => data.sheets[defaultSheetId]?.cols[0] || 'plano');
  const [linkError, setLinkError] = useState('');

  const videoRef = useRef<HTMLVideoElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const qrContainerRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const dataRef = useRef(data);
  dataRef.current = data;

  const hasQuery = sphQuery.trim().length > 0 || cylQuery.trim().length > 0;

  const results = useMemo(
    () => searchLenses(data, sphQuery, cylQuery, sheetFilter),
    [data, sphQuery, cylQuery, sheetFilter],
  );

  const stopCamera = useCallback(() => {
    if (controlsRef.current) {
      try {
        controlsRef.current.stop();
      } catch {
        // Ignore stop cleanup errors
      }
      controlsRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      for (const track of stream.getTracks()) {
        track.stop();
      }
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  const handleResolvedCode = useCallback(
    (rawCode: string) => {
      const code = normalizeBarcodeValue(rawCode);
      if (!code) return;

      const lookup = resolveBarcodeLookup(dataRef.current, code);
      setManualBarcode(code);
      setQtyNotice('');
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
        setQtyDraft(String(lookup.qty));
        setSheetFilter(lookup.sheetId);
        setSphQuery(lookup.sph);
        setCylQuery(lookup.cyl);
        setScanFeedback(`تم التعرف على الكود: ${lookup.code}`);
        stopCamera();
        setScannerOpen(false);
      } else if (lookup.kind === 'unlinked') {
        setSelectedLens(null);
        setUnlinkedCode(lookup.code);
        const fallbackSheet = getOrderedSheetIds(dataRef.current)[0] || 'minus';
        setLinkSheet(fallbackSheet);
        setLinkSph(dataRef.current.sheets[fallbackSheet]?.rows[0] || 'plano');
        setLinkCyl(dataRef.current.sheets[fallbackSheet]?.cols[0] || 'plano');
        setScanFeedback(`تم مسح الكود (${lookup.code}) — غير مرتبط بمقاس بعد`);
        stopCamera();
        setScannerOpen(false);
      }
    },
    [stopCamera],
  );

  useEffect(() => {
    if (!scannerOpen) {
      stopCamera();
      return;
    }

    let cancelled = false;
    setCameraError('');
    setCameraReady(false);

    const startScanner = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setCameraError('المتصفح الحالي لا يدعم تشغيل الكاميرا مباشرة. استخدم مسح صورة أو الإدخال اليدوي.');
        return;
      }

      const reader = createZXingReader();
      try {
        const videoEl = videoRef.current;
        if (!videoEl) return;

        const constraints: MediaStreamConstraints = {
          audio: false,
          video: selectedDeviceId
            ? {
                deviceId: { exact: selectedDeviceId },
                width: { ideal: 1920 },
                height: { ideal: 1080 },
              }
            : {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1920 },
                height: { ideal: 1080 },
              },
        };

        const controls = await reader.decodeFromConstraints(
          constraints,
          videoEl,
          (result) => {
            if (cancelled || !result) return;
            const text = result.getText();
            const now = Date.now();
            if (
              text === lastScanRef.current.code &&
              now - lastScanRef.current.at < 1500
            ) {
              return;
            }
            lastScanRef.current = { code: text, at: now };
            handleResolvedCode(text);
          },
        );

        if (cancelled) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
        setCameraReady(true);

        try {
          const allVideoDevices = await BrowserMultiFormatReader.listVideoInputDevices();
          if (!cancelled) {
            setDevices(allVideoDevices);
          }
        } catch {
          // Ignore device enumeration failure when permission was granted via constraints
        }

        const nativeDetector = await createNativeBarcodeDetector();
        if (nativeDetector) {
          const detectFromCamera = async () => {
            if (cancelled) return;
            const video = videoRef.current;
            if (video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
              try {
                const found = await nativeDetector.detect(video);
                if (!cancelled) {
                  const value = found.find((item) => item.rawValue)?.rawValue;
                  if (value) {
                    handleResolvedCode(value);
                    return;
                  }
                }
              } catch {
                // Keep ZXing active if the native detector cannot read this frame.
              }
            }
            if (!cancelled) window.setTimeout(() => void detectFromCamera(), 250);
          };
          void detectFromCamera();
        }
      } catch (err) {
        if (!cancelled) {
          setCameraError(getCameraErrorMessage(err));
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [scannerOpen, selectedDeviceId, handleResolvedCode, stopCamera]);

  const activeLensDetails = useMemo(() => {
    if (!selectedLens) return null;
    const sheet = data.sheets[selectedLens.sheetId];
    if (!sheet) return null;
    const qty = sheet.q[cellKey(selectedLens.sph, selectedLens.cyl)] || 0;
    const isFinished = data.finished.some(
      (f) =>
        f.s === selectedLens.sheetId &&
        f.r === selectedLens.sph &&
        f.c === selectedLens.cyl,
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

  useEffect(() => {
    if (activeLensDetails) {
      setQtyDraft(String(activeLensDetails.qty));
    } else {
      setShowQrSticker(false);
    }
  }, [
    activeLensDetails?.sheetId,
    activeLensDetails?.sph,
    activeLensDetails?.cyl,
    activeLensDetails?.qty,
  ]);

  const qrPayload = useMemo(() => {
    if (!activeLensDetails) return '';
    return buildLensQRPayload(
      activeLensDetails.sheetId,
      activeLensDetails.sph,
      activeLensDetails.cyl,
    );
  }, [activeLensDetails]);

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
    svgEl.setAttribute('aria-label', `رمز QR للعدسة ${activeLensDetails?.sheetName || ''} ${activeLensDetails?.sph || ''} / ${activeLensDetails?.cyl || ''}`);
    svgEl.style.width = '168px';
    svgEl.style.height = '168px';
    el.replaceChildren(svgEl);
  }, [showQrSticker, qrPayload, activeLensDetails?.sheetName, activeLensDetails?.sph, activeLensDetails?.cyl]);

  const handleDownloadQrSvg = () => {
    if (!qrPayload || !activeLensDetails) return;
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
    anchor.download = `lens-qr-${activeLensDetails.sheetId}-${activeLensDetails.sph}-${activeLensDetails.cyl}.svg`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleCycleCamera = () => {
    if (devices.length < 2) return;
    const idx = devices.findIndex((d) => d.deviceId === selectedDeviceId);
    const next = devices[(idx + 1) % devices.length];
    if (next) {
      setSelectedDeviceId(next.deviceId);
    }
  };

  const handleImageScan = async (file: File | undefined) => {
    if (!file) return;
    setCameraError('');
    const objectUrl = URL.createObjectURL(file);
    try {
      const reader = createZXingReader();
      const image = new Image();
      image.src = objectUrl;
      await image.decode();

      const width = image.naturalWidth;
      const height = image.naturalHeight;
      let decodedText = '';
      const nativeDetector = await createNativeBarcodeDetector();
      if (nativeDetector) {
        try {
          decodedText = (await nativeDetector.detect(image)).find((item) => item.rawValue)?.rawValue || '';
        } catch {
          // Continue with ZXing when the browser detector cannot process this photo.
        }
      }
      try {
        if (!decodedText) decodedText = (await reader.decodeFromImageElement(image)).getText();
      } catch {
        // Fall back to targeted, enlarged crops for photos with a small label.
      }

      const crops = [
        { x: 0, y: 0, w: width, h: height },
        { x: width * 0.04, y: height * 0.15, w: width * 0.92, h: height * 0.7 },
        { x: width * 0.08, y: height * 0.28, w: width * 0.84, h: height * 0.48 },
      ];
      for (const crop of decodedText ? [] : crops) {
        // Nearest-neighbor enlargement keeps narrow barcode bars crisp.
        const scale = Math.min(3, Math.max(1, 1600 / crop.w));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(crop.w * scale);
        canvas.height = Math.round(crop.h * scale);
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) continue;

        context.imageSmoothingEnabled = false;
        context.filter = 'none';
        context.drawImage(
          image,
          crop.x,
          crop.y,
          crop.w,
          crop.h,
          0,
          0,
          canvas.width,
          canvas.height,
        );
        if (nativeDetector) {
          try {
            decodedText = (await nativeDetector.detect(canvas)).find((item) => item.rawValue)?.rawValue || '';
            if (decodedText) break;
          } catch {
            // Continue with ZXing for browsers with limited native format support.
          }
        }
        try {
          decodedText = reader.decodeFromCanvas(canvas).getText();
          break;
        } catch {
          // Try contrast and binary versions before moving to another crop.
        }

        context.filter = 'grayscale(1) contrast(1.6)';
        context.drawImage(
          image,
          crop.x,
          crop.y,
          crop.w,
          crop.h,
          0,
          0,
          canvas.width,
          canvas.height,
        );
        try {
          decodedText = reader.decodeFromCanvas(canvas).getText();
          break;
        } catch {
          // Use thresholded copies to recover faded or low-contrast print.
        }

        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const histogram = new Uint32Array(256);
        const luminance = new Uint8Array(pixels.width * pixels.height);
        for (let i = 0, p = 0; i < pixels.data.length; i += 4, p += 1) {
          const value = Math.round(
            0.299 * pixels.data[i] + 0.587 * pixels.data[i + 1] + 0.114 * pixels.data[i + 2],
          );
          luminance[p] = value;
          histogram[value] += 1;
        }

        const total = luminance.length;
        let sum = 0;
        for (let i = 0; i < histogram.length; i += 1) sum += i * histogram[i];
        let backgroundWeight = 0;
        let backgroundSum = 0;
        let bestVariance = -1;
        let threshold = 128;
        for (let i = 0; i < histogram.length; i += 1) {
          backgroundWeight += histogram[i];
          if (backgroundWeight === 0) continue;
          const foregroundWeight = total - backgroundWeight;
          if (foregroundWeight === 0) break;
          backgroundSum += i * histogram[i];
          const meanBackground = backgroundSum / backgroundWeight;
          const meanForeground = (sum - backgroundSum) / foregroundWeight;
          const variance = backgroundWeight * foregroundWeight * (meanBackground - meanForeground) ** 2;
          if (variance > bestVariance) {
            bestVariance = variance;
            threshold = i;
          }
        }

        for (const cutoff of [Math.max(0, threshold - 18), threshold, Math.min(255, threshold + 18)]) {
          for (let p = 0, i = 0; p < luminance.length; p += 1, i += 4) {
            const value = luminance[p] < cutoff ? 0 : 255;
            pixels.data[i] = value;
            pixels.data[i + 1] = value;
            pixels.data[i + 2] = value;
            pixels.data[i + 3] = 255;
          }
          context.putImageData(pixels, 0, 0);
          try {
            decodedText = reader.decodeFromCanvas(canvas).getText();
            break;
          } catch {
            // Try a nearby threshold; blurred bars can have soft edges.
          }
        }
        if (decodedText) break;
      }
      if (!decodedText) throw new Error('No barcode found in image');
      handleResolvedCode(decodedText);
    } catch {
      setCameraError('تعذر قراءة باركود واضح من هذه الصورة. جرّب صورة أوضح أو أدخل الكود يدويًا.');
    } finally {
      URL.revokeObjectURL(objectUrl);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const handleSaveDirectQty = () => {
    if (!activeLensDetails) return;
    const parsed = Number.parseInt(qtyDraft.trim(), 10);
    const nextQty = Math.max(0, Number.isNaN(parsed) ? 0 : parsed);
    onSetQuantity(
      activeLensDetails.sheetId,
      activeLensDetails.sph,
      activeLensDetails.cyl,
      nextQty,
    );
    setQtyDraft(String(nextQty));
    setQtyNotice(
      nextQty === 0
        ? 'تم تحديث الكمية إلى 0 (نُقلت العدسة إلى الخلصانة).'
        : `تم تحديث الكمية مباشرة إلى ${nextQty} قطعة.`,
    );
  };

  const handleStepQty = (delta: number) => {
    if (!activeLensDetails) return;
    const nextQty = Math.max(0, activeLensDetails.qty + delta);
    onSetQuantity(
      activeLensDetails.sheetId,
      activeLensDetails.sph,
      activeLensDetails.cyl,
      nextQty,
    );
    setQtyDraft(String(nextQty));
    setQtyNotice(
      nextQty === 0
        ? 'تم تحديث الكمية إلى 0 (نُقلت العدسة إلى الخلصانة).'
        : `تم تحديث الكمية مباشرة إلى ${nextQty} قطعة.`,
    );
  };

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
    setQtyNotice(`تم ربط الباركود (${linked}) بهذا المقاس بنجاح.`);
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
            setCameraError('');
            setScannerOpen((prev) => !prev);
          }}
          aria-expanded={scannerOpen}
          aria-label="مسح QR أو باركود بالكاميرا"
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            scannerOpen
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
              : 'bg-blue-600 hover:bg-blue-700 text-white'
          }`}
        >
          <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{scannerOpen ? 'إغلاق الماسح' : 'مسح QR / باركود بالكاميرا'}</span>
        </button>
      </div>

      {/* Camera QR & Barcode Scanner Panel */}
      {scannerOpen && (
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
              {devices.length > 1 && (
                <button
                  type="button"
                  onClick={handleCycleCamera}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>تبديل الكاميرا</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setScannerOpen(false)}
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
              <video
                ref={videoRef}
                muted
                playsInline
                autoPlay
                className="w-full h-full object-cover"
              />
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
                onClick={() => {
                  setCameraError('');
                  setScannerOpen(false);
                  window.requestAnimationFrame(() => setScannerOpen(true));
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-md hover:bg-amber-100/60 dark:hover:bg-amber-900/40 transition-colors shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>إعادة المحاولة</span>
              </button>
            </div>
          )}

          {/* Image File Decode & Manual/USB Scanner Fallback */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex-1 flex items-center gap-2">
              <input
                type="text"
                dir="ltr"
                aria-label="إدخال كود QR أو باركود يدويًا"
                value={manualBarcode}
                onChange={(e) => setManualBarcode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleResolvedCode(manualBarcode);
                }}
                placeholder='أو أدخل كود QR / باركود (مثال: 6221034567890 أو -b.n 1.25/0.50)'
                className="w-full px-3 py-2 text-xs sm:text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={() => handleResolvedCode(manualBarcode)}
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
                onChange={(e) => void handleImageScan(e.target.files?.[0])}
              />
            </div>
          </div>
        </div>
      )}

      {/* Unlinked Commercial Barcode Mapping Card */}
      {unlinkedCode && (
        <div
          aria-label="ربط باركود جديد بعدسة"
          className="bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-xl p-4 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-slate-100">
                <Link2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                <span>باركود غير مربوط بعد:</span>
                <span dir="ltr" className="font-mono px-2 py-0.5 text-xs bg-slate-100 dark:bg-slate-800 rounded">
                  {unlinkedCode}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                اختر نوع ومقاس العدسة لربطه بهذا الباركود مرة واحدة، وبعدها سيفتح تفاصيل العدسة وتحديث الكمية فور مسحه.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setUnlinkedCode('')}
              aria-label="إغلاق ربط الباركود"
              className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div className="space-y-1">
              <label htmlFor="link-sheet" className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                النوع
              </label>
              <select
                id="link-sheet"
                value={linkSheet}
                onChange={(e) => {
                  const nextSheet = e.target.value as SheetId;
                  setLinkSheet(nextSheet);
                  const rows = data.sheets[nextSheet].rows;
                  const cols = data.sheets[nextSheet].cols;
                  if (!rows.includes(linkSph)) setLinkSph(rows[0] || 'plano');
                  if (!cols.includes(linkCyl)) setLinkCyl(cols[0] || 'plano');
                }}
                className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
              >
                {orderedSheetIds.map((id) => (
                  <option key={id} value={id}>
                    {data.sheets[id]?.name || id}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="link-sph" className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                SPH
              </label>
              <select
                id="link-sph"
                dir="ltr"
                value={linkSph}
                onChange={(e) => setLinkSph(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
              >
                {(data.sheets[linkSheet]?.rows || ['plano']).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="link-cyl" className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                CYL
              </label>
              <select
                id="link-cyl"
                dir="ltr"
                value={linkCyl}
                onChange={(e) => setLinkCyl(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
              >
                {(data.sheets[linkSheet]?.cols || ['plano']).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={handleLinkSubmit}
              className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
            >
              ربط الباركود وفتح العدسة
            </button>
          </div>

          {linkError && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {linkError}
            </p>
          )}
        </div>
      )}

      {/* Quick Lens Details & Direct Quantity Card */}
      {activeLensDetails && (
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
                  {formatLensName(
                    activeLensDetails.sheetName,
                    activeLensDetails.sph,
                    activeLensDetails.cyl,
                  )}
                </h2>
                {activeLensDetails.qty > 0 ? (
                  activeLensDetails.isLow ? (
                    <span className="px-2 py-0.5 text-xs font-semibold rounded-md bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                      مخزون منخفض ({activeLensDetails.qty} / {activeLensDetails.threshold})
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 text-xs font-semibold rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      متوفر ({activeLensDetails.qty})
                    </span>
                  )
                ) : activeLensDetails.isFinished ? (
                  <span className="px-2 py-0.5 text-xs font-semibold rounded-md bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800">
                    خلصانة (0)
                  </span>
                ) : (
                  <span className="px-2 py-0.5 text-xs font-semibold rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    غير مسجلة (0)
                  </span>
                )}
              </div>

              {(scanFeedback || activeLensDetails.barcodeCode) && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  {scanFeedback && <span>{scanFeedback}</span>}
                  {activeLensDetails.barcodeCode && activeLensDetails.barcodeSource === 'mapping' && (
                    <button
                      type="button"
                      onClick={() => {
                        onUnlinkBarcode(activeLensDetails.barcodeCode!);
                        setSelectedLens((prev) =>
                          prev ? { ...prev, barcodeCode: undefined, barcodeSource: undefined } : null,
                        );
                        setScanFeedback('');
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
                onClick={() =>
                  onJumpToCell(
                    activeLensDetails.sheetId,
                    activeLensDetails.sph,
                    activeLensDetails.cyl,
                  )
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs sm:text-sm font-medium border border-slate-200 dark:border-slate-700 hover:border-blue-500 rounded-lg transition-colors whitespace-nowrap"
              >
                <ArrowUpLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>افتح في الجدول</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedLens(null);
                  setShowQrSticker(false);
                  setQtyNotice('');
                  setScanFeedback('');
                }}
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
                disabled={activeLensDetails.qty <= 0}
                onClick={() => handleStepQty(-1)}
                aria-label="إنقاص قطعة واحدة"
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors"
              >
                <Minus className="w-4 h-4" aria-hidden="true" />
              </button>

              <input
                type="number"
                min={0}
                inputMode="numeric"
                aria-label="الكمية المباشرة للعدسة"
                value={qtyDraft}
                onChange={(e) => setQtyDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveDirectQty();
                }}
                className="w-20 px-2.5 py-1.5 text-center text-sm font-mono font-semibold tabular-nums bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-blue-500"
              />

              <button
                type="button"
                onClick={() => handleStepQty(1)}
                aria-label="زيادة قطعة واحدة"
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={handleSaveDirectQty}
                className="px-3.5 py-1.5 text-xs sm:text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors whitespace-nowrap"
              >
                حفظ الكمية
              </button>
            </div>

            <div className="text-xs text-slate-500 dark:text-slate-400">
              {data.saleMode
                ? 'وضع البيع مفعّل: تقليل الكمية يُسجّل تلقائيًا كمبيعات.'
                : 'وضع الجرد فقط: تعديل الكمية لا يُسجّل مبيعات.'}
            </div>
          </div>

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
                                setQtyNotice('');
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
                                  onQuickSellOne(item.sheetId, item.sph, item.cyl, item.qty)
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
