// One company under every spelling. A leaf module, imported by the sender (src/forms/sending.js, which re-exports
// companyKey) and the form planner (src/forms/controls.js) alike, so both read a company the same way. Accents, case
// and punctuation go; a dotted legal form becomes one word («S.L.U.» -> «slu», «B.V.» -> «bv», «Inc.» -> «inc»); then
// the legal forms at the end are dropped («Stripe, Inc.», «STRIPE S.L.», «Acme Corp S.L.» are «stripe», «stripe»,
// «acme»). Never empties a real name; a name that is only a legal form is no company at all ('').
export const LEGAL_FORMS = Object.freeze(['inc', 'incorporated', 'ltd', 'limited', 'llc', 'plc', 'corp', 'corporation', 'gmbh', 'ag', 'bv', 'nv', 'sa', 'sas', 'sarl', 'srl', 'spa',
  'sl', 'slu', 'sau', 'sll', 'scoop', 'oy', 'ab', 'as', 'aps', 'kg', 'se', 'pty']);
const LEGAL = new RegExp(`\\s+(${LEGAL_FORMS.join('|')})$`);

// The text as companyKey reads it, legal forms kept: «Acme Corp, S.L.» -> «acme corp sl».
export const companyText = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  // «s.l.u.» -> «slu», «s.a.» -> «sa», «b.v.» -> «bv», and without the last dot too («s.l», «b.v», sixth delta review minor 1)
  .replace(/\b[a-z](?:\.[a-z])+\.?(?=\s|$|,|;|\))/g, (m) => m.replace(/\./g, ''))
  .replace(/\b([a-z]{2,4})\.(?=\s|$|,)/g, '$1') // «inc.» -> «inc», «ltd.» -> «ltd»
  .replace(/[^a-z0-9]+/g, ' ').trim();

export const companyKey = (s) => {
  let k = companyText(s);
  for (let i = 0; i < 3 && LEGAL.test(k); i += 1) k = k.replace(LEGAL, '').trim();
  return LEGAL.test(` ${k}`) && !k.includes(' ') ? '' : k;
};

// The company named in a text, under any legal form after it, replaced by a space: what a consent may name.
export function withoutCompany(text, company) {
  const key = companyKey(company);
  if (!key) return companyText(text);
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = ` ${companyText(text)} `.replace(new RegExp(`(?<= )${esc}((?: (?:${LEGAL_FORMS.join('|')}))*)(?= )`, 'g'), ' ');
  // The company written apart from its key: two or three consecutive words whose letters joined are exactly the key
  // are the company too.
  if (!key.includes(' ')) {
    const w = out.trim().split(/\s+/);
    for (let n = 3; n >= 2; n -= 1) for (let i = 0; i + n <= w.length; i += 1) if (w.slice(i, i + n).join('') === key) w.splice(i, n, ''), i -= 1;
    out = ` ${w.join(' ')} `;
  }
  return out.replace(/\s+/g, ' ').trim();
}

// a Workday posting's company reaches the planner as its tenant and site («pwc.wd3.Global_Campus_Careers»); the
// company is the tenant («pwc»), which is how its own questions name it.
export const contextCompany = (c) => { const m = /^([a-z0-9-]+)\.wd\d+\.[\w-]+$/i.exec(String(c || '').trim()); return m ? m[1] : c; };
