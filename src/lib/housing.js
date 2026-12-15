// Whether an offer may leave as far as its housing goes. So: at home, always. In Spain and the rest of Europe,
// without a verdict. Anywhere else, the US, Asia, Africa or a place it cannot name, only COVERED. A company he
// confirmed as a golden opportunity (his criteria.goldenCompanies) leaves anywhere. `location`: the posting's
// location when the caller has it, else the match's.
import { inEurope, namedCompanies } from './priority.js';

// A company he confirmed as golden (criteria.goldenCompanies), read the way the queues read a named company: «Google
// Ireland Ltd» is Google, «Googlex» is nobody. No list, nobody golden: only his confirmation makes a company golden.
export const goldenOf = (profile) => {
  const list = profile?.criteria?.goldenCompanies;
  return Array.isArray(list) && list.length ? namedCompanies(list, { known: false }) : () => false;
};

export function housingCovered(m, a, { location = m?.location, golden = false } = {}) {
  const verdicts = [m?.housing, a?.housing].filter(Boolean).map((h) => h.verdict);
  const abroad = m?.abroad === true || verdicts.length > 0;
  if (!abroad || golden === true) return true;
  if (inEurope(location)) return !verdicts.includes('NOT_COVERED');
  return verdicts.length > 0 && verdicts.every((v) => v === 'COVERED');
}
