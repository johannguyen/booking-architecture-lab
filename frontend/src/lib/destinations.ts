export type Destination = { kind: 'city' | 'listing'; label: string; cityId: number; country: string; query: string };

export function parseSuggestions(value: unknown): Destination[] {
  if (!value || typeof value !== 'object' || !('suggestions' in value) || !Array.isArray(value.suggestions)) return [];
  const rows: Destination[] = [];
  for (const raw of value.suggestions) {
    if (!raw || typeof raw !== 'object') continue;
    const { kind, label, cityId, country, query } = raw as Partial<Destination>;
    if ((kind !== 'city' && kind !== 'listing') || typeof label !== 'string' || !label.trim() || label.length > 200 ||
      typeof cityId !== 'number' || !Number.isSafeInteger(cityId) || cityId <= 0 ||
      typeof country !== 'string' || !/^[A-Z]{2}$/.test(country) ||
      (kind === 'listing' && (typeof query !== 'string' || !query.trim() || query.length > 100))) continue;
    if (rows.some(row => row.kind === kind && row.cityId === cityId && row.label === label)) continue;
    rows.push({ kind, label, cityId, country, query: kind === 'listing' && typeof query === 'string' ? query.trim() : '' });
    if (rows.length === 8) break;
  }
  return rows;
}
