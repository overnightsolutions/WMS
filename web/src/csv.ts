const ALIASES: Record<string, string[]> = {
  sku: ['sku', 'item', 'itemcode', 'productcode', 'partnumber', 'code'],
  name: ['name', 'itemname', 'description', 'product', 'productname'],
  barcode: ['barcode', 'upc', 'ean', 'gtin'],
  bin: ['bin', 'binlocation', 'location'],
  qty: ['qty', 'quantity', 'onhand', 'stock', 'count'],
};

/** Small CSV parser: quotes, "" escapes, CRLF, BOM, and comma / semicolon / tab delimiters (Excel varies by country). */
export function parseCsv(text: string): string[][] {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/)[0];
  const d = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === d) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}

/** Match the header row to our fields (sku, name, barcode, bin, qty) and build row objects with their spreadsheet line number. */
export function toRows(t: string[][]): { cols: string[]; data: Record<string, any>[] } | { error: string } {
  if (t.length < 2) return { error: 'That file has no data rows.' };
  const map = t[0].map(h => Object.keys(ALIASES).find(k => ALIASES[k].includes(h.toLowerCase().replace(/[^a-z]/g, ''))) || '');
  if (!map.includes('sku')) return { error: 'No SKU column found. The first row must be column names, including one called sku.' };
  return { cols: map.filter(Boolean), data: t.slice(1).map((r, i) => { const o: Record<string, any> = { line: i + 2 }; map.forEach((k, j) => { if (k) o[k] = r[j]; }); return o; }) };
}
