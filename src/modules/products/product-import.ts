/** RFC4180-style CSV reader; quoted commas/newlines and doubled quotes are supported. */
export function parseProductRows(text: string, csv = false): Record<string, any>[] {
  if (!csv) {
    const rows: unknown = JSON.parse(text);
    if (!Array.isArray(rows)) throw new Error('Expected a JSON array');
    return rows;
  }
  const records: string[][] = []; let row: string[] = []; let field = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && (ch === ',' || ch === '\n')) { row.push(field.replace(/\r$/, '')); field = ''; if (ch === '\n') { records.push(row); row = []; } }
    else field += ch;
  }
  if (quoted) throw new Error('Unclosed CSV quote');
  if (field || row.length) { row.push(field.replace(/\r$/, '')); records.push(row); }
  const headers = records.shift() ?? [];
  return records.filter(r => r.some(Boolean)).map(r => {
    if (r.length !== headers.length) throw new Error('CSV column count mismatch');
    const item: Record<string, any> = Object.fromEntries(headers.map((h, i) => [h.trim(), r[i]]));
    for (const key of ['unitPriceVnd', 'minimumOrderQuantity', 'currentStock', 'preorderLeadDays', 'shelfLifeDays']) if (item[key] !== undefined && item[key] !== '') item[key] = Number(item[key]);
    if (item.preorderEnabled !== undefined) item.preorderEnabled = item.preorderEnabled === 'true';
    return item;
  });
}
