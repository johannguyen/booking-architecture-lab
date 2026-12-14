import test from 'node:test';
import assert from 'node:assert/strict';
import { hasCenter, pageSize, searchBody } from '../src/lib/search.ts';
const f = {
  country: '', city: '', q: ' Café ', checkIn: '2027-01-02', checkOut: '2027-01-04',
  guests: '2', minPrice: '', maxPrice: '100.15', minRating: '4.5', sort: 'rating', nearby: false, radiusKm: '25',
};
test('translates optional filters to search units without forcing a location', () => {
  assert.deepEqual(searchBody(f), {
    checkIn: f.checkIn, checkOut: f.checkOut, guests: 2, q: 'Café',
    maxPrice: 10015, minRating: 4.5, sort: 'rating', limit: pageSize,
  });
  const countryCity = searchBody({ ...f, country: 'FI', city: '5' });
  assert.equal(countryCity.country, 'FI');
  assert.equal(countryCity.cityId, 5);
});
test('radius search replaces exact city filtering with validated coordinates', () => {
  assert.equal(hasCenter({ latitude: 0, longitude: 0 }), true);
  assert.equal(hasCenter({ latitude: 91, longitude: 0 }), false);
  const body = searchBody({ ...f, city: '5', nearby: true, sort: 'distance' }, { latitude: 61.5, longitude: 23.8 });
  assert.equal(body.cityId, undefined);
  assert.equal(body.lat, 61.5);
  assert.equal(body.lon, 23.8);
  assert.equal(body.radiusKm, 25);
  assert.equal(body.sort, 'distance');
  assert.throws(() => searchBody({ ...f, nearby: true }), /radius/);
});
test('rejects reversed dates and budgets and normalizes distance without a center', () => {
  assert.throws(() => searchBody({ ...f, checkOut: '2027-01-01' }), /date/);
  assert.throws(() => searchBody({ ...f, minPrice: '250' }), /Minimum/);
  assert.equal(searchBody({ ...f, sort: 'distance' }).sort, 'price');
});
