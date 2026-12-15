// The email channel of the application sender: the submitter sendApproved uses for an attempt whose channel is
// `email`. It is the ONLY importer of src/mail/gmail-send.js, and its only caller is sendApproved
// (src/forms/sending.js) after reserveSlot granted the slot; scripts/local-apply.mjs builds it, and only when the
// control document has emailChannel on. As a second lock it refuses to send unless the reservation of this very
// attempt exists (submissions/{key} SUBMITTING, his uid), so no other path can reach gmail.send even by calling it
// directly. The guards of a portal press hold here too: the approved preview hash must be the current one, rebuilt
// from today's data; beforeClick is asked just before the send; the attempt's state machine spends its single click;
// and the outcome is Gmail's own answer: an id is a confirmed send, a 4xx a refusal, anything else uncertain and
// never retried.
import { readFile } from 'node:fs/promises';
import { AttemptRegistry, previewHash } from './attempt.js';
import { emailPreview, previewValue, EMAIL_CHANNEL } from './email-preview.js';
import { buildApplicationMime, gmailSend, isEmailAddress } from '../mail/gmail-send.js';

export function createEmailSubmitter({ db, tokenFor, fetchImpl = fetch, resolveFile = async (ref) => ref, read = readFile, now = () => new Date().toISOString() }) {
  return async function submitByEmail({ attempt, ownerUid, approvalHash, facts = {}, files = {}, content, beforeClick, onPress }) {
    const sub = await db.collection('submissions').doc(attempt.key).get();
    if (!sub.exists || sub.data().ownerUid !== ownerUid || sub.data().status !== 'SUBMITTING') return { stopped: 'NO_RESERVATION' };
    if (attempt.channel !== EMAIL_CHANNEL || attempt.preview?.channel !== EMAIL_CHANNEL) return { stopped: 'NOT_AN_EMAIL_APPLICATION' };
    const to = previewValue(attempt.preview, 'to');
    if (!isEmailAddress(to) || to !== attempt.reroute?.email) return { stopped: 'NO_APPLICATION_ADDRESS' };
    if (!content?.letter) return { stopped: 'LETTER_CHECK_FAILED' };
    if (!files.cv) return { stopped: 'NO_APPROVED_CV' };
    // the preview as it would be built today must be the one approved
    const today = emailPreview({ to, title: attempt.title, language: attempt.letter?.language, letter: content.letter, fromEmail: facts.email, cvName: files.cv });
    if (previewHash(today) !== approvalHash || previewHash(attempt.preview) !== approvalHash) return { stopped: 'PREVIEW_CHANGED' };
    let data;
    try { data = await read(await resolveFile(files.cv)); } catch { return { stopped: 'NO_APPROVED_CV' }; }
    if (!data?.length || data.subarray(0, 5).toString('latin1') !== '%PDF-') return { stopped: 'NO_APPROVED_CV' };
    let accessToken;
    try { accessToken = await tokenFor(ownerUid, 'gmailSend'); } catch (e) { return { stopped: 'EMAIL_NOT_AUTHORIZED', detail: String(e?.code || e?.message || e).slice(0, 80) }; }
    if (!accessToken) return { stopped: 'EMAIL_NOT_CONNECTED' };
    const name = String(files.cv).split(/[\\/]/).pop();
    const raw = buildApplicationMime({ to, subject: previewValue(today, 'subject'), body: content.letter, attachment: { name, data, mime: 'application/pdf' } });
    const { _id, ...rec } = attempt;
    const reg = new AttemptRegistry({ attempts: { [attempt.key]: structuredClone({ ...rec, userId: rec.userId || ownerUid }) } });
    reg.approve({ key: attempt.key }, { by: ownerUid, hash: approvalHash });
    reg.beginSubmission({ key: attempt.key });
    const why = beforeClick ? await beforeClick() : null;
    if (why) return { stopped: why };
    const { token } = reg.spendClick({ key: attempt.key });
    const pressedAt = now();
    if (onPress) await onPress();
    const outcome = await gmailSend({ fetchImpl, accessToken, raw });
    reg.recordOutcome({ key: attempt.key }, { ...outcome, token });
    return { pressedAt, outcome: { kind: outcome.kind, reference: outcome.reference || null, message: outcome.message || null, text: outcome.text || null }, snapshot: reg.snapshot().attempts[attempt.key] };
  };
}
