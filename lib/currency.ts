'use client';
import { useSyncExternalStore } from 'react';

// perUsd is only a rough guide: it decides which side of a pair is "stronger" and pre-fills a rate.
export const CURRENCIES = [
  { code: 'IQD', name: 'الدينار العراقي', symbol: 'د.ع', decimals: 0, perUsd: 1310 },
  { code: 'USD', name: 'الدولار الأمريكي', symbol: '$', decimals: 2, perUsd: 1 },
  { code: 'EUR', name: 'اليورو', symbol: '€', decimals: 2, perUsd: 0.92 },
  { code: 'TRY', name: 'الليرة التركية', symbol: '₺', decimals: 2, perUsd: 34 },
  { code: 'SAR', name: 'الريال السعودي', symbol: 'ر.س', decimals: 2, perUsd: 3.75 },
  { code: 'AED', name: 'الدرهم الإماراتي', symbol: 'د.إ', decimals: 2, perUsd: 3.67 },
  { code: 'GBP', name: 'الجنيه الإسترليني', symbol: '£', decimals: 2, perUsd: 0.79 },
] as const;
const info = (code: string) => CURRENCIES.find(item => item.code === code);

let currency = 'IQD';
const listeners = new Set<() => void>();
export function setSystemCurrency(value: string) {
  const next = /^[A-Z]{3}$/.test(value) ? value : 'IQD';
  if (currency === next) return;
  currency = next;
  listeners.forEach(listener => listener());
}
export function getSystemCurrency() { return currency; }
export function currencySymbol(code = currency) { return info(code)?.symbol || code; }
export function currencyDecimals(code = currency) { return info(code)?.decimals ?? 2; }
export function formatMoney(value: number, code = currency) {
  return `${Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: currencyDecimals(code) })} ${currencySymbol(code)}`;
}

/** Rates are stored as "weaker per 1 stronger" (1500 for IQD/USD). Returns a-units per 1 b-unit. */
export function unitsPer(a: string, b: string, rate: number) {
  if (a === b) return 1;
  return (info(a)?.perUsd ?? 1) >= (info(b)?.perUsd ?? 1) ? rate : 1 / rate;
}
export function strongWeak(a: string, b: string) { return (info(a)?.perUsd ?? 1) >= (info(b)?.perUsd ?? 1) ? [b, a] : [a, b]; }
export function suggestedRate(a: string, b: string) {
  const [strong, weak] = strongWeak(a, b);
  const value = (info(weak)?.perUsd ?? 1) / (info(strong)?.perUsd ?? 1);
  return value >= 100 ? Math.round(value / 5) * 5 : Math.round(value * 100) / 100;
}
export function rateLabel(a: string, b: string, rate: number) {
  const [strong, weak] = strongWeak(a, b);
  return `1 ${currencySymbol(strong)} = ${rate.toLocaleString('en-US')} ${currencySymbol(weak)}`;
}

export function useCurrencySubscription() {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSystemCurrency, () => 'IQD'
  );
}
