'use client';
import { useSyncExternalStore } from 'react';

let currency = 'IQD';
const listeners = new Set<() => void>();
export function setSystemCurrency(value: string) {
  const next = /^[A-Z]{3}$/.test(value) ? value : 'IQD';
  if (currency === next) return;
  currency = next;
  listeners.forEach(listener => listener());
}
export function getSystemCurrency() { return currency; }
export function currencySymbol() {
  return ({ IQD: 'د.ع', USD: '$', EUR: '€', SAR: 'ر.س', AED: 'د.إ' } as Record<string, string>)[currency] || currency;
}
export function formatMoney(value: number) { return `${Number(value || 0).toLocaleString('en-US')} ${currencySymbol()}`; }
export function useCurrencySubscription() {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSystemCurrency, () => 'IQD'
  );
}
