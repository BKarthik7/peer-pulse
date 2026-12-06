/** RFC 4180 quoting plus formula protection for cells controlled by users. */
export class CsvEncoder {
  row(values: unknown[]): string {
    return values.map(value => {
      let cell = value === null || value === undefined ? '' : String(value);
      cell = cell.replaceAll('\0', '');
      if (/^[\s\uFEFF]*[=+\-@]/u.test(cell)) cell = `'${cell}`;
      return `"${cell.replaceAll('"', '""')}"`;
    }).join(',') + '\r\n';
  }
}
