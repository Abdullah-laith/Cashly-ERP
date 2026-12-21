export type PaperSize = 'A4' | '58' | '80';
export function paperSize(): PaperSize {
  try {
    const size = localStorage.getItem('cashly-paper');
    if (size === '58' || size === '80') return size;
  } catch {
    /* Printing still works without storage. */
  }
  return 'A4';
}
