export const MONTH_SELECTION_STORAGE_KEY = 'cashly:selected-month';

export const monthKeyFromDate = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

export const isMonthKey = (value: string | null | undefined): value is string => Boolean(value && /^\d{4}-(0[1-9]|1[0])$/.test(value));

export const monthKeyToDate = (value: string) => {
  const [year, month] = value.split('-').map(Number);
  return new Date(year, month - 1, 1);
};

export const monthKeyLabel = (value: string) => new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { month: 'long', year: 'numeric' }).format(monthKeyToDate(value));
