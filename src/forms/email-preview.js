// What an application by email IS, before anything is sent: the preview that his approval or a policy approval binds
// by its hash, exactly like a portal form's. The recipient is the application address the posting itself states, the
// subject names the role, the body is the checked letter and the CV is his approved one. This module sends nothing
// and imports nothing that sends.
export const EMAIL_CHANNEL = 'email';
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
export const isEmailAddress = (s) => typeof s === 'string' && s.length <= 254 && EMAIL.test(s);

export const applicationSubject = (title, language = 'es') => {
  const role = String(title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
  return /^en/i.test(String(language || '')) ? `Application: ${role}` : `Candidatura: ${role}`;
};

// The preview of one application by email. It carries his address and his CV as items with a value, so the local job's
// coverage rule (formCovered) reads it as a real application, and every value comes from an approved source.
export function emailPreview({ to, title, language, letter, fromEmail, cvName }) {
  return {
    channel: EMAIL_CHANNEL,
    items: [
      { name: 'to', label: 'Para', required: true, kind: 'EMAIL_TO', key: 'to', status: 'FROM_POSTING', value: to },
      { name: 'subject', label: 'Asunto', required: true, kind: 'SUBJECT', key: 'subject', status: 'FROM_POSTING', value: applicationSubject(title, language) },
      { name: 'from', label: 'De', required: true, kind: 'KNOWN', key: 'email', status: 'FROM_APPROVED_FACT', value: fromEmail || null },
      { name: 'body', label: 'Carta', required: true, kind: 'DRAFTED', key: 'coverLetter', status: 'FROM_CHECKED_DRAFT', value: letter || null },
      { name: 'cv', label: 'Currículum', required: true, kind: 'FILE', key: 'cv', status: 'FILE_ATTACHED', value: cvName || null },
    ],
    blockers: [],
  };
}
export const previewValue = (preview, key) => (preview?.items || []).find((i) => i.key === key)?.value ?? null;
