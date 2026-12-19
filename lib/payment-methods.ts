export const paymentMethods = {
  cash: 'كاش',
  qi_card: 'كي كارد',
  zain_cash: 'زين كاش',
  asia_pay: 'آسيا باي',
  fib: 'FIB',
  balance: 'رصيد',
} as const;

export type PaymentMethod = keyof typeof paymentMethods;
export const methodKeys = Object.keys(paymentMethods) as PaymentMethod[];
export function paymentMethodLabel(value?: string | null) {
  if (!value) return paymentMethods.cash;
  return Object.hasOwn(paymentMethods, value) ? paymentMethods[value as PaymentMethod] : value;
}
