export type CsvCell = string | number;

export const displayCell = (value: CsvCell) => (typeof value === 'number' ? String(value).replace('.', ',') : value);

export function download(rows: CsvCell[][], name: string) {
    const escape = (value: CsvCell) => {
        const text = displayCell(value);
        const safe = typeof value === 'string' && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
        return '"' + safe.replaceAll('"', '""') + '"';
    };
    const body = rows.map((row) => row.map(escape).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', body], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name + '.csv';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
