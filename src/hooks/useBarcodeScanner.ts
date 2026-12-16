import { useCallback, useEffect, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';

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
      'aztec',
      'codabar',
      'code_39',
      'code_93',
      'code_128',
      'data_matrix',
      'ean_8',
      'ean_13',
      'itf',
      'pdf417',
      'qr_code',
      'upc_a',
      'upc_e',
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

async function createZXingReader() {
  const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
    import('@zxing/browser'),
    import('@zxing/library'),
  ]);
  const reader = new BrowserMultiFormatReader();
  reader.setHints(
    new Map<typeof DecodeHintType[keyof typeof DecodeHintType], unknown>([
      [DecodeHintType.TRY_HARDER, true],
      [
        DecodeHintType.POSSIBLE_FORMATS,
        [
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
  return { reader, BrowserMultiFormatReader };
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

export function useBarcodeScanner(onCodeDetected: (code: string) => void) {
  const [scannerOpen, setScannerOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');

  const videoRef = useRef<HTMLVideoElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const onCodeDetectedRef = useRef(onCodeDetected);
  onCodeDetectedRef.current = onCodeDetected;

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

  const emitCode = useCallback((rawText: string) => {
    const now = Date.now();
    if (rawText === lastScanRef.current.code && now - lastScanRef.current.at < 1500) {
      return;
    }
    lastScanRef.current = { code: rawText, at: now };
    onCodeDetectedRef.current(rawText);
  }, []);

  useEffect(() => {
    if (!scannerOpen) {
      stopCamera();
      return;
    }

    let cancelled = false;
    let rafTimer: number | null = null;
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

      try {
        // Prioritize native BarcodeDetector so @zxing/browser is not instantiated unless needed.
        const nativeDetector = await createNativeBarcodeDetector();
        if (nativeDetector) {
          const stream = await navigator.mediaDevices.getUserMedia(constraints);
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          videoEl.srcObject = stream;
          await videoEl.play();
          setCameraReady(true);

          try {
            const allInputs = await navigator.mediaDevices.enumerateDevices();
            if (!cancelled) {
              setDevices(allInputs.filter((d) => d.kind === 'videoinput'));
            }
          } catch {
            // Ignore enumeration failure
          }

          let nativeFailures = 0;
          const detectFromCamera = async () => {
            if (cancelled) return;
            if (videoEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
              try {
                const found = await nativeDetector.detect(videoEl);
                nativeFailures = 0;
                if (!cancelled) {
                  const value = found.find((item) => item.rawValue)?.rawValue;
                  if (value) {
                    emitCode(value);
                    return;
                  }
                }
              } catch {
                nativeFailures += 1;
                if (nativeFailures >= 5) {
                  // Fall back to ZXing on this stream if native detection fails repeatedly
                  stopCamera();
                  await startZXingFallback();
                  return;
                }
              }
            }
            if (!cancelled) {
              rafTimer = window.setTimeout(() => void detectFromCamera(), 200);
            }
          };
          void detectFromCamera();
          return;
        }

        await startZXingFallback();
      } catch (err) {
        if (!cancelled) {
          setCameraError(getCameraErrorMessage(err));
        }
      }

      async function startZXingFallback() {
        const { reader, BrowserMultiFormatReader } = await createZXingReader();
        const controls = await reader.decodeFromConstraints(
          constraints,
          videoEl!,
          (result) => {
            if (cancelled || !result) return;
            emitCode(result.getText());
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
          // Ignore device enumeration failure
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      if (rafTimer !== null) window.clearTimeout(rafTimer);
      stopCamera();
    };
  }, [scannerOpen, selectedDeviceId, stopCamera, emitCode]);

  const cycleCamera = useCallback(() => {
    if (devices.length < 2) return;
    const idx = devices.findIndex((d) => d.deviceId === selectedDeviceId);
    const next = devices[(idx + 1) % devices.length];
    if (next) {
      setSelectedDeviceId(next.deviceId);
    }
  }, [devices, selectedDeviceId]);

  const scanImageFile = useCallback(async (file: File | undefined) => {
    if (!file) return;
    setCameraError('');
    const objectUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = objectUrl;
      await image.decode();

      let decodedText = '';
      const nativeDetector = await createNativeBarcodeDetector();
      if (nativeDetector) {
        try {
          decodedText = (await nativeDetector.detect(image)).find((item) => item.rawValue)?.rawValue || '';
        } catch {
          // Fallback to ZXing below
        }
      }

      if (!decodedText) {
        const { reader } = await createZXingReader();
        try {
          decodedText = (await reader.decodeFromImageElement(image)).getText();
        } catch {
          // Fall back to enlarged crops
        }

        const width = image.naturalWidth;
        const height = image.naturalHeight;
        const crops = [
          { x: 0, y: 0, w: width, h: height },
          { x: width * 0.04, y: height * 0.15, w: width * 0.92, h: height * 0.7 },
          { x: width * 0.08, y: height * 0.28, w: width * 0.84, h: height * 0.48 },
        ];

        for (const crop of decodedText ? [] : crops) {
          const scale = Math.min(3, Math.max(1, 1600 / crop.w));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(crop.w * scale);
          canvas.height = Math.round(crop.h * scale);
          const context = canvas.getContext('2d', { willReadFrequently: true });
          if (!context) continue;

          context.imageSmoothingEnabled = false;
          context.filter = 'none';
          context.drawImage(image, crop.x, crop.y, crop.w, crop.h, 0, 0, canvas.width, canvas.height);

          if (nativeDetector) {
            try {
              decodedText = (await nativeDetector.detect(canvas)).find((item) => item.rawValue)?.rawValue || '';
              if (decodedText) break;
            } catch {
              // Continue with ZXing
            }
          }

          try {
            decodedText = reader.decodeFromCanvas(canvas).getText();
            break;
          } catch {
            // Try contrast enhancement
          }

          context.filter = 'grayscale(1) contrast(1.6)';
          context.drawImage(image, crop.x, crop.y, crop.w, crop.h, 0, 0, canvas.width, canvas.height);
          try {
            decodedText = reader.decodeFromCanvas(canvas).getText();
            break;
          } catch {
            // Try Otsu binarization thresholds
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
            const variance =
              backgroundWeight * foregroundWeight * (meanBackground - meanForeground) ** 2;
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
              // Try adjacent threshold
            }
          }
          if (decodedText) break;
        }
      }

      if (!decodedText) throw new Error('No barcode found in image');
      onCodeDetectedRef.current(decodedText);
    } catch {
      setCameraError('تعذر قراءة باركود واضح من هذه الصورة. جرّب صورة أوضح أو أدخل الكود يدويًا.');
    } finally {
      URL.revokeObjectURL(objectUrl);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  }, []);

  return {
    scannerOpen,
    setScannerOpen,
    cameraError,
    setCameraError,
    cameraReady,
    devices,
    videoRef,
    imageInputRef,
    stopCamera,
    cycleCamera,
    scanImageFile,
  };
}
