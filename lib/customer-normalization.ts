export function normalizeCustomerText(value: string | null | undefined): string {
  return (value || '')
    .normalize('NFKC')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toLocaleLowerCase('ar');
}

export function normalizeCustomerPhone(value: string | null | undefined): string {
  return (value || '')
    .normalize('NFKC')
    .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/\s+/g, '')
    .trim();
}
