// And the other direction: real «send your CV to x» phrasings the stricter extractor had started to miss are taken
// again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationEmailOf } from '../../src/discovery/apply-email.js';

test('T1: a talent pool, future openings, other roles or unsolicited applications box is none', () => {
  for (const t of [
    "Don't see a role that fits? Send your CV to talent@acme.com and we'll keep it on file.",
    "Don't see the right role? Send us your CV at talent@acme.com.",
    'Not the right fit? Email your resume to careers@acme.com for future opportunities.',
    'Want to join us in the future? Send your CV to future@acme.com.',
    'Spontaneous applications: cv@acme.com',
    'Candidaturas espontáneas: cv@acme.es',
    '¿No encuentras tu oferta? Envíanos tu CV a rrhh@acme.es.',
    'Requirements: SQL. How to apply: click Apply. Interested in other roles? Send your CV to talent@acme.com.',
    'Email your CV to jobs@acme.com to be added to our talent pool for future openings.',
    'Send your CV to jobs@acme.com - we stopped accepting applications by email.',
    'For applications from outside the EU, send your CV to intl@acme.com.',
  ]) assert.equal(applicationEmailOf(t), null, t);
});

test('T1: a posting that names its portal as the way to apply has no email channel', () => {
  assert.equal(applicationEmailOf('Apply through the link below. Send your CV to jobs@acme.com.'), null);
  assert.equal(applicationEmailOf('Inscríbete en el portal. Envía tu CV a rrhh@acme.es.'), null);
});

test('T1 minors: real phrasings are taken', () => {
  for (const [t, want] of [
    ['Si te interesa, puedes enviarnos tu CV a rrhh@acme.es.', 'rrhh@acme.es'],
    ['Si te interesa, haznos llegar tu CV a seleccion@acme.es.', 'seleccion@acme.es'],
    ['Interesados: envía tu CV al correo practicas@acme.es.', 'practicas@acme.es'],
    ['Para aplicar a esta oferta, envía tu CV a la dirección empleo@acme.es.', 'empleo@acme.es'],
    ['Si te interesa, envía tu CV al correo electrónico talento@acme.es.', 'talento@acme.es'],
    ['To apply, send your CV to the following email address: jobs@acme.com', 'jobs@acme.com'],
    ['Las candidaturas se recibirán en seleccion@acme.es.', 'seleccion@acme.es'],
    ['Interested candidates should email their CV to jobs@acme.com.', 'jobs@acme.com'],
    ['Si te interesa, envía tu CV a rrhh@acme.es, no es necesaria experiencia previa.', 'rrhh@acme.es'],
    ['To apply, send your CV to jobs@acme.com (no cover letter needed).', 'jobs@acme.com'],
    // accepted before T1 and kept (seventh delta review, «still accepted, correctly»)
    ['To apply, send your CV to talent@acme.com.', 'talent@acme.com'],
    ['Interesados enviar CV a seleccion@acme.es.', 'seleccion@acme.es'],
    ['Si te interesa, mándanos tu CV a hola@acme.es.', 'hola@acme.es'],
    ['You can apply by email: jobs@acme.com', 'jobs@acme.com'],
    ['Applicants should submit their resume to jobs@acme.com.', 'jobs@acme.com'],
    ['Do you want to apply? Email us at careers@acme.com with your resume.', 'careers@acme.com'],
  ]) assert.equal(applicationEmailOf(t), want, t);
});
