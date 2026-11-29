'use client';
import { currencySymbol } from '@/lib/currency';

export type ExcelColumn = {
  header: string;
  key: string;
  width?: number;
  numeric?: boolean;
};

export type ExportExcelOptions = {
  fileName: string;
  sheetName: string;
  title: string;
  storeName?: string;
  columns: ExcelColumn[];
  rows: Array<Record<string, unknown>>;
  summaryRow?: Record<string, unknown>;
};

const asText = (value: unknown) => value == null ? '' : String(value);
const isNumeric = (value: unknown) => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));

export async function exportToExcel({ fileName, sheetName, title, storeName, columns, rows, summaryRow }: ExportExcelOptions) {
  const ExcelJS = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Cashly';
  workbook.created = new Date();
  const worksheet = workbook.addWorksheet(sheetName.slice(0, 31), { views: [{ rightToLeft: true }] });
  const lastColumn = String.fromCharCode(64 + Math.max(columns.length, 1));
  const heading = [storeName, title, 'العملة: ' + currencySymbol()].filter(Boolean).join(' — ');
  worksheet.mergeCells(`A1:${lastColumn}1`);
  const titleCell = worksheet.getCell('A1');
  titleCell.value = `${heading || title}\nتاريخ التصدير: ${new Date().toLocaleString('en-US')}`;
  titleCell.font = { name: 'Arial', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  worksheet.getRow(1).height = 48;

  const headerRow = worksheet.addRow(columns.map(column => column.header));
  headerRow.height = 28;
  headerRow.eachCell(cell => {
    cell.font = { name: 'Arial', bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF97316' } };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } } };
  });

  rows.forEach((row, index) => {
    const excelRow = worksheet.addRow(columns.map(column => {
      const value = row[column.key];
      return column.numeric || isNumeric(value) && typeof value !== 'string' ? Number(value) : value;
    }));
    excelRow.height = 24;
    excelRow.eachCell((cell, columnNumber) => {
      cell.font = { name: 'Arial', color: { argb: 'FF334155' } };
      cell.alignment = { vertical: 'middle', horizontal: columns[columnNumber - 1]?.numeric ? 'right' : 'right', wrapText: true };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
      if (index % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7ED' } };
      if (columns[columnNumber - 1]?.numeric) cell.numFmt = '#,##0';
    });
  });

  if (summaryRow) {
    const row = worksheet.addRow(columns.map(column => summaryRow[column.key] ?? ''));
    row.height = 28;
    row.eachCell((cell, columnNumber) => {
      const column = columns[columnNumber - 1];
      if (column?.numeric && isNumeric(cell.value)) {
        cell.value = Number(cell.value);
        cell.numFmt = '#,##0';
      }
      cell.font = { name: 'Arial', bold: true, color: { argb: 'FF7C2D12' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFED7AA' } };
      cell.alignment = { vertical: 'middle', horizontal: 'right', wrapText: true };
      cell.border = { top: { style: 'medium', color: { argb: 'FFF97316' } } };
    });
  }

  columns.forEach((column, index) => {
    const longest = Math.max(column.header.length, ...rows.map(row => asText(row[column.key]).length), summaryRow ? asText(summaryRow[column.key]).length : 0);
    worksheet.getColumn(index + 1).width = Math.min(Math.max(column.width || longest + 3, 12), 42);
  });
  worksheet.properties.defaultRowHeight = 22;
  worksheet.eachRow(row => row.eachCell(cell => { cell.protection = { locked: false }; }));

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
