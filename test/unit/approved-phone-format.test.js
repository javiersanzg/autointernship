import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyDiffers, domMatchesPreview } from '../../src/forms/filler.js';

const name = 'candidate[phone]';
const value = '+34 600 123 456';
const item = { name, value, type: 'tel', key: 'phone', source: 'facts.phone' };
const contentType = 'application/x-www-form-urlencoded';
const body = phone => Buffer.from(new URLSearchParams({ [name]: phone }).toString());
const verifyBody = (phone, approvedPhones = new Set([name])) =>
  bodyDiffers(contentType, body(phone), { [name]: value }, new Set(), approvedPhones);

test('only verified phone fields accept formatting with exactly the same digits and plus prefix', () => {
  assert.equal(verifyBody('+34(600)-123456'), null);
  for (const invalid of ['+34600123457', '0034600123456', '34600123456', '+34600123456 x2', '+34600123456|+34600123456']) {
    assert.match(verifyBody(invalid), /differs/);
  }
  assert.match(verifyBody('+34600123456', new Set()), /differs/);
});

test('the DOM reads back phone punctuation only for the approved facts field', async () => {
  const page = phone => ({ $eval: async () => ({ [name]: phone }) });
  assert.equal(await domMatchesPreview(page('+34600123456'), { items: [item] }, 'form'), null);
  assert.match(await domMatchesPreview(page('+34600123457'), { items: [item] }, 'form'), /differs/);
  assert.match(await domMatchesPreview(page('+34600123456'), { items: [{ ...item, source: 'answer' }] }, 'form'), /differs/);
});
