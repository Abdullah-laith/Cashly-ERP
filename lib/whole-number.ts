import { normalizeCurrencyDigits } from '@/components/ui/CurrencyInput';

/** "1,000" and "١٬٠٠٠" give 1000. Anything that is not a whole number (10.5, -5, "10 قطعة", empty) gives null, never 0. */
export function wholeNumber(value: string) {
  const digits = normalizeCurrencyDigits(value);
  return /^[\d٠-٩۰-۹٬،,\s]+$/.test(value) && digits ? Number(digits) : null;
}
