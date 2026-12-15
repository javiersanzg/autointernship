// The local fill queue and the send queue go by region first (Spain, the rest of Europe and the US; an unknown place
// counts as here), then AI first, then the match rank. Asia and the rest come after: an order only, nothing is
// blocked by it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regionTier, regionFirst } from '../../src/lib/priority.js';

test('the region tier of a location: Spain, Europe and the US are 0; Asia and the rest are 1; unknown is 0', () => {
  for (const l of ['Madrid', 'Valencia, Spain', 'Remote - Spain', 'Milan, Italy', 'Milano', 'London, United Kingdom', 'Zürich, Switzerland', 'Oslo, Norway',
    'San Francisco, CA, United States', 'New York, NY', 'Paris', 'Dublin, Ireland', 'Lisboa, Portugal', 'Warsaw, Poland', 'EMEA', '', null, 'Remote', 'Somewhere']) {
    assert.equal(regionTier(l), 0, String(l));
  }
  for (const l of ['Hanoi, Vietnam', 'Singapore', 'Tokyo, Japan', 'Shanghai, China', 'Bangalore, India', 'Dubai, United Arab Emirates', 'Sydney, Australia',
    'São Paulo, Brazil', 'Mexico City, Mexico', 'Toronto, Canada', 'Hong Kong', 'Seoul, South Korea']) {
    assert.equal(regionTier(l), 1, l);
  }
  assert.equal(regionTier('Singapore; Madrid'), 0, 'one place here is enough');
  assert.equal(regionTier('Indianapolis, IN'), 0, '«India» inside a word is not India');
  // a two-letter code is no US state; Ukraine and Turkey are Europe
  for (const l of ['Bangalore, IN', 'Hyderabad, IN', 'Jakarta, ID', 'Bogotá, CO']) assert.equal(regionTier(l), 1, l);
  for (const l of ['Kyiv, Ukraine', 'Istanbul, Turkey', 'Ankara, Türkiye', 'Austin, TX, USA', 'Chicago, IL']) assert.equal(regionTier(l), 0, l);
});

test('the order: region first, then AI first, then the match rank', () => {
  const rows = [
    { title: 'AI Intern', rank: 1, location: 'Hanoi, Vietnam' },
    { title: 'Audit Intern', rank: 1, location: 'Madrid' },
    { title: 'AI Adoption Intern', rank: 5, location: 'Milan, Italy' },
    { title: 'Data Intern', rank: 2, location: null },
    { title: 'AI Engineer Intern', rank: 3, location: 'Singapore' },
    { title: 'AI Research Intern', rank: 2, location: 'San Francisco, CA, United States' },
  ];
  assert.deepEqual([...rows].sort(regionFirst).map((r) => r.title), ['AI Research Intern', 'AI Adoption Intern', 'Data Intern', 'Audit Intern', 'AI Intern', 'AI Engineer Intern']);
});
