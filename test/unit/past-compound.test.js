import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compositionQuestion } from '../../src/forms/controls.js';
// compound «why» questions about his past name this role or company and still ask
// about his history; none is drafted.
test('compound why-questions about his past are never composition questions', () => {
  for (const label of ['Why did you stop your studies and join this industry?', 'Why do you want to join our team after taking time off?',
    'Why did you stop working at Acme Trust and apply to this role?', 'Why do you want to switch from finance to this role?',
    'Why is this role a good next step after your time at Acme?', '¿Por qué quieres cambiar de sector y unirte a nuestro equipo?',
    '¿Por qué abandonaste tus estudios y te interesa este puesto?']) assert.equal(compositionQuestion({ type: 'textarea', label }), null, label);
  for (const label of ['Why do you want this internship?', 'What attracts you to this company?', '¿Por qué quieres unirte a nuestro equipo?'])
    assert.ok(compositionQuestion({ type: 'textarea', label }), label);
});
