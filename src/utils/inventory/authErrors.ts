import type { AuthErrorDetails } from '../../types/inventory';

export function formatFirebaseAuthError(
  error: unknown,
  currentHostname = '',
): AuthErrorDetails {
  const rawMessage = error instanceof Error ? error.message : String(error || '');
  const objCode =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const matchedCode = rawMessage.match(/\((auth\/[a-z0-9-]+)\)/i)?.[1] || '';
  const code = objCode || matchedCode || 'auth/unknown';
  const domain = currentHostname.trim() || 'localhost';

  if (code === 'auth/unauthorized-domain' || rawMessage.includes('auth/unauthorized-domain')) {
    return {
      code: 'auth/unauthorized-domain',
      isUnauthorizedDomain: true,
      isPopupIssue: false,
      domain,
      message: `هذا النطاق (${domain}) غير مضاف بعد ضمن الدومينات المصرح لها في Firebase Authentication.`,
    };
  }

  if (code === 'auth/popup-blocked') {
    return {
      code,
      isUnauthorizedDomain: false,
      isPopupIssue: true,
      domain,
      message: 'تم حظر نافذة تسجيل الدخول المنبثقة. اسمح للنوافذ المنبثقة في المتصفح أو استخدم خيار إعادة التوجيه.',
    };
  }

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      code,
      isUnauthorizedDomain: false,
      isPopupIssue: true,
      domain,
      message:
        'تم إغلاق نافذة تسجيل الدخول قبل إتمام العملية (أو قام المتصفح/مانع الإعلانات بإغلاقها تلقائيًا).',
    };
  }

  if (code === 'auth/network-request-failed') {
    return {
      code,
      isUnauthorizedDomain: false,
      isPopupIssue: false,
      domain,
      message: 'تعذر الاتصال بخدمة المصادقة. تحقق من اتصالك بالإنترنت ثم أعد المحاولة.',
    };
  }

  return {
    code,
    isUnauthorizedDomain: false,
    isPopupIssue: false,
    domain,
    message: rawMessage || 'تعذر تسجيل الدخول عبر Google',
  };
}

export const PENDING_REDIRECT_AUTH_KEY = 'lens_pending_redirect_auth';
const REDIRECT_PENDING_TTL_MS = 5 * 60 * 1000;

export function shouldFlagRedirectSessionLost(
  pendingTimestampRaw: string | null,
  hasUser: boolean,
  nowMs = Date.now(),
): boolean {
  if (hasUser || !pendingTimestampRaw) return false;
  const startedAt = Number(pendingTimestampRaw);
  if (!Number.isFinite(startedAt) || startedAt <= 0) return false;
  return nowMs - startedAt <= REDIRECT_PENDING_TTL_MS && startedAt <= nowMs + 60_000;
}

export function buildRedirectBlockedAuthError(currentHostname = ''): AuthErrorDetails {
  const domain = currentHostname.trim() || 'localhost';
  return {
    code: 'auth/redirect-storage-blocked',
    isUnauthorizedDomain: false,
    isPopupIssue: true,
    isRedirectStorageBlocked: true,
    domain,
    message:
      'تم إتمام تسجيل الدخول في Google لكن المتصفح حظر استلام الجلسة بعد إعادة التوجيه (بسبب حظر تخزين الطرف الثالث). استخدم تسجيل الدخول عبر النافذة المنبثقة بدلاً من إعادة التوجيه.',
  };
}
