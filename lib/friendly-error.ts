// Turns any error (Supabase/Postgres/network) into a clean Arabic message safe to show in the browser.
// Our own RAISE EXCEPTION texts are Arabic and pass through; raw DB text (English, SQL, constraint names) never does.
const RAW_DB = /violates|constraint|relation|column|syntax|function |permission denied|duplicate key|schema|row-level|null value|invalid input|PGRST|JWT/i;

export function friendlyError(error: unknown, fallback = 'حدث خطأ غير متوقع، حاول مرة أخرى'): string {
  const e = (typeof error === 'object' && error ? error : {}) as { message?: unknown; code?: unknown };
  const message = error instanceof Error ? error.message : typeof e.message === 'string' ? e.message : typeof error === 'string' ? error : '';
  const code = typeof e.code === 'string' ? e.code : '';
  if (/[؀-ۿ]/.test(message) && !RAW_DB.test(message)) return message;
  if (code === '23505') return 'هذا السجل موجود مسبقاً';
  if (code === '23514') return 'قيمة غير مسموحة في أحد الحقول، راجع المبلغ والتصنيف';
  if (code === '23503') return 'لا يمكن تنفيذ العملية لأن السجل مرتبط ببيانات أخرى';
  if (code === '42501' || /permission denied|row-level security/i.test(message)) return 'ليس لديك صلاحية لهذه العملية';
  if (/jwt|PGRST30/i.test(message + code)) return 'انتهت الجلسة، سجّل الدخول مرة أخرى';
  if (/failed to fetch|network/i.test(message)) return 'تعذر الاتصال بالخادم، تحقق من الإنترنت';
  return fallback;
}
