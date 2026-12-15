// ONE extractor of a posting's application address. Discovery stores what it finds (applyEmail, kept by the
// catalogue) and the CAPTCHA reroute reads the same function for a posting stored before it, so the two can never
// disagree: the sources' exclusions (accommodations, privacy) and the sender's (an address for questions or doubts
// about the application) hold on both paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationEmailOf } from '../../src/discovery/apply-email.js';
import { findApplicationEmail } from '../../src/forms/reroute.js';

test('the reroute and discovery use one extractor', () => {
  assert.equal(findApplicationEmail, applicationEmailOf);
});
test('one extractor, every exclusion: questions or doubts, accommodations, privacy', () => {
  for (const s of ['Para consultas o dudas sobre tu candidatura escribe a rrhh@empresa.example.', 'If you have any questions regarding the application process, contact talent@acme.example',
    'If you need a reasonable accommodation to apply, write to hr@acme.example', 'To exercise your privacy rights regarding your application, write to people@acme.example']) {
    assert.equal(applicationEmailOf(s), null, s);
  }
  assert.equal(applicationEmailOf('For questions about your application, write to help@acme.example. To apply, send your CV to jobs@acme.example.'), 'jobs@acme.example');
  assert.equal(applicationEmailOf('Envía tu CV a rrhh@empresa.example indicando la referencia.'), 'rrhh@empresa.example');
});
