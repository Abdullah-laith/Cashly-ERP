'use client';
import { exportWorkbook, type ExcelColumn, type ExcelSheet } from '@/lib/export-excel';
import { sharesLabel, type ReportsData } from '@/lib/reports';

const money = (header: string, key: string): ExcelColumn => ({ header, key, numeric: true });

/** Sheets for the reports page: same rows and totals the page shows for the selected period. */
export function reportSheets(data: ReportsData, { periodLabel, canViewCost, canViewProfit }: { periodLabel: string; canViewCost: boolean; canViewProfit: boolean }): ExcelSheet[] {
  const summary: Array<[string, number | null | undefined]> = [
    ['إجمالي المبيعات', data.sales],
    ['صافي المبيعات', data.netSales],
    ...(canViewCost ? [['تكلفة البضاعة المباعة', data.cogs] as [string, number | undefined]] : []),
    ['المصاريف', data.expenses],
    ...(canViewProfit ? [['صافي الربح', data.profit] as [string, number | undefined]] : []),
    ['الديون المتبقية على الفواتير', data.receivables],
    ['عدد الفواتير', data.invoiceCount],
    ...(data.supplierDebt != null ? [['ديون الموردين', data.supplierDebt] as [string, number]] : []),
  ];
  return [
    { sheetName: 'الملخص', title: `ملخص التقرير — ${periodLabel}`, columns: [{ header: 'البند', key: 'label', width: 34 }, { ...money('القيمة', 'value'), width: 22 }], rows: summary.map(([label, value]) => ({ label, value: Number(value || 0) })) },
    {
      sheetName: 'الفواتير', title: `الفواتير — ${periodLabel}`,
      columns: [{ header: 'رقم الفاتورة', key: 'invoiceNumber' }, { header: 'التاريخ', key: 'createdAt', date: true }, { header: 'العميل', key: 'customerName' }, { header: 'الهاتف', key: 'customerPhone' }, { header: 'طريقة الدفع', key: 'payment' }, money('الإجمالي', 'total'), money('صافي المبيعات', 'netSales'), money('المتبقي', 'remainingDebt'), ...(canViewCost ? [money('التكلفة', 'cost')] : []), ...(canViewProfit ? [money('الربح', 'profit')] : [])],
      rows: data.invoices.map(row => ({ ...row, payment: sharesLabel(row.shares) })),
      totals: ['total', 'netSales', 'remainingDebt', ...(canViewCost ? ['cost'] : []), ...(canViewProfit ? ['profit'] : [])],
    },
    ...(data.sellers.length > 1 ? [{
      sheetName: 'الموظفين', title: `مبيعات الموظفين — ${periodLabel}`,
      columns: [{ header: 'الموظف', key: 'name' }, money('عدد الفواتير', 'invoiceCount'), money('صافي المبيعات', 'sales'), ...(canViewProfit ? [money('الربح', 'profit')] : [])],
      rows: data.sellers, totals: ['invoiceCount', 'sales', ...(canViewProfit ? ['profit'] : [])],
    }] : []),
    {
      sheetName: 'المخزون', title: 'جرد المخزون الحالي',
      columns: [{ header: 'المنتج', key: 'name' }, { header: 'الباركود', key: 'code' }, money('الكمية', 'quantity'), money('حد التنبيه', 'minQuantity'), ...(canViewCost ? [money('سعر التكلفة', 'costPrice'), money('إجمالي التكلفة', 'costValue')] : []), money('سعر البيع', 'sellPrice'), money('القيمة البيعية', 'sellValue')],
      rows: data.products.map(row => ({ ...row, costValue: row.quantity * (row.costPrice || 0), sellValue: row.quantity * row.sellPrice })),
      totals: ['quantity', ...(canViewCost ? ['costValue'] : []), 'sellValue'],
    },
    {
      sheetName: 'الديون', title: 'ديون العملاء الحالية',
      columns: [{ header: 'العميل', key: 'name' }, { header: 'الهاتف', key: 'phone' }, money('الرصيد', 'balance'), { header: 'آخر فاتورة', key: 'lastInvoiceDate', date: true }, money('عمر أقدم دين (يوم)', 'oldestDays')],
      rows: data.customerDebts, totals: ['balance'],
    },
    {
      sheetName: 'المصاريف', title: `المصاريف — ${periodLabel}`,
      columns: [{ header: 'التاريخ', key: 'date', date: true }, { header: 'البيان', key: 'description' }, { header: 'التصنيف', key: 'category' }, { header: 'المصدر', key: 'sourceLabel' }, money('المبلغ', 'amount')],
      rows: data.expenseRows.map(row => ({ ...row, sourceLabel: row.source === 'voucher' ? 'سند صرف' : 'مصروف' })), totals: ['amount'],
    },
  ];
}

export const exportReportWorkbook = (data: ReportsData, options: { storeName?: string; periodLabel: string; periodSlug: string; canViewCost: boolean; canViewProfit: boolean }) =>
  exportWorkbook({ fileName: `cashly-report-${options.periodSlug}.xlsx`, storeName: options.storeName, sheets: reportSheets(data, options) });
