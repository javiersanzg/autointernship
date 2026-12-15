// Each answers only the whole question it states, in Italian, Spanish or English, and only when its fact exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { FILL_VERSION } from '../../src/forms/local-job.js';

const PWC_IT = [
  ["publicAdministration", "Negli ultimi 3 anni, hai lavorato presso una pubblica amministrazione?*"],
  ["executiveOrFinancialControl", "Hai ricoperto una delle seguenti posizioni nella tua passata esperienza lavorativa, o le ricopri attualmente?a) Amministratore/Membro del Consiglio di Amministrazione/CEO/Dirigente o dipendente con un controllo significativo sui registri contabili o sui bilanci di una società, negli ultimi due anni.b) Posizione lavorativa come dipendente o rapporto di lavoro con un'azienda nel periodo di riferimento.*"],
  ["familyExecutive", "Hai un familiare stretto* e/o un familiare** che ricopre una delle seguenti posizioni in un'azienda?*I “familiari stretti” comprendono i coniugi non legalmente separati, i conviventi, i figli e le persone fiscalmente a carico.**I familiari comprendono tutte le categorie di cui sopra, oltre ai genitori, ai fratelli, alle sorelle e ai figli non a carico.a) Amministratore/Membro del Consiglio di Amministrazione/ CEO;b) Dirigente o dipendente che svolge funzioni tali da consentire l’esercizio di un’influenza diretta (o significativa) sulla preparazione delle registrazioni contabili e/o del bilancio di una società.c) Dirigente o funzionario con responsabilità.*"],
  ["nonprofitOffice", "Hai mai ricoperto o ricopri attualmente una carica sociale e/o direttiva in associazioni benefiche (senza scopo di lucro o terzo settore) o organizzazioni professionali?*"],
  ["corporateOffice", "Hai mai ricoperto o ricopri attualmente una carica sociale (quale a titolo di esempio Amministratore, Sindaco, membro OdV) in una società di capitali, di persone o in un ente diverso da quelli indicati nella domanda precedente?*"],
  ["politicalOrPEP", "Hai mai ricoperto o ricopri attualmente una carica politica, o sei una persona esposta politicamente?*"],
  ["vatRegistered", "Sei titolare di una partita IVA?*"],
];
const IND = { publicAdministration: false, executiveOrFinancialControl: false, familyExecutive: false, nonprofitOffice: false, corporateOffice: false, politicalOrPEP: false, vatRegistered: false };
const F = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'l@demo.autointernship.test', independence: IND } });
const NONE = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'l@demo.autointernship.test' } });
const CTX = { company: 'pwc.wd3.Global_Campus_Careers' };
const yn = (label, o = ['Select One', 'Si', 'No']) => ({ name: 'q', type: 'combobox', required: true, label, options: o.map((t) => ({ value: t, text: t })) });
const item = (f, facts = F) => planFill([f], facts, {}, null, CTX).items[0];
const unanswered = (f, facts = F) => { const it = item(f, facts); assert.equal(it.value, null, `${f.label}: ${JSON.stringify(it)}`); };

test('PwC Italia: each of the seven exact questions is answered from its fact', () => {
  for (const [key, label] of PWC_IT) {
    const it = item(yn(label));
    assert.deepEqual([it.value, it.source], ['No', `facts.independence.${key}`], label.slice(0, 60));
  }
  const yes = fillFacts({ facts: { independence: { ...IND, vatRegistered: true } } });
  assert.equal(item(yn(PWC_IT[6][1]), yes).value, 'Si', 'his own yes would be Si');
});
test('the same questions in Spanish and English', () => {
  const cases = [
    ['Have you worked for a public administration in the last 3 years?', 'publicAdministration', ['Yes', 'No']],
    ['¿Has trabajado en la administración pública en los últimos 3 años?', 'publicAdministration', ['Sí', 'No']],
    ['Are you a politically exposed person (PEP)?', 'politicalOrPEP', ['Yes', 'No']],
    ['¿Eres una persona políticamente expuesta?', 'politicalOrPEP', ['Sí', 'No']],
    ['Do you have a VAT number?', 'vatRegistered', ['Yes', 'No']],
    ['Do you have a close family member who is a director or CEO of a company?', 'familyExecutive', ['Yes', 'No']],
    ['¿Tienes un familiar cercano que sea administrador o consejero delegado de una empresa?', 'familyExecutive', ['Sí', 'No']],
    ['Have you ever held a board or officer role in a charity, non-profit or professional organisation?', 'nonprofitOffice', ['Yes', 'No']],
    ['Have you ever held a corporate office (director, statutory auditor) in a company?', 'corporateOffice', ['Yes', 'No']],
  ];
  for (const [label, key, o] of cases) {
    const it = item(yn(label, o));
    assert.deepEqual([it.value, it.source], ['No', `facts.independence.${key}`], label);
  }
});
test('near misses stay unanswered: another person, another period, a qualifier, no fact', () => {
  unanswered(yn('Have you worked for a public administration in the last 10 years?', ['Yes', 'No']));
  unanswered(yn('Has a family member worked for a public administration?', ['Yes', 'No']));
  unanswered(yn('Is any of your relatives a politically exposed person?', ['Yes', 'No']));
  unanswered(yn('Does your employer have a VAT number?', ['Yes', 'No']));
  unanswered(yn('Do you have a close family member who works at PwC?', ['Yes', 'No']));
  unanswered(yn('Have you ever held a corporate office in a listed company in the last 5 years?', ['Yes', 'No']));
  unanswered(yn('Have you held an executive position or had significant control over the accounting records of a company?', ['Yes', 'No']), F);
  for (const [, label] of PWC_IT) unanswered(yn(label), NONE);
});

test('M1: each fact at its own scope; wider questions stay unanswered', () => {
  for (const l of ['Have you ever worked for a public administration?', 'Have you ever worked for a government body?', 'Have you worked in the public sector?',
    'Have you ever held a position in a charity?', 'Do you have a relative who is a director?', 'Have you worked for a public administration in the last 5 years?',
    '¿Has trabajado alguna vez en la administración pública?', 'Have you worked for a government in the last 3 years?', 'Do you have a close family member who is a director of a foundation?',
    'Have you ever held any position in a non-profit organisation?', 'Have you ever held a position in a company?']) unanswered(yn(l, ['Yes', 'No']));
  for (const [, label] of PWC_IT) assert.equal(item(yn(label)).value, 'No', label.slice(0, 50));
});

test('the planner version is at least 2026-11-23.5', () => assert.ok(FILL_VERSION >= '2026-11-23.5'));
test('the planner version is 2026-12-01.3 ', () => assert.equal(FILL_VERSION, '2026-12-01.3'));
