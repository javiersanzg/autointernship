// which Workday tenants an application may go through, and the name of each tenant's password secret. Pure, no
// imports, so the night (src/nightly/prepare.js), the live step (src/forms/live.js) and the Workday submitter
// (src/forms/workday.js) read one list. Any other tenant stays ACCOUNT_REQUIRED: the night does not prepare it and
// the live step refuses it before opening anything.
export const ADMITTED_WORKDAY_TENANTS = Object.freeze(new Set(['pwc.wd3', 'pg.wd5']));

const HOST = /^([a-z0-9-]{1,40})\.(wd\d{1,3})\.myworkdayjobs\.com$/;
const BOARD = /^([a-z0-9-]{1,40})\.(wd\d{1,3})\.[A-Za-z0-9_-]{1,60}$/;

// 'pwc.wd3' from a Workday host, or null.
export function workdayTenantOfHost(host) {
  const m = HOST.exec(String(host || '').toLowerCase());
  return m ? `${m[1]}.${m[2]}` : null;
}
export function workdayTenantOfUrl(url) {
  try { const u = new URL(url); return u.protocol === 'https:' ? workdayTenantOfHost(u.hostname) : null; } catch { return null; }
}
// 'pwc.wd3' from a board ('pwc.wd3.Global_Campus_Careers') or from a posting key ('workday:<board>:<id>'), or null.
export function workdayTenantOfBoard(board) {
  const m = BOARD.exec(String(board || ''));
  return m ? `${m[1].toLowerCase()}.${m[2].toLowerCase()}` : null;
}
export function workdayTenantOfKey(postingKey) {
  const [portal, board] = String(postingKey || '').split(':');
  return portal === 'workday' ? workdayTenantOfBoard(board) : null;
}
export const workdayTenantAdmitted = (tenant) => !!tenant && ADMITTED_WORKDAY_TENANTS.has(tenant);
// The host a tenant serves its career sites from.
export const workdayHostOf = (tenant) => `${String(tenant).split('.')[0]}.${String(tenant).split('.')[1]}.myworkdayjobs.com`;
// One fixed Secret Manager name per tenant (project my-autointernship). The report names a secret only by this name.
export const workdaySecretName = (tenant) => `workday-${String(tenant).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-password`;
