import qi from '../public/brand/payments/qi.jpg';
import zain from '../public/brand/payments/zain.jpg';
import asia from '../public/brand/payments/asia.png';
import fib from '../public/brand/payments/fib.png';
import cash from '../public/brand/payments/cash.svg';
import balance from '../public/brand/payments/balance.svg';
import type { PaymentMethod } from './payment-methods';

const logos = { cash, qi_card: qi, zain_cash: zain, asia_pay: asia, fib, balance } satisfies Record<PaymentMethod, unknown>;

// Vite returns a URL, Next returns static image metadata.
function source(logo: string | { src: string }): string {
  return typeof logo === 'string' ? logo : logo.src;
}

export function paymentLogo(method?: string | null): string {
  const key = method || 'cash';
  if (!Object.hasOwn(logos, key)) return '';
  return source(logos[key as PaymentMethod]);
}
