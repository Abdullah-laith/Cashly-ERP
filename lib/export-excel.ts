'use client';
import type { Workbook } from 'exceljs';
import { currencyDecimals, currencySymbol } from '@/lib/currency';

export type ExcelColumn = {
  header: string;
  key: string;
  width?: number;
  numeric?: boolean;
  /** ISO timestamp values, written as real Excel dates in Baghdad time. */
  date?: boolean;
};

export type ExcelSheet = {
  sheetName: string;
  title: string;
  columns: ExcelColumn[];
  rows: Array<Record<string, unknown>>;
  summaryRow?: Record<string, unknown>;
  /** Keys of numeric columns that get a live SUM() total row. */
  totals?: string[];
};

export type ExportExcelOptions = ExcelSheet & { fileName: string; storeName?: string };

const asText = (value: unknown) => value == null ? '' : String(value);
const isNumeric = (value: unknown) => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));
const BAGHDAD_OFFSET_MS = 3 * 60 * 60 * 1000;
// Excel dates have no time zone and exceljs writes UTC, so shift to Baghdad wall time (Iraq has no DST).
export const excelBaghdadDate = (value: unknown) => {
  if (value == null || value === '') return null;
  const time = new Date(value as string).getTime();
  return Number.isFinite(time) ? new Date(time + BAGHDAD_OFFSET_MS) : value;
};

function addSheet(workbook: Workbook, sheet: ExcelSheet, storeName?: string) {
  const { sheetName, title, columns, rows, summaryRow, totals } = sheet;
  const worksheet = workbook.addWorksheet(sheetName.slice(0, 31), { views: [{ rightToLeft: true, state: 'frozen', ySplit: 2 }] });
  const letter = (index: number) => worksheet.getColumn(index + 1).letter;
  const widths = columns.map(column => {
    const longest = column.date ? 16 : Math.max(column.header.length, ...rows.map(row => asText(row[column.key]).length), summaryRow ? asText(summaryRow[column.key]).length : 0);
    return Math.min(Math.max(column.width || longest + 3, 12), 42);
  });
  widths.forEach((width, index) => { worksheet.getColumn(index + 1).width = width; });

  const heading = [storeName, title, 'العملة: ' + currencySymbol()].filter(Boolean).join(' — ');
  const exported = `تاريخ التصدير: ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Baghdad' })}`;
  worksheet.mergeCells(`A1:${letter(Math.max(columns.length, 1) - 1)}1`);
  const titleCell = worksheet.getCell('A1');
  titleCell.value = { richText: [
    { text: `${heading}\n`, font: { name: 'Arial', size: 14, bold: true, color: { argb: 'FFFFFFFF' } } },
    { text: exported, font: { name: 'Arial', size: 10, color: { argb: 'FFCBD5E1' } } },
  ] };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  // Excel never auto-fits merged cells, so size the row for the wrapped lines (≈1.6 width units per bold 14pt char).
  const span = widths.reduce((total, width) => total + width, 0) || 12;
  const lines = (text: string, perChar: number) => Math.max(1, Math.ceil(text.length * perChar / span));
  worksheet.getRow(1).height = lines(heading, 1.6) * 20 + lines(exported, 1.1) * 14 + 12;
  worksheet.pageSetup = { paperSize: 9, orientation: columns.length > 6 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:2', horizontalCentered: true };

  const headerRow = worksheet.addRow(columns.map(column => column.header));
  headerRow.height = 28;
  headerRow.eachCell(cell => {
    cell.font = { name: 'Arial', bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF97316' } };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } } };
  });

  // 12.50 must not be shown as 13 in a store that counts cents.
  const numberFormat = (value: unknown) => currencyDecimals() && !Number.isInteger(Number((value as { result?: number } | null)?.result ?? value)) ? '#,##0.00' : '#,##0';
  rows.forEach((row, index) => {
    const excelRow = worksheet.addRow(columns.map(column => {
      const value = row[column.key];
      if (column.date) return excelBaghdadDate(value);
      return column.numeric || isNumeric(value) && typeof value !== 'string' ? Number(value ?? 0) : value;
    }));
    excelRow.height = 24;
    excelRow.eachCell((cell, columnNumber) => {
      const column = columns[columnNumber - 1];
      cell.font = { name: 'Arial', color: { argb: 'FF334155' } };
      cell.alignment = { vertical: 'middle', horizontal: 'right', wrapText: true };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
      if (index % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7ED' } };
      if (column?.numeric) cell.numFmt = numberFormat(cell.value);
      if (column?.date) cell.numFmt = 'yyyy-mm-dd hh:mm';
    });
  });

  const styleTotal = (row: ReturnType<typeof worksheet.addRow>) => {
    row.height = 28;
    row.eachCell((cell, columnNumber) => {
      if (columns[columnNumber - 1]?.numeric) cell.numFmt = numberFormat(cell.value);
      cell.font = { name: 'Arial', bold: true, color: { argb: 'FF7C2D12' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFED7AA' } };
      cell.alignment = { vertical: 'middle', horizontal: 'right', wrapText: true };
      cell.border = { top: { style: 'medium', color: { argb: 'FFF97316' } } };
    });
  };

  if (totals?.length && rows.length) {
    const first = 3; const last = first + rows.length - 1;
    const labelIndex = Math.max(0, columns.findIndex(column => !column.numeric && !totals.includes(column.key)));
    styleTotal(worksheet.addRow(columns.map((column, index) => {
      if (totals.includes(column.key)) {
        const result = rows.reduce((sum, row) => sum + Number(row[column.key] || 0), 0);
        return { formula: `SUM(${letter(index)}${first}:${letter(index)}${last})`, result };
      }
      return index === labelIndex ? 'الإجمالي' : '';
    })));
  }

  if (summaryRow) {
    styleTotal(worksheet.addRow(columns.map(column => {
      const value = summaryRow[column.key] ?? '';
      return column.numeric && isNumeric(value) ? Number(value) : value;
    })));
  }

  worksheet.properties.defaultRowHeight = 22;
  worksheet.eachRow(row => row.eachCell(cell => { cell.protection = { locked: false }; }));
}

/** One .xlsx file with a sheet per entry. */
export async function exportWorkbook({ fileName, storeName, sheets }: { fileName: string; storeName?: string; sheets: ExcelSheet[] }) {
  const ExcelJS = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Cashly';
  workbook.created = new Date();
  sheets.forEach(sheet => addSheet(workbook, sheet, storeName));

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = fileName.toLowerCase().endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
}

export async function exportToExcel({ fileName, storeName, ...sheet }: ExportExcelOptions) {
  await exportWorkbook({ fileName, storeName, sheets: [sheet] });
}
