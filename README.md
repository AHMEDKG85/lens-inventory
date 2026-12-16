# مخزن العدسات — Lens Inventory

تطبيق ويب عربي متكامل (RTL + Dark Mode + PWA) لإدارة مخزون العدسات البصرية بنظام **SPH / CYL** مع دعم العمل دون إنترنت والمزامنة السحابية عبر Firebase.

## المزايا الرئيسية
- **جداول مقاسات العدسات**: صفحات أساسية (`(-) B-N`، `(+) B-N`، `MIX`) وإمكانية إنشاء صفحات مخصصة وإدارة محاور SPH و CYL والتنقل بلوحة المفاتيح.
- **أنواع الحركات والتراجع (Undo)**: التمييز بين البيع (`sale`) والتصحيح (`correction`) والتلف (`damaged`) واستلام البضاعة (`receive`) ومرتجع العميل (`return`)، مع شريط تراجع فوري لمدة 8 ثوانٍ.
- **الخلصانة ونواقص المخزون**: رصد تلقائي للعدسات المنتهية، تنبيهات انخفاض المخزون مع أيام التغطية، وقائمة طلب شراء جاهزة للتصدير أو النسخ.
- **البحث السريع ومسح الباركود/QR**: مسح بالكاميرا (أولوية للمحرك الأصلي `BarcodeDetector` مع بديل `@zxing/browser`)، ربط الباركود التجاري بالمقاسات، ودليل طباعة ملصقات QR.
- **الإحصائيات والتقارير**: ترند آخر 30 يومًا، أكثر العدسات مبيعًا، قائمة العدسات الراكدة، وأرشفة الملخصات الشهرية للفترات الأقدم من 90 يومًا.
- **جلسات الجرد**: فتح جلسة جرد لمقارنة الرصيد الدفتري بالفعلي وتطبيق الفروقات كحركات تصحيح مع سجل تاريخي.
- **المزامنة السحابية والنسخ الاحتياطي**: مزامنة تفاضلية بالخلية (`FieldPath` و`increment` و`deleteField`)، كشف تعارض أول تسجيل دخول، وتصدير/استيراد JSON و CSV متوافق مع Excel.

## التشغيل المحلي

```bash
npm install
npm run dev
```

سيعمل التطبيق على `http://localhost:3000`.

### الأوامر المتاحة
- `npm run typecheck`: فحص TypeScript الصارم (`strict: true`).
- `npm run lint`: فحص الكود وقواعد Firestore عبر ESLint.
- `npm test`: تشغيل جميع اختبارات الوحدة.
- `npm run build`: بناء نسخة الإنتاج والـ PWA داخل `dist/`.
- `npm run test:rules`: تشغيل اختبارات قواعد أمان Firestore (يتطلب محاكي Firestore مع Java).

## متغيرات البيئة (`.env`)
راجع `.env.example`:
- `DISABLE_HMR`: اجعلها `false` في التطوير العادي.
- `VITE_RECAPTCHA_SITE_KEY` *(اختياري)*: مفتاح reCAPTCHA v3 لتفعيل **Firebase App Check** تلقائيًا لحماية Firestore و Auth.

## إعداد ونشر Firebase
يقرأ التطبيق إعدادات المشروع من `firebase-applet-config.json`. عند نشر قواعد الأمان والفهارس على مشروع Firebase:

```bash
firebase deploy --only firestore:rules,firestore:indexes
```

تأكد كذلك من:
1. إضافة نطاق الاستضافة (مثل Vercel / Netlify / localhost) إلى **Authorized domains** في Firebase Authentication.
2. تفعيل **App Check** في لوحة تحكم Firebase عند ضبط `VITE_RECAPTCHA_SITE_KEY`.
3. نشر الفهرس المركّب في `firestore.indexes.json` (`sales`: `ownerId` + `recordedAtMs`) لضمان عمل استعلام آخر 90 يومًا بسرعة.

## النشر (Vercel / Netlify)
ملفات التوجيه والتهيئة مرفقة في `vercel.json` و `netlify.toml` لدعم تطبيق SPA وملفات الخدمة (Service Worker). أمر البناء هو `npm run build` ومجلد الإخراج هو `dist`.

## هيكل المشروع
- `src/types/inventory.ts`: تعريفات الأنواع الأساسية.
- `src/utils/inventory/`: وحدات المنطق المقسمة (الصفحات، الكميات، الباركود، أخطاء الدخول، المزامنة، التقارير، الإحصائيات، النسخ الاحتياطي، الجرد).
- `src/utils/inventoryLogic.ts`: واجهة التصدير الموحدة لوحدات المنطق.
- `src/state/inventoryReducer.ts`: مخزن الحالة المتسلسل لمنع تعارض التعديلات السريعة وتوفير التراجع.
- `src/services/cloudSync.ts` و `src/services/cloudDiff.ts`: خدمات المزامنة السحابية التفاضلية.
- `src/hooks/`: خطافات الشبكة والتثبيت ومسح الباركود بالكاميرا.
- `src/components/`: مكونات الواجهة العربية (الجداول، البحث، الجرد، الإحصائيات، الخلصانة، QR، السحابة).
- `firestore.rules` و `firestore.rules.test.ts` و `security_spec.md`: قواعد الأمان ومواصفاتها واختباراتها.
