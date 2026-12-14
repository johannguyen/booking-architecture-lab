export type SearchSort = 'price' | 'relevance' | 'rating' | 'distance';
export type Filters = {
  propertyType?: '' | 'hotel' | 'apartment';
  country: string; city: string; q: string; checkIn: string; checkOut: string; guests: string;
  minPrice: string; maxPrice: string; minRating: string; sort: SearchSort; nearby: boolean; radiusKm: string;
};
type Center = { latitude?: number | null; longitude?: number | null };
export const pageSize = 12;

function cents(input: string) {
  if (!input.trim()) return undefined;
  const amount = Math.round(Number(input) * 100);
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000) throw new Error('Enter a valid price range.');
  return amount;
}
export function hasCenter(center?: Center): center is { latitude: number; longitude: number } {
  if (!center) return false;
  const {latitude, longitude} = center;
  return typeof latitude === 'number' && typeof longitude === 'number' &&
    Number.isFinite(latitude) && Math.abs(latitude) <= 90 && Number.isFinite(longitude) && Math.abs(longitude) <= 180;
}
export function searchBody(f: Filters, center?: Center) {
  const guests = Number(f.guests);
  const minPrice = cents(f.minPrice), maxPrice = cents(f.maxPrice);
  const minRating = f.minRating ? Number(f.minRating) : undefined;
  const q = f.q.trim();
  if (!f.checkIn || !f.checkOut || f.checkOut <= f.checkIn) throw new Error('Choose a check-out date after check-in.');
  if (!Number.isInteger(guests) || guests < 1 || guests > 12) throw new Error('Choose between 1 and 12 guests.');
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) throw new Error('Minimum price cannot exceed maximum price.');
  if (minRating !== undefined && (!Number.isFinite(minRating) || minRating < 1 || minRating > 5)) throw new Error('Enter a rating from 1 to 5.');
  const radiusKm = Number(f.radiusKm);
  if (f.nearby && (!hasCenter(center) || !Number.isFinite(radiusKm) || radiusKm < 0.1 || radiusKm > 500)) {
    throw new Error('Choose a city and a radius from 0.1 to 500 km.');
  }
  return {
    checkIn: f.checkIn, checkOut: f.checkOut, guests,
    ...(f.propertyType ? {propertyType:f.propertyType} : {}),
    ...(f.country ? {country: f.country} : {}),
    ...(!f.nearby && f.city ? {cityId: Number(f.city)} : {}),
    ...(q ? {q} : {}),
    ...(minPrice !== undefined ? {minPrice} : {}),
    ...(maxPrice !== undefined ? {maxPrice} : {}),
    ...(minRating !== undefined ? {minRating} : {}),
    sort: f.sort === 'distance' && !f.nearby ? 'price' : f.sort,
    ...(f.nearby && hasCenter(center) ? { lat: center.latitude, lon: center.longitude, radiusKm } : {}),
    limit: pageSize,
  };
}
