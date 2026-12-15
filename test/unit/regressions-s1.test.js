// Dotted legal forms without the last dot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationEmailOf } from '../../src/discovery/apply-email.js';
import { companyKey } from '../../src/lib/company-key.js';

test('S1: an address the posting says not to use, a referral or a reviewer is never the application address', () => {
  for (const t of [
    'Please do not send applications to info@acme.com; apply only through the link above.',
    'Applications sent by email to jobs@acme.com will not be considered. Apply through our careers page.',
    'No aceptamos candidaturas por correo a rrhh@acme.es; inscríbete en el portal.',
    'Referrals: if you know someone, send their CV to referrals@acme.com.',
    'Your application will be reviewed by recruiter maria.lopez@acme.com, who will contact you.',
    'Solo se admiten candidaturas a través de la web; no envíes tu CV a empleo@acme.es.',
    'Si conoces a alguien, envía su CV a talento@acme.es.',
    'For more about our culture write to hello@acme.com. Apply on our website.',
  ]) assert.equal(applicationEmailOf(t), null, t);
});

test('S1: an address offered as where to send the application is taken', () => {
  for (const [t, want] of [
    ['To apply, send your CV and cover letter to jobs@acme.com.', 'jobs@acme.com'],
    ['Envía tu CV a rrhh@acme.es indicando la referencia.', 'rrhh@acme.es'],
    ['Interested candidates: email careers@acme.com with your CV.', 'careers@acme.com'],
    ['Candidaturas: seleccion@acme.es', 'seleccion@acme.es'],
    ['Si te interesa, escribe a practicas@acme.es para enviar tu candidatura.', 'practicas@acme.es'],
    ['To apply, send your application to talent@acme.com.', 'talent@acme.com'],
  ]) assert.equal(applicationEmailOf(t), want, t);
});

test('minor 1: a dotted legal form without its last dot is the same company', () => {
  for (const s of ['Acme S.L', 'Acme S.A', 'Acme B.V', 'Acme S.L.U', 'Acme, S.L.', 'ACME S.A.U.', 'Acme']) assert.equal(companyKey(s), 'acme', s);
});
