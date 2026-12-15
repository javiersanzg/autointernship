// the questions as Amazon writes them, with an example in brackets or the empty choice of their list in the label,
// are his name and address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill } from '../../src/forms/filler.js';

test('Amazon\'s legal name and address questions take his approved facts', () => {
  const facts = { firstName: 'Nombre', lastName: 'Uno Dos', address: { country: 'ES', province: 'Valencia', city: 'Gandia', postalCode: '46098', line1: 'Calle Falsa 1' } };
  const fields = [
    { name: 'a', label: 'Nombre legal', type: 'text', required: true },
    { name: 'b', label: 'Apellidos legales', type: 'text', required: true },
    { name: 'c', label: 'Línea de dirección 1 (dirección postal, apartado de Correos, etc.)', type: 'text', required: true },
    { name: 'd', label: 'País/región Seleccionar un país/región', type: 'select-one', required: true, options: [{ value: '', text: 'Seleccionar un país/región' }, { value: 'ES', text: 'España' }, { value: 'FR', text: 'Francia' }] },
    { name: 'e', label: 'Provincia/Estado Ningún estado/provincia disponible', type: 'select-one', required: true, options: [{ value: '', text: 'Ningún estado/provincia disponible' }, { value: 'V', text: 'Valencia' }, { value: 'M', text: 'Madrid' }] },
  ];
  assert.deepEqual(planFill(fields, facts).items.map((i) => i.value), ['Nombre', 'Uno Dos', 'Calle Falsa 1', 'ES', 'V']);
  // a near miss stays his: an office's address, a preferred country
  const other = planFill([{ name: 'x', label: 'Dirección de la oficina preferida', type: 'text' }, { name: 'y', label: 'País preferido Seleccionar', type: 'text' }], facts).items;
  assert.deepEqual(other.map((i) => i.value), [null, null]);
});

test('the name he goes by: «Luc» only where the form requires it', () => {
  const facts = { firstName: 'Nombre', preferredName: 'Luc' };
  const items = planFill([{ name: 'a', label: 'etapa nombre', type: 'text', required: true }, { name: 'b', label: 'Nombre preferido', type: 'text', required: false }, { name: 'c', label: 'Nombre preferido *', type: 'text' }], facts).items;
  assert.deepEqual(items.map((i) => i.value), ['Luc', null, 'Luc']);
});
