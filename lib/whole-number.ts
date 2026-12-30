import { normalizeCurrencyDigits } from '@/components/ui/CurrencyInput';

/** "1,000" and "١٬٠٠٠" give 1000. Anything that is not a whole number (10.5, -5, "10 قطعة", empty) gives null, never 0. */
export function wholeNumber(value: string) {
  const digits = normalizeCurrencyDigits(value);
  return /^[\d٠-٩۰-۹٬،,\s]+$/.test(value) && digits ? Number(digits) : null;
}

/** The same for a product sold by weight, which also takes grams: "1.25" and "١٫٢٥" give 1.25. */
export function quantityNumber(value: string, byWeight?: boolean | null) {
  if (!byWeight) return wholeNumber(value);
  const digits = normalizeCurrencyDigits(value);
  return /^[\d٠-٩۰-۹٬،,٫.\s]+$/.test(value) && /^(\d+(\.\d{0,3})?|\.\d{1,3})$/.test(digits) ? Number(digits) : null;
}
export const quantityHint = (byWeight?: boolean | null) => byWeight ? 'اكتب الوزن بالكيلو، مثلاً 1.25' : 'اكتب الكمية رقماً صحيحاً بدون كسور';
