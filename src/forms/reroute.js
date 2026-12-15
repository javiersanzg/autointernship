// CAPTCHA-free channels. Nothing here solves, bypasses, outsources or evades a CAPTCHA, nor touches the page that
// shows one: it reads only what is already stored (the posting's own text, the catalogue of postings). For an attempt
// stopped by a CAPTCHA, in this order: 1. another ATS listing of the same job (same company, same title) on a
// supported portal that is not one of the portals measured to load a CAPTCHA, never tried before for this attempt:
// the attempt is pointed at it and filled again by the dry run, which stops again if that page shows a CAPTCHA (then
// the next one, or the next channel); 2. an application email address stated in the posting text (exactly one, next
// to words about applying): the attempt becomes an application by email, with its own preview built from his approved
// data, awaiting a yes like any other; 3. otherwise it is parked in the optional assisted queue: no notification, not
// counted as pending for him. A rerouted attempt keeps its key, so it goes through the same eligibility and the same
// slot reservation; its submission names both posting keys, so one job is never sent twice by two channels
// (reserveSlot).
import { AttemptRegistry } from './attempt.js';
import { checkedContent, cvFileRef } from './local-job.js';
import { isSupportedPortal, portalOf } from './live.js';
import { emailPreview, EMAIL_CHANNEL, isEmailAddress } from './email-preview.js';
import { effectiveControl } from './caps.js';
import { CONTROL } from './sending.js';
import { applicationUrl } from '../nightly/prepare.js';
import { idOf } from '../nightly/store.js';

export const CAPTCHA_PORTALS = Object.freeze(new Set(['greenhouse', 'lever', 'recruitee']));
// The one application address a posting states, or null: since the sources merge there is ONE extractor, the one
// discovery stores as applyEmail (src/discovery/apply-email.js), with every exclusion (privacy, accommodations, an address
// for questions or doubts about the application, two candidates). The reroute reads the stored applyEmail first and this
// same function for a posting stored before discovery extracted it.
export { applicationEmailOf as findApplicationEmail } from '../discovery/apply-email.js';

const norm = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Another listing of the same job, or null. `candidates` are postings of the same company from the catalogue.
export function findAlternativeListing({ attempt, posting, candidates, tried = [] }) {
  const title = norm(posting?.title || attempt.title);
  const company = norm(posting?.company || attempt.company);
  const seen = new Set([attempt.url, attempt.reroute?.originalUrl, ...tried].filter(Boolean));
  const alts = (candidates || []).filter((p) => p.key && p.key !== attempt.postingKey && norm(p.title) === title && norm(p.company) === company
    && isSupportedPortal(p.key) && !CAPTCHA_PORTALS.has(portalOf(p.key)))
    .map((p) => ({ postingKey: p.key, url: applicationUrl(p) }))
    .filter((x) => x.url.url && !x.url.blocked && !seen.has(x.url.url))
    .sort((x, y) => x.postingKey.localeCompare(y.postingKey));
  return alts.length ? { postingKey: alts[0].postingKey, url: alts[0].url.url } : null;
}

const stateOf = (a) => (a?.history || []).at(-1)?.state || 'PREPARED';
const isCaptcha = (a) => a.blockedBy === 'CAPTCHA' || a.sendBlockedBy === 'CAPTCHA';
const docs = async (q) => (await q.get()).docs.map((d) => ({ ...d.data(), _id: d.id }));

export async function rerouteCaptchaAttempts(db, { ownerUid, now = new Date().toISOString(), log = () => {} }) {
  const out = { portal: 0, email: 0, parked: 0, unchanged: 0 };
  // Its own switch, nightlyControl/sending.reroute (absent or not exactly true: off): off, nothing is written. Read again
  // inside each transaction below, so turning it off mid-run stops the next write.
  const on = (data) => !!data && data.ownerUid === ownerUid && effectiveControl(data).reroute === true;
  const ctlRef = db.collection(CONTROL.collection).doc(CONTROL.doc);
  if (!on((await ctlRef.get()).data())) return { ...out, off: true };
  const prof = await db.collection('approvedProfiles').doc(ownerUid).get();
  const profile = prof.exists && prof.data().approved === true ? prof.data() : null;
  const attempts = (await docs(db.collection('attempts').where('ownerUid', '==', ownerUid)))
    .filter((a) => isCaptcha(a) && ['PREPARED', 'FILLED', 'AWAITING_APPROVAL'].includes(stateOf(a)) && !a.handSent);
  for (const a of attempts) {
    const posting = (await db.collection('postings').doc(idOf(a.postingKey)).get()).data() || null;
    const tried = [...(a.reroute?.tried || []), a.url].filter(Boolean);
    // 1. another listing of the same job (only from PREPARED: the dry run fills it again from there)
    let plan = null;
    if (stateOf(a) === 'PREPARED' && posting?.company) {
      const candidates = await docs(db.collection('postings').where('company', '==', posting.company));
      const alt = findAlternativeListing({ attempt: a, posting, candidates, tried });
      if (alt) plan = { kind: 'portal', alt };
    }
    // 2. the application address the posting states, with his approved data and a letter that passes its check
    if (!plan && profile) {
      // Ninth delta review (V1): never an address read out of free text. Whether an inbox is THIS posting's
      // application channel cannot be told reliably from prose, and the measured yield of that path was 0. Only a
      // posting whose source states, as structured data, that it is applied to by email takes this channel.
      const stated = posting?.applyMethod === 'email' && typeof posting?.applyEmail === 'string' && isEmailAddress(posting.applyEmail.trim().toLowerCase()) ? posting.applyEmail.trim().toLowerCase() : null;
      const email = stated;
      const cv = a.cvId ? (await db.collection('cvs').doc(a.cvId).get()).data() : null;
      const { content } = checkedContent(a, profile, posting);
      if (email && content && cv?.approved === true && cv.ownerUid === ownerUid && cv.fileRef && profile.facts?.email) {
        plan = { kind: 'email', email, preview: emailPreview({ to: email, title: a.title || posting?.title, language: a.letter?.language, letter: content.letter, fromEmail: profile.facts.email, cvName: cvFileRef(cv) }) };
      }
    }
    const ref = db.collection('attempts').doc(a.key);
    const result = await db.runTransaction(async (tx) => {
      const [cur, ctlSnap] = await Promise.all([tx.get(ref), tx.get(ctlRef)]);
      if (!on(ctlSnap.data())) return 'changed';
      const c = cur.exists ? cur.data() : null;
      if (!c || c.ownerUid !== ownerUid || !isCaptcha(c) || (c.history || []).length !== (a.history || []).length) return 'changed';
      if (!plan) {
        if (c.parked) return 'unchanged';
        tx.set(ref, { parked: { reason: 'CAPTCHA', at: now, queue: 'assisted-optional' } }, { merge: true });
        return 'parked';
      }
      const reroute = { from: 'CAPTCHA', at: now, originalUrl: a.reroute?.originalUrl || a.url, originalPostingKey: a.postingKey, tried };
      if (plan.kind === 'portal') {
        tx.set(ref, { url: plan.alt.url, reroute: { ...reroute, channel: 'portal', postingKey: plan.alt.postingKey }, channel: 'portal', blockedBy: null, blockedDetail: null, parked: null }, { merge: true });
        return 'portal';
      }
      const { _id, ...rec } = c;
      const reg = new AttemptRegistry({ attempts: { [a.key]: structuredClone(rec) } });
      if (stateOf(c) === 'AWAITING_APPROVAL') reg.move({ key: a.key }, 'FILLED', { note: 'CAPTCHA: candidatura por correo a la dirección de la oferta' });
      if (stateOf(c) === 'PREPARED') reg.move({ key: a.key }, 'FILLED', { note: 'CAPTCHA: candidatura por correo a la dirección de la oferta' });
      const hash = reg.setPreview({ key: a.key }, plan.preview);
      reg.requestApproval({ key: a.key });
      tx.set(ref, { ...reg.snapshot().attempts[a.key], ownerUid, previewHash: hash, channel: EMAIL_CHANNEL, reroute: { ...reroute, channel: EMAIL_CHANNEL, email: plan.email },
        blockedBy: null, blockedDetail: null, blockers: [], sendBlockedBy: null, sendBlockedDetail: null, parked: null, fillVerified: true, fillMode: 'email' });
      return 'email';
    });
    if (result === 'changed' || result === 'unchanged') out.unchanged += 1; else { out[result] += 1; log(`attempt ${a.key.slice(0, 8)} CAPTCHA -> ${result}`); }
  }
  return out;
}
