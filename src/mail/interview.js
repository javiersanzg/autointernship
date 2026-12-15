// Interview preparation. When the mail reader has classified a reply as INTERVIEW for one of his pursuits, the
// application gets a preparation note: the company, the role, his matching experience and skills from his APPROVED
// profile, and likely questions grounded in the posting text. Deterministic and free: no model writes it, so nothing
// in it can be invented. Every experience is a whole entry of the profile; every question shows its basis, a verbatim
// requirement of the posting, the company or role name, or one of his own experiences.
import { plainText } from '../apply/content.js';

export const NOTES = 'interviewNotes';
export const NOTE_VERSION = 1;
const MAX_QUESTIONS = 8;

const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const has = (text, term) => {
  const t = fold(term).trim();
  if (!t) return false;
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'u').test(fold(text));
};

// Requirement lines of a posting: the list items under a requirements heading, else every list item that names one of
// his skills. Benefits and the like are never questions.
const REQ_HEAD = /requirement|requisit|qualification|what you('ll)? (bring|need|have)|you have|we('re| are) looking for|buscamos|perfil|necesitas|must have|skills/i;
const OTHER_HEAD = /benefit|beneficio|we offer|ofrecemos|perks|about us|sobre nosotros|what we offer/i;
function requirementLines(html, skills) {
  const src = String(html || '');
  const parts = src.split(/(<ul[\s\S]*?<\/ul>)/i);
  const out = [];
  let mode = null;
  for (const part of parts) {
    if (/^<ul/i.test(part)) {
      const items = [...part.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => plainText(m[1]).replace(/\s+/g, ' ').trim()).filter(Boolean);
      for (const it of items) if (it.length <= 200 && (mode === 'req' || (mode !== 'other' && skills.some((s) => has(it, s))))) out.push(it);
    } else {
      const lines = plainText(part).split('\n').map((l) => l.trim()).filter(Boolean);
      const last = lines.at(-1) || '';
      if (last) mode = OTHER_HEAD.test(last) ? 'other' : REQ_HEAD.test(last) ? 'req' : mode === 'req' ? null : mode;
    }
  }
  return [...new Set(out)];
}

// The note for one pursuit, or null when the profile is not approved (no note is built on unapproved facts).
export function buildInterviewNote({ pursuit, posting, profile }) {
  if (!profile || profile.approved !== true) return null;
  const snap = pursuit?.opportunitySnapshot || {};
  const company = String(posting?.company || snap.company || '').trim();
  const role = String(posting?.title || snap.title || '').trim();
  const text = posting?.description ? plainText(posting.description) : '';
  const skills = (profile.skills || []).filter((s) => typeof s === 'string' && s.trim());
  const matchingSkills = text ? skills.filter((s) => has(text, s)) : [];
  const matchingExperience = (profile.experience || [])
    .filter((e) => e && typeof e === 'object')
    .map((e) => ({ e, via: matchingSkills.filter((s) => has(`${e.role || ''} ${e.what || ''}`, s)) }))
    .filter((x) => x.via.length)
    .map(({ e, via }) => ({ org: e.org || '', role: e.role || '', from: e.from || '', to: e.to || '', what: e.what || '', matchedSkills: via }));
  const likelyQuestions = [];
  if (company) likelyQuestions.push({ q: `¿Por qué quieres trabajar en ${company}?`, basis: company, from: 'company' });
  if (role) likelyQuestions.push({ q: `¿Qué te atrae del puesto «${role}»?`, basis: role, from: 'role' });
  for (const line of text ? requirementLines(posting.description, skills) : []) {
    likelyQuestions.push({ q: `La oferta pide «${line}». ¿Qué experiencia tienes con esto?`, basis: line, from: 'posting' });
  }
  for (const x of matchingExperience) if (x.org) likelyQuestions.push({ q: `Cuéntanos qué hiciste en ${x.org}.`, basis: x.org, from: 'profile' });
  return {
    version: NOTE_VERSION, company, role, postingText: !!text,
    matchingSkills, matchingExperience, likelyQuestions: likelyQuestions.slice(0, MAX_QUESTIONS),
  };
}

// The INTERVIEW items of the mail state that the reader linked to one pursuit with confidence.
export function interviewSignals(mailState) {
  const items = Array.isArray(mailState?.items) ? mailState.items : [];
  return items.filter((i) => i?.category === 'INTERVIEW' && i.confidence === 'HIGH' && i.link?.pursuitId);
}

// Write one note per pursuit that an interview mail points at, owned by the pursuit's owner. A note is written once per
// pursuit (the first interview mail): a later mail never rewrites what he may already be reading. Server side only.
export async function writeInterviewNotes(db, { uid, now = new Date().toISOString(), postingIdOf = (id) => id }) {
  const mail = (await db.collection('mailStates').doc(uid).get()).data();
  const profileDoc = await db.collection('approvedProfiles').doc(uid).get();
  const profile = profileDoc.exists ? profileDoc.data() : null;
  const out = { written: 0, kept: 0, skipped: 0 };
  for (const sig of interviewSignals(mail)) {
    const pRef = db.collection('pursuits').doc(sig.link.pursuitId);
    const p = await pRef.get();
    if (!p.exists || p.data().ownerUid !== uid) { out.skipped += 1; continue; }
    const pursuit = { id: p.id, ...p.data() };
    const ref = db.collection(NOTES).doc(p.id);
    if ((await ref.get()).exists) { out.kept += 1; continue; }
    let posting = null;
    if (pursuit.opportunityId) {
      const ps = await db.collection('postings').doc(postingIdOf(pursuit.opportunityId)).get();
      posting = ps.exists ? ps.data() : null;
    }
    const note = buildInterviewNote({ pursuit, posting, profile });
    if (!note) { out.skipped += 1; continue; }
    try {
      await ref.create({ ...note, ownerUid: uid, pursuitId: p.id, opportunityId: pursuit.opportunityId || null, messageId: sig.id, createdAt: now });
      out.written += 1;
    } catch (e) {
      if (e.code === 6 || /already exists/i.test(e.message)) { out.kept += 1; continue; }
      throw e;
    }
  }
  return out;
}
