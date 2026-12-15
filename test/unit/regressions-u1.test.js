import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationEmailOf } from '../../src/discovery/apply-email.js';

test('U1: a refused address and general inboxes are none', () => {
  for (const t of [
    'We do not accept applications by email at jobs@acme.com.',
    'Applications by email will not be reviewed. To apply, write to jobs@acme.com.',
    'We cannot answer applications sent to jobs@acme.com.',
    'Keep an eye on our careers page. Send your CV to talent@acme.com to hear about new openings.',
    'We are always looking for talent! Send your CV to talent@acme.com.',
    'Send your CV to hello@acme.com.',
    'Puedes enviarnos tu CV a rrhh@acme.es.',
  ]) assert.equal(applicationEmailOf(t), null, t);
});

test('U1: an address tied to applying for this posting is taken', () => {
  for (const [t, want] of [
    ['To apply, send your CV to talent@acme.com.', 'talent@acme.com'],
    ['Interested candidates should email their CV to jobs@acme.com.', 'jobs@acme.com'],
    ['Si te interesa, mándanos tu CV a hola@acme.es.', 'hola@acme.es'],
    ['Interesados enviar CV a seleccion@acme.es.', 'seleccion@acme.es'],
    ['You can apply by email: jobs@acme.com', 'jobs@acme.com'],
    ['Applicants should submit their resume to jobs@acme.com.', 'jobs@acme.com'],
    ['Envía tu CV a rrhh@acme.es indicando la referencia.', 'rrhh@acme.es'],
    ['Candidaturas: seleccion@acme.es', 'seleccion@acme.es'],
    ['If you are interested in this internship, send your CV to practicas@acme.com.', 'practicas@acme.com'],
    ['Para aplicar a esta oferta, envía tu CV a empleo@acme.es.', 'empleo@acme.es'],
    ['Apply by sending your CV to people@acme.com.', 'people@acme.com'],
    ['Aplica enviando tu CV a seleccion@acme.es.', 'seleccion@acme.es'],
  ]) assert.equal(applicationEmailOf(t), want, t);
});
