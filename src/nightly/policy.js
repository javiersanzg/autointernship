// Future limited autosubmission (Plan v6 §7.4, level L4). DESIGN ONLY: AUTO_SUBMIT_ACTIVE is false, nothing in the
// nightly run imports this module to act, and evaluatePolicy can only ever answer allow:false while it is false.
// It exists so the limits can be reviewed and tested before anyone authorizes them. A policy belongs to one user:
// a grant by one person never applies to another.
export const AUTO_SUBMIT_ACTIVE = false;

export function evaluatePolicy(policy, c) {
  const stop = [];
  const no = (cond, why) => { if (cond) stop.push(why); };
  no(!policy, 'NO_POLICY');
  if (!policy) return { allow: false, wouldAllow: false, reasons: stop };
  no(policy.userId !== c.userId, 'POLICY_OF_ANOTHER_USER');
  no(policy.revokedAt != null, 'REVOKED');
  no(!policy.expiresAt || new Date(policy.expiresAt).getTime() <= new Date(c.now).getTime(), 'EXPIRED');
  no(!(policy.portals || []).includes(c.portal), 'PORTAL_NOT_ALLOWED');
  no(!(policy.offerTypes || []).includes(c.offerType), 'OFFER_TYPE_NOT_ALLOWED');
  no(c.matchStatus !== 'MATCH' || !(policy.bands || []).includes(c.band), 'MATCH_LEVEL_TOO_LOW');
  no(!(policy.approvedCvHashes || []).includes(c.cvHash), 'DOCUMENT_NOT_APPROVED');
  no((c.fields || []).some((f) => !['FROM_APPROVED_FACT', 'FILE_ATTACHED'].includes(f.status) && (f.required || f.status === 'NEEDS_HUMAN_SENSITIVE')), 'QUESTION_REQUIRES_HUMAN');
  no((c.fields || []).some((f) => (policy.stopQuestions || []).some((q) => new RegExp(q, 'i').test(f.label || ''))), 'STOP_QUESTION');
  no((c.fields || []).some((f) => f.status === 'FROM_APPROVED_FACT' && !(policy.allowedFacts || []).includes(f.key)), 'DATA_NOT_AUTHORIZED');
  no(c.usedInPeriod >= policy.maxSubmissions, 'PERIOD_LIMIT_REACHED');
  no(c.risk !== 'LOW' || policy.maxRisk !== 'LOW', 'RISK');
  no(c.captchaOrMfa === true, 'CAPTCHA_OR_MFA');
  no(c.alreadySubmitted === true, 'ALREADY_SUBMITTED');
  return { allow: AUTO_SUBMIT_ACTIVE && stop.length === 0, wouldAllow: stop.length === 0, reasons: stop };
}
