// Keep in sync with public.normalize_customer_name / normalize_customer_phone in the database.
export function normalizeCustomerText(value: string | null | undefined): string {
  return (value || '')
    .normalize('NFKC')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toLocaleLowerCase('ar');
}

// One shape per Iraqi mobile: +964 770…, 00964 770…, 964770… and 770… all become 0770….
export function normalizeCustomerPhone(value: string | null | undefined): string {
  const digits = (value || '')
    .normalize('NFKC')
    .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/\D/g, '')
    .replace(/^00/, '');
  if (/^964\d{10}$/.test(digits)) return `0${digits.slice(3)}`;
  if (/^7\d{9}$/.test(digits)) return `0${digits}`;
  return digits;
}
