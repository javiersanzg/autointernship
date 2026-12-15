// Domain constants shared by the UI, the operations layer and the tests.
// firestore.rules enforces the same lists; test/unit/model-rules-sync.test.js fails if they drift.

// Provisional permission semantics:
// VIEW reads only. PROPOSE adds a proposal or counter-evidence without touching the original.
// EDIT changes the editable fields of that object. ADMIN also manages VIEW/PROPOSE/EDIT grants on it.
export const PERMISSIONS = Object.freeze(['VIEW', 'PROPOSE', 'EDIT', 'ADMIN']);
export const RANK = Object.freeze({ VIEW: 1, PROPOSE: 2, EDIT: 3, ADMIN: 4 });

// Only these object types can ever be shared. Pursuits, profiles, CVs and mail are private by construction.
export const SHAREABLE_TYPES = Object.freeze(['company', 'opportunity', 'research']);

export const COLLECTION = Object.freeze({
  company: 'companies',
  opportunity: 'opportunities',
  research: 'research',
});

// Fields a grantee with EDIT may change. Owner, version bookkeeping and authorship are never here.
export const EDITABLE = Object.freeze({
  company: ['description', 'sectors', 'sharedNotes', 'sourceUrl'],
  opportunity: ['title', 'url', 'location', 'requirements', 'deadline', 'openState', 'lastVerifiedAt', 'sharedNotes'],
  research: ['summary', 'scope', 'restrictions', 'sharedNotes'],
});

// Company -> Opportunity -> Pursuit stay separate (MASTER SPEC v1, R01, Plan v6 section 4.1).
// An Opportunity is a fact about the world; a Pursuit is one user's private process about it.
export const OPEN_STATES = Object.freeze(['OPEN_OBSERVED', 'NOT_SEEN_LATELY', 'CLOSED_CONFIRMED', 'UNKNOWN']);

export const PURSUIT_STATES = Object.freeze([
  'CONSIDERING', 'PREPARING', 'AWAITING_APPROVAL', 'SUBMISSION_ATTEMPTED', 'UNCERTAIN',
  'APPLIED_CONFIRMED', 'INTERVIEWING', 'OFFER', 'REJECTED', 'WITHDRAWN', 'CLOSED',
]);

// Seven claim review states. Every claim enters CONTRIBUTED. Only a human review with a justification changes it.
export const CLAIM_STATES = Object.freeze([
  'CONTRIBUTED', 'UNDER_REVIEW', 'SUPPORTED', 'CONTESTED', 'REFUTED', 'INSUFFICIENT_EVIDENCE', 'SUPERSEDED',
]);
export const CLAIM_LABEL_ES = Object.freeze({
  CONTRIBUTED: 'Aportada', UNDER_REVIEW: 'En revisión', SUPPORTED: 'Respaldada', CONTESTED: 'Discutida',
  REFUTED: 'Refutada', INSUFFICIENT_EVIDENCE: 'Evidencia insuficiente', SUPERSEDED: 'Sustituida',
});

export const PROPOSAL_STATES = Object.freeze(['PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN']);

export function grantId(objectType, objectId, recipientUid) {
  return `${objectType}__${objectId}__${recipientUid}`;
}

// Claim events include the research id: claims of different research never share an event id (review F-1).
export function eventId(entityType, entityId, version, parentId = '') {
  return entityType === 'claim'
    ? `claim__${parentId}__${entityId}__v${version}`
    : `${entityType}__${entityId}__v${version}`;
}
