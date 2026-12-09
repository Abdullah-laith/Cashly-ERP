export function exportToCSV(filename: string, headers: string[], rows: Array<Array<unknown> | Record<string, unknown>>) {
  const escape = (value: unknown) => {
    // Leading = + - @ TAB CR makes Excel run the cell as a formula.
    const text = (value == null ? '' : String(value)).replace(/^[=+\-@\t\r]/, "'$&");
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [headers, ...rows.map(row => Array.isArray(row) ? row : headers.map(header => row[header]))]
    .map(row => row.map(escape).join(','));
  const blob = new Blob([`﻿${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename.toLowerCase().endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(link); link.click(); link.remove();
  URL.revokeObjectURL(link.href);
}
