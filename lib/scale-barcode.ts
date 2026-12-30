// The sticker a shop scale prints: 13 digits starting with 2, holding the product number and the weight or the price.
//   2 PPPPPP VVVVV C      P product number, V grams (or price), C check digit
// Scales differ in how many of the first digits are the number, so the longest that matches a product wins.
type Item = { by_weight?: boolean | null; sku?: string | null; code?: string | null };
export type ScaleValue = 'weight' | 'price';

const checkDigit = (code: string) =>
  (10 - ([...code.slice(0, 12)].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10)) % 10;
const plain = (value?: string | null) => (value || '').trim().replace(/^0+(?=\d)/, '');

export function readScaleBarcode<T extends Item>(raw: string, products: T[], value: ScaleValue, decimals: number, priceOf: (product: T) => number) {
  const code = raw.trim();
  if (!/^2\d{12}$/.test(code) || checkDigit(code) !== Number(code[12])) return null;
  const amount = Number(code.slice(7, 12));
  for (const number of [code.slice(0, 7), code.slice(1, 7), code.slice(2, 7)]) {
    const key = plain(number);
    const product = key === '0' ? undefined : products.find(item => item.by_weight && [item.sku, item.code].some(text => plain(text) === key));
    if (!product) continue;
    const price = priceOf(product);
    const qty = value === 'weight' ? amount / 1000 : price > 0 ? Math.round(amount / 10 ** decimals / price * 1000) / 1000 : 0;
    return { product, qty };
  }
  return null;
}
