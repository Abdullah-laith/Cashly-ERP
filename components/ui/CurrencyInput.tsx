'use client';

import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from 'cn';

export function normalizeCurrencyDigits(value: string) {
  return value
    .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٬،,\s]/g, '')
    .replace(/٫/g, '.')
    .replace(/[^0-9.]/g, '');
}

export function formatCurrencyInput(value: string) {
  const normalized = normalizeCurrencyDigits(value);
  const [integer, ...fractionParts] = normalized.split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fractionParts.length ? `${grouped}.${fractionParts.join('')}` : grouped;
}

type CurrencyInputProps = Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange' | 'type'> & {
  value: string | number;
  onValueChange: (cleanValue: string) => void;
};

export function CurrencyInput({ value, onValueChange, className, ...props }: CurrencyInputProps) {
  const [display, setDisplay] = useState(() => formatCurrencyInput(String(value ?? '')));
  useEffect(() => setDisplay(formatCurrencyInput(String(value ?? ''))), [value]);

  return <Input
    {...props}
    type="text"
    inputMode="decimal"
    dir="ltr"
    className={cn('text-right', className)}
    value={display}
    onChange={event => {
      const cleaned = normalizeCurrencyDigits(event.target.value);
      setDisplay(formatCurrencyInput(cleaned));
      onValueChange(cleaned);
    }}
  />;
}
