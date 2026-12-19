import { methodKeys, paymentMethodLabel, type PaymentMethod } from '../lib/payment-methods';
import { paymentLogo } from '../lib/payment-logos';

export function PaymentMark({ method }: { method?: string | null }) {
  const src = paymentLogo(method);
  return (
    <span className="payment-mark">
      {src && <img src={src} alt="" width="30" height="20" />}
      <bdi>{paymentMethodLabel(method)}</bdi>
    </span>
  );
}

export function PaymentPicker({ value, onChange, cashOnly = false }: {
  value: PaymentMethod;
  onChange: (method: PaymentMethod) => void;
  cashOnly?: boolean;
}) {
  return (
    <div role="group" aria-label="طريقة الدفع" className="payment-picker">
      {methodKeys.map(key => (
        <button key={key} type="button" aria-pressed={key === value}
          disabled={cashOnly && key !== 'cash'} onClick={() => onChange(key)}>
          <PaymentMark method={key} />
        </button>
      ))}
    </div>
  );
}
