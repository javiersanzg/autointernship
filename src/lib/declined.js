// His «No la envío», read the same way by every path that could prepare or send an application: the policy, the
// sender, the Workday gate and the CAPTCHA readiness. Pure: it imports nothing, so the read-only Workday gate can use
// it. A «latest pursuit decides» rule was tried and withdrawn after its review: updatedAt moves on any edit (a star,
// the night's mail signal), so an unrelated edit of a second pursuit would have cancelled his decline. Reopening in
// the app edits that same pursuit (pages-control.js status selector), so its decline goes away with his own change,
// and nothing in the app archives a pursuit.
export const DECLINED = new Set(['WITHDRAWN', 'REJECTED', 'CLOSED']);

// The offers (opportunityId) where a pursuit of his is a decline.
export function declinedOffers(pursuits, ownerUid) {
  return new Set((pursuits || []).filter((p) => p && p.ownerUid === ownerUid && p.opportunityId && DECLINED.has(p.status)).map((p) => p.opportunityId));
}
