import { AttemptRegistry } from '../forms/attempt.js';

const PWC_HOST = 'pwc.wd3.myworkdayjobs.com';
const normal = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

// This is the measured PwC Workday template. An authenticated message from another
// Workday tenant or a generic acknowledgement cannot confirm this submission.
export function matchesPwcReceipt(message, submission) {
  if (!message || message.dmarc !== 'pass' || message.dmarcFrom !== 'myworkday.com' ||
      !/^[a-z\d_-]{1,100}$/i.test(message.id ?? '') ||
      normal(message.subject) !== 'confirming your pwc job application' ||
      submission.host !== PWC_HOST || submission.portal !== 'workday' || submission.channel !== 'portal') return false;
  const title = normal(submission.title);
  const lag = Date.parse(message.date) - Date.parse(submission.pressedAt);
  const body = normal(message.body);
  return !!title && lag >= 0 && lag <= 60000 && body.includes(`you've applied to ${title} .`);
}

export async function reconcilePwcReceipt(db, tx, ownerUid, mail) {
  const submissions = await tx.get(db.collection('submissions').where('ownerUid', '==', ownerUid));
  const matches = submissions.docs.filter((doc) => matchesPwcReceipt(mail, doc.data()));
  if (matches.length !== 1) return false;
  const submission = matches[0];
  const record = submission.data();
  if (record.status !== 'SUBMIT_UNCONFIRMED' || record.attemptKey !== submission.id) return false;
  const ref = db.collection('attempts').doc(submission.id);
  const attempt = (await tx.get(ref)).data();
  if (!attempt || attempt.ownerUid !== ownerUid || attempt.userId !== ownerUid ||
      attempt.postingKey !== record.postingKey || attempt.state !== 'UNCERTAIN' ||
      attempt.history?.at(-1)?.state !== 'UNCERTAIN' || !attempt.clicked) return false;

  const reference = `gmail:${mail.id}`;
  const registry = new AttemptRegistry({ attempts: { [submission.id]: attempt } });
  registry.confirmFromReceipt({ key: submission.id }, reference);
  const { state, history } = registry.snapshot().attempts[submission.id];
  tx.update(ref, { state, history, submissionStatus: 'SUBMITTED' });
  tx.update(submission.ref, { status: 'SUBMITTED', confirmationRef: reference,
    confirmationText: 'Authenticated PwC Workday acknowledgement matched the role and submission time', confirmedAt: mail.date });
  return true;
}
