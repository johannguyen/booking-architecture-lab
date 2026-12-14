import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSuggestions } from '../src/lib/destinations.ts';

test('typeahead validates records, preserves exact listing query and distinguishes city selection', () => {
  const city = { kind: 'city', label: 'Tampere, Finland', cityId: 1, country: 'FI', query: 'Tampere' };
  const listing = { kind: 'listing', label: 'Tampere Loft · Tampere', cityId: 1, country: 'FI', query: 'Tampere Loft' };
  assert.deepEqual(parseSuggestions({suggestions: [city, city, listing, { ...listing, cityId: -1 }, { ...listing, query: '' }]}),
    [{...city, query: ''}, listing]);
  assert.deepEqual(parseSuggestions({suggestions: 'bad'}), []);
});
