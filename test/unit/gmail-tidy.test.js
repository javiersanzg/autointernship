// the night's inbox tidy against a scripted Gmail. Archive only, and only what is done or junk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tidyVerdict, createGmailTidy, TIDY_LABEL } from '../../src/mail/gmail-tidy.js';
import { accessFor, authorizationUrl, refreshScopeFor, MODIFY_SCOPE, SEND_SCOPE, SCOPES, OAuthError } from '../../src/integrations/google-oauth.js';

const NOW = '2026-11-26T03:00:00.000Z';
const DAYS = (n) => new Date(new Date(NOW).getTime() - n * 86400000).toISOString();
const m = (o) => ({ id: 'x', from: 'x@y.example', subject: '', body: '', date: DAYS(2), labelIds: ['INBOX'], ...o });

test('what goes: a promotion, a newsletter, a read rejection, an old acknowledgement, a LinkedIn alert', () => {
  assert.equal(tidyVerdict(m({ bulk: true }), NOW).verdict, 'JUNK');
  assert.equal(tidyVerdict(m({ subject: 'Your application', body: 'Unfortunately we will not be moving forward' }), NOW).verdict, 'DONE');
  assert.equal(tidyVerdict(m({ subject: 'Gracias', body: 'Hemos recibido tu candidatura', labelIds: ['INBOX', 'UNREAD'], date: DAYS(4) }), NOW).verdict, 'DONE');
  assert.equal(tidyVerdict(m({ from: 'LinkedIn <jobalerts-noreply@linkedin.com>', dmarcFrom: 'linkedin.com' }), NOW).verdict, 'DONE');
});

test('what stays: starred, new, interviews, offers, unread rejections, a fake LinkedIn alert, and every ordinary mail', () => {
  assert.equal(tidyVerdict(m({ bulk: true, labelIds: ['INBOX', 'STARRED'] }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ bulk: true, date: DAYS(0.5) }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ subject: 'Entrevista', body: 'Nos gustaría agendar una llamada' }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ body: 'We are pleased to offer you the internship' }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ body: 'Unfortunately we will not be moving forward', labelIds: ['INBOX', 'UNREAD'] }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'jobalerts-noreply@linkedin.com', dmarcFrom: 'evil.example' }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'Ana <ana@gmail.com>', body: 'Hola' }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'Universidad <secretaria@universidad.example>', body: 'Horario del lunes' }), NOW).verdict, null);
});

test('04/12/2026: LinkedIn, portal account mail, a day-old acknowledgement and read automated mail go', () => {
  const li = (from, o = {}) => m({ from, dmarc: 'pass', dmarcFrom: 'linkedin.com', ...o });
  assert.equal(tidyVerdict(li('LinkedIn <jobs-noreply@linkedin.com>', { subject: 'Tu solicitud se ha enviado a Stripe' }), NOW).verdict, 'DONE');
  assert.equal(tidyVerdict(li('LinkedIn <notifications-noreply@linkedin.com>', { subject: 'Tu página se está haciendo notar' }), NOW).reason, 'LinkedIn notification');
  assert.equal(tidyVerdict(li('LinkedIn <invitations@linkedin.com>', { subject: 'Ana quiere conectar' }), NOW).verdict, 'DONE');
  assert.equal(tidyVerdict(li('LinkedIn <notifications-noreply@linkedin.com>', { subject: '5 personas han visto tu perfil' }), NOW).verdict, 'DONE');
  const wd = m({ from: 'P&G <pg@myworkday.com>', dmarc: 'pass', dmarcFrom: 'myworkday.com', subject: 'Verify your email address' });
  assert.equal(tidyVerdict(wd, NOW).reason, 'portal account mail');
  assert.equal(tidyVerdict(m({ from: 'Greenhouse <no-reply@greenhouse.io>', dmarc: 'pass', dmarcFrom: 'greenhouse.io', subject: 'Tu código de seguridad es 123456' }), NOW).verdict, 'DONE');
  assert.equal(tidyVerdict(m({ body: 'Thank you for applying to Celonis', labelIds: ['INBOX', 'UNREAD'], date: DAYS(1.5) }), NOW).reason, 'ACKNOWLEDGEMENT');
  assert.equal(tidyVerdict(m({ from: 'Supabase <noreply@supabase.com>', subject: 'Weekly usage report', date: DAYS(8) }), NOW).reason, 'read automated mail, a week old');
});

test('04/12/2026: what still stays under the new rules', () => {
  const li = (from, o = {}) => m({ from, dmarc: 'pass', dmarcFrom: 'linkedin.com', ...o });
  // a person on LinkedIn, and a LinkedIn mail that speaks of an interview
  assert.equal(tidyVerdict(li('Ana vía LinkedIn <messages-noreply@linkedin.com>', { subject: 'Ana te ha enviado un mensaje' }), NOW).verdict, null);
  assert.equal(tidyVerdict(li('Recruiter <inmail-hit-reply@linkedin.com>', { subject: 'Oportunidad' }), NOW).verdict, null);
  assert.equal(tidyVerdict(li('LinkedIn <jobs-noreply@linkedin.com>', { subject: 'Celonis quiere agendar una entrevista' }), NOW).verdict, null);
  // a forged LinkedIn or portal mail: DMARC not passing, or the address outside the authenticated domain
  assert.equal(tidyVerdict(m({ from: 'LinkedIn <notifications-noreply@linkedin.com>', dmarc: 'not-pass', dmarcFrom: 'linkedin.com' }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'LinkedIn <notifications@linkedin.com.evil.example>', dmarc: 'pass', dmarcFrom: 'evil.example' }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'Workday <x@myworkday.com>', dmarc: 'pass', dmarcFrom: 'evil.example', subject: 'Verify your email' }), NOW).verdict, null);
  // a portal mail that is not account housekeeping (a recruiter writing through the portal)
  assert.equal(tidyVerdict(m({ from: 'Talent <t@greenhouse-mail.io>', dmarc: 'pass', dmarcFrom: 'greenhouse-mail.io', subject: 'Next steps', body: 'Could you share your availability?' }), NOW).verdict, null);
  // the week rule: unread, too new, a person, the university, a security alert
  assert.equal(tidyVerdict(m({ from: 'Supabase <noreply@supabase.com>', date: DAYS(8), labelIds: ['INBOX', 'UNREAD'] }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'Supabase <noreply@supabase.com>', date: DAYS(5) }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'Joeri <joeri@agensi.io>', date: DAYS(9) }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'Universidad <noreply@universidad.example>', date: DAYS(9) }), NOW).verdict, null);
  assert.equal(tidyVerdict(m({ from: 'Google <no-reply@accounts.google.com>', subject: 'Alerta de seguridad', date: DAYS(9) }), NOW).verdict, null);
  // an interview or offer always stays, whoever sends it
  assert.equal(tidyVerdict(m({ from: 'P&G <pg@myworkday.com>', dmarc: 'pass', dmarcFrom: 'myworkday.com', subject: 'Interview invitation - verify your slot' }), NOW).verdict, null);
});

test('04/12/2026 second pass: LinkedIn page notices, one-time codes and password resets go; a person and an assessment stay', () => {
  const li = (from, o = {}) => m({ from, dmarc: 'pass', dmarcFrom: 'linkedin.com', ...o });
  assert.equal(tidyVerdict(li('LinkedIn <messages-noreply@linkedin.com>', { subject: 'Tu página se está haciendo notar' }), NOW).reason, 'LinkedIn notification');
  assert.equal(tidyVerdict(li('LinkedIn <messages-noreply@linkedin.com>', { subject: 'Acme ha sido verificada' }), NOW).verdict, 'DONE');
  assert.equal(tidyVerdict(li('LinkedIn <messages-noreply@linkedin.com>', { subject: 'Los mensajes de Georgi te esperan' }), NOW).verdict, null);
  assert.equal(tidyVerdict(li('Georgi vía LinkedIn <messages-noreply@linkedin.com>', { subject: 'Hola Lucas' }), NOW).verdict, null);
  const one = (from, dmarcFrom, subject, o = {}) => m({ from, dmarc: 'pass', dmarcFrom, subject, ...o });
  assert.equal(tidyVerdict(one('P&G <pgworkdaysystem.im@pg.com>', 'pg.com', 'Restablezca la contraseña'), NOW).reason, 'one-time code or password reset');
  assert.equal(tidyVerdict(one('Amazon <no-reply@portal-na.idprism-auth.amazon.dev>', 'amazon.dev', 'Your verification code'), NOW).verdict, 'DONE');
  // not passing DMARC, too new, the university, or a security alert that is not a code: stays
  assert.equal(tidyVerdict(m({ from: 'x@pg.com', dmarc: 'not-pass', dmarcFrom: 'pg.com', subject: 'Restablezca la contraseña' }), NOW).verdict, null);
  assert.equal(tidyVerdict(one('P&G <pgworkdaysystem.im@pg.com>', 'pg.com', 'Restablezca la contraseña', { date: DAYS(0.5) }), NOW).verdict, null);
  assert.equal(tidyVerdict(one('Universidad <noreply@universidad.example>', 'universidad.example', 'Código de verificación'), NOW).verdict, null);
  assert.equal(tidyVerdict(one('Google <no-reply@accounts.google.com>', 'google.com', 'Alerta de seguridad: nuevo inicio de sesión'), NOW).verdict, null);
  // P&G's online assessment invitation is now read as an assessment and stays
  assert.equal(tidyVerdict(one('P&G <pgworkdaysystem.im@pg.com>', 'pg.com', 'Invitación a evaluación en línea', { date: DAYS(5) }), NOW).reason, 'ASSESSMENT');
});

function gmail(messages) {
  const calls = [];
  const fetchImpl = async (url, opt = {}) => {
    const u = new URL(url); const method = opt.method || 'GET';
    calls.push({ method, path: u.pathname, body: opt.body ? JSON.parse(opt.body) : null, q: u.searchParams.get('q') });
    const json = (j) => ({ status: 200, json: async () => j });
    if (u.pathname.endsWith('/labels') && method === 'GET') return json({ labels: [] });
    if (u.pathname.endsWith('/labels') && method === 'POST') return json({ id: 'Label_9', name: TIDY_LABEL });
    if (u.pathname.endsWith('/messages') && method === 'GET') return json({ messages: messages.map((x) => ({ id: x.id })) });
    if (u.pathname.endsWith('/batchModify')) return { status: 204 };
    const id = u.pathname.split('/').pop();
    return json(messages.find((x) => x.id === id));
  };
  return { fetchImpl, calls };
}
const raw = (id, from, text, labelIds = ['INBOX'], days = 2) => ({ id, labelIds, internalDate: String(new Date(DAYS(days)).getTime()),
  payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: from }, { name: 'Subject', value: 's' }], body: { data: Buffer.from(text).toString('base64url') } } });

test('the run archives only the chosen mail, with its label, and never deletes, trashes or marks read', async () => {
  const g = gmail([raw('a', 'Promo <hola@shop.example>', 'Rebajas', ['INBOX', 'CATEGORY_PROMOTIONS']), raw('b', 'Talent <t@co.example>', 'Unfortunately we will not be moving forward'), raw('c', 'Ana <ana@gmail.com>', 'Hola')]);
  const r = await createGmailTidy({ tokenFor: async (_, s) => (s === 'gmailTidy' ? 'tok' : null), fetchImpl: g.fetchImpl })('u1', NOW);
  assert.deepEqual(r, { status: 'OK', checked: 3, junk: 1, done: 1, archived: 2 });
  const mod = g.calls.filter((c) => c.path.endsWith('/batchModify'));
  assert.deepEqual(mod.map((c) => c.body), [{ ids: ['a', 'b'], addLabelIds: ['Label_9'], removeLabelIds: ['INBOX'] }]);
  assert.ok(g.calls.every((c) => c.method === 'GET' || c.path.endsWith('/batchModify') || c.path.endsWith('/labels')));
  assert.ok(!g.calls.some((c) => /trash|delete|send/i.test(c.path)));
  assert.match(g.calls.find((c) => c.q)?.q, /in:inbox -is:starred older_than:1d/);
});

test('without his consent it does nothing', async () => {
  const g = gmail([]);
  assert.deepEqual(await createGmailTidy({ tokenFor: async () => null, fetchImpl: g.fetchImpl })('u1', NOW), { status: 'NOT_AUTHORIZED', archived: 0 });
  assert.deepEqual(await createGmailTidy({ tokenFor: async () => { throw new OAuthError('SCOPE_NOT_GRANTED'); }, fetchImpl: g.fetchImpl })('u1', NOW), { status: 'NOT_AUTHORIZED', archived: 0 });
  assert.equal(g.calls.length, 0);
});

test('the consent: incremental, and each holder downscoped (reader never modifies, archiver never sends)', () => {
  const u = new URL(authorizationUrl({ clientId: 'c', redirectUri: 'https://r.example/cb', service: 'gmailTidy', state: 's' }));
  assert.equal(u.searchParams.get('scope'), `${SCOPES.gmail} ${MODIFY_SCOPE}`);
  assert.equal(u.searchParams.get('include_granted_scopes'), 'true');
  assert.equal(refreshScopeFor('gmailTidy'), MODIFY_SCOPE);
  assert.equal(refreshScopeFor('gmailSend'), `${SCOPES.gmail} ${SEND_SCOPE}`);
  const stored = `${SCOPES.gmail} ${SEND_SCOPE} ${MODIFY_SCOPE}`;
  assert.equal(accessFor('gmailTidy', { access_token: 'a', scope: MODIFY_SCOPE }, stored), 'a');
  assert.throws(() => accessFor('gmailTidy', { access_token: 'a', scope: `${MODIFY_SCOPE} ${SEND_SCOPE}` }, stored), /SCOPE_TOO_BROAD/);
  assert.throws(() => accessFor('gmail', { access_token: 'a', scope: `${SCOPES.gmail} ${MODIFY_SCOPE}` }, stored), /SCOPE_TOO_BROAD/);
  assert.equal(accessFor('gmailSend', { access_token: 's', scope: `${SCOPES.gmail} ${SEND_SCOPE}` }, stored), 's');
  assert.throws(() => accessFor('gmailTidy', { access_token: 'a', scope: SCOPES.gmail }, SCOPES.gmail), /SCOPE_NOT_GRANTED/);
});

test('04/12/2026: a mail asking him to finish an application and a LinkedIn security notice stay', () => {
  const amazon = m({ from: 'Amazon <noreply@mail.amazon.jobs>', dmarc: 'pass', dmarcFrom: 'mail.amazon.jobs', subject: 'Su solicitud de empleo en Amazon está incompleta', body: 'Gracias por su interés. Siga el estado de su solicitud.', date: DAYS(9) });
  assert.equal(tidyVerdict(amazon, NOW).reason, 'asks him to finish an application');
  assert.equal(tidyVerdict(m({ from: 'LinkedIn <security-noreply@linkedin.com>', dmarc: 'pass', dmarcFrom: 'linkedin.com', subject: 'Lucas, se ha cambiado tu foto de perfil' }), NOW).verdict, null);
});
