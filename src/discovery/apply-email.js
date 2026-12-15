// The application email a posting states: a posting that says «envía tu CV a x@empresa.com» can be answered by mail,
// without a portal and without its CAPTCHA. Only an address the text itself puts next to apply wording counts;
// privacy, data-protection and no-reply addresses never do, and two different candidate addresses make the posting
// ambiguous (null), because guessing which one receives applications could send his CV to the wrong inbox. Pure: the
// text is untrusted data and is only matched, never followed.

const ADDRESS = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,4}\.[A-Za-z]{2,24}/g;
// Words that say "apply / send your CV here", in the languages his postings come in.
const APPLY = /\b(apply|applying|application|applications|send (?:us )?(?:your )?(?:cv|resume|r[ée]sum[ée]|application)|cv|c\.v\.|curr[ií]cul(?:um|o)|resume|candidatura|candidaturas|candidat[oa]s?|inscr[ií]b|post[uú]la|env[ií]a(?:nos|r)?|m[aá]nda(?:nos)?|rem[ií]te(?:nos)?|solicitud|bewerb\w*|candidature|postuler)\b/i;
// Mailboxes that never receive applications.
const NOT_APPLY_LOCAL = /^(no-?reply|noreply|do-?not-?reply|donotreply|privacy|privacidad|privacidade|gdpr|rgpd|dpo|lopd|datos|dataprotection|data-protection|data\.protection|protecciondedatos|proteccion\.datos|legal|compliance|unsubscribe|abuse|postmaster|webmaster|mailer-daemon|press|prensa|media|marketing|newsletter|support|soporte|help|ayuda|billing|facturacion|invoices?|accounting|sales|ventas|security|whistleblow\w*|canaletico|canal\.etico|etica|ethics|accommodations?|accessibility|disability|adjustments?|(?:[a-z]+[._-])?(?:accommodations?|accessibility|disability|adjustments?))([._+-]|$)/i;
// Context that says the address is about personal data, not applications. A disability or accessibility mailbox.
const PRIVACY = /(reasonable accommodation|accommodations? (?:during|request|for)|accessibility|disabilit|adjustments? to (?:apply|the application)|privacy|privacidad|protecci[oó]n de datos|data protection|datenschutz|gdpr|rgpd|lopd|derechos de acceso|arco|right to (?:access|erasure)|ejercer (?:sus|tus) derechos|unsubscribe|darte de baja)/i;
const IMAGE_OR_ASSET = /\.(png|jpe?g|gif|svg|webp|css|js)$/i;
// An address offered for questions or doubts about the application is a help desk, never where the application goes
// (one extractor since the sources merge: the CAPTCHA reroute calls this
// function).
const QUESTIONS = /(question|queries|query|enquir|inquir|doubt|consulta|duda|pregunta|aclaraci|\bhelp\b|ayuda|assistance|asistencia|contact us|cont[aá]cta(nos)?|informaci[oó]n adicional|more information|m[aá]s informaci[oó]n)/i;

// The address must be OFFERED as where the application goes, and a sentence that refuses it, speaks of someone else,
// or only names a person is out. Offered: a send/apply verb aimed at the address just before it («send your CV to x»,
// «envía tu CV a x», «email x», «candidaturas: x»), or the address followed by a purpose of sending the application
// («x para enviar tu candidatura», «x with your CV»). When in doubt, none. The seventh delta review (T1 minors)
// widened what counts as offering the address: «enviarnos», «haznos llegar», «al correo (electrónico)», «a la
// dirección», «the following email address:», «se recibirán en».
const SEND_VERB = '(?:send|sending|submit|submitting|forward|e-?mail|e-?mailing|mail|apply|aplica|enviando|mandando|remitiendo|env[ií]a(?:nos|r|rnos|d)?|enviad|rem[ií]te(?:nos)?|remitir(?:nos)?|m[aá]nda(?:nos)?|mandar(?:nos)?|dirige|dirigir|escr[ií]be(?:nos)?|escribir(?:nos)?|haz(?:nos)? llegar|hacer(?:nos)? llegar)';
const TO_ADDRESS = '(?:to|at|a|al|en)(?:\\s+(?:the\\s+)?(?:following\\s+)?(?:e-?mail(?:\\s+address)?|address|la direcci[oó]n(?:\\s+de\\s+correo(?:\\s+electr[oó]nico)?)?|el correo(?:\\s+electr[oó]nico)?|correo(?:\\s+electr[oó]nico)?|direcci[oó]n))?';
const OFFER_BEFORE = new RegExp(`(?:\\b${SEND_VERB}\\b[^.;\\n]{0,90}?\\b${TO_ADDRESS}\\s*:?|\\b(?:e-?mail(?:\\s+address)?|send to|applications?|candidaturas?|cv|curr[ií]culum|curr[ií]culos|resumes?)\\s*:|\\bto apply,?\\s+(?:e-?mail|write to|send (?:it )?to)|\\b(?:e-?mail|escr[ií]be(?:nos)? a)|\\bse (?:recibir[aá]n|reciben|recogen|gestionan) en)\\s*$`, 'i');
const OFFER_AFTER = /^\s*(?:,\s*)?(?:para (?:enviar|remitir|mandar|recibir) (?:tu|su|vuestra|las|los)? ?(?:cv|curr[ií]cul\w*|candidatura\w*|solicitud\w*)|with (?:your|a) (?:cv|resume|r[ée]sum[ée]|cover letter|application)|con (?:tu|su) (?:cv|curr[ií]cul\w*|candidatura))/i;
// A sentence that refuses the address, or says applications go elsewhere. The seventh delta review narrowed the bare
// «no» and «not» to negations of sending, applying or accepting, so «no es necesaria experiencia» or «(no cover
// letter needed)» no longer refuse a real address, while «do not send», «no envíes», «will not be considered» still
// do. The eighth delta review (U1): English accepting and reviewing verbs refuse too, after any negation, in either
// language.
const REFUSED = /(\b(?:do not|don['’]t|does not|doesn['’]t|cannot|can['’]t|will not|won['’]t|never|please do not|please don['’]t|no|not|nunca|no longer|stopped)\s+(?:send|email|e-mail|mail|submit|apply|accept\w*|consider\w*|review\w*|process\w*|read\w*|answer\w*|respond\w*|reply\w*|env[ií]e[ns]?|env[ií]es|mandes|remitas|aceptamos|aceptan|admitimos|admiten|se aceptan|se admiten|se tendr[aá]n en cuenta|se valorar[aá]n|se revisar[aá]n|se leer[aá]n|se responder[aá]n|revisamos|respondemos|contestamos)\b|will not be (?:considered|accepted|reviewed)|won['’]t be (?:considered|accepted|reviewed)|not be (?:considered|accepted|reviewed)|not accepted|(?:stopped|no longer|ya no) (?:accept|acept)\w*|\bonly (?:through|via|on|at)\b|\b(?:s[oó]lo|[uú]nicamente) (?:a trav[eé]s|por|en|mediante)\b|\binstead\b|\ben lugar de\b)/i;
// Someone else's application, or a person who reviews or contacts him: never his inbox for applications. «their CV» is
// someone else's only when the sentence is not addressed to the candidates themselves («interested candidates should
// email their CV» is the posting talking to him).
const SOMEONE_ELSE = /(referr|referral|refer a friend|if you know someone|know someone who|si conoces a alguien|conoces a alguien|recomienda a|recomendar a|su cv de|reviewed by|will contact you|will be in touch|te contactar|se pondr[aá] en contacto|recruiter|reclutador[a]?|hiring manager|(?<!candidates should (?:e-?mail|send|submit) )\btheir cv\b)/i;
// A general CV inbox, a talent pool, other roles, future openings or unsolicited applications (seventh delta review,
// T1): judged on the address's sentence AND the one before it, because the lead-in is usually its own question. Such
// a box is never this posting's application address.
const GENERAL_BOX = /(don['’]t see|do not see|can['’]t find|cannot find|not the right (?:fit|role)|not (?:a|the) (?:right )?fit|other (?:roles|positions|openings|opportunities|vacancies)|future (?:roles|positions|openings|opportunities|vacancies)|in the future|join us in the future|keep (?:it|your cv|your resume) on file|on file|talent (?:pool|community|network|database)|general (?:applications?|inbox)|spontaneous|open applications?|unsolicited|speculative|candidaturas? espont[aá]neas?|autocandidatura|no encuentras|no ves|otras? (?:ofertas|vacantes|posiciones|oportunidades)|futuras? (?:ofertas|vacantes|posiciones|oportunidades|procesos)|bolsa de (?:empleo|talento|trabajo)|base de datos de (?:candidatos|cv)|outside the eu|outside (?:of )?europe|fuera de la ue|from outside|always looking|always on the lookout|siempre (?:estamos )?buscando|hear about|new openings|upcoming (?:roles|openings|positions)|keep an eye|nuevas? (?:ofertas|vacantes|oportunidades)|pr[oó]ximas? (?:ofertas|vacantes|procesos))/i;
// A positive tie to applying for THIS posting, in the address's sentence or the one before it (eighth delta review, U1):
// without it the address is none, however it is offered. A generic «send your CV» is not a tie.
const THIS_POSTING = /(\bto apply\b|\bapply (?:for|to) (?:this|the) (?:role|position|internship|job|offer|vacancy|opening|programme|program)\b|\bapply by e-?mail\b|\bapply by (?:sending|e-?mailing|writing|submitting)\b|\baplica (?:enviando|mandando|escribiendo)\b|\bcan apply by\b|interested candidates|interested applicants|if you are interested|if you(?:['’]re| are) interested in (?:this|the)|\bcandidates should\b|\bapplicants should\b|interesad[oa]s|si te interesa|si est[aá]s interesad[oa]|para (?:aplicar|optar|inscribirte|postularte|presentar tu candidatura) (?:a|en|para) (?:esta|este|la|el) (?:oferta|posici[oó]n|puesto|vacante|pr[aá]ctica|beca|programa)|indicando (?:la |el )?(?:referencia|ref\b|t[ií]tulo|puesto|nombre de la oferta)|(?:quoting|with) (?:the )?(?:reference|job title|ref\b)|(?:^|\s)(?:applications?|candidaturas?)\s*:|\b(?:las )?candidaturas se (?:recibir[aá]n|reciben|recoger[aá]n|gestionar[aá]n) en\b|\bapplications (?:will be|are) (?:received|accepted) (?:at|by e-?mail at)\b)/i;
// The posting itself names its portal or button as the way to apply: then the address is not this posting's channel.
const PORTAL_APPLY = /(click (?:on )?(?:the )?["«]?apply|press (?:the )?["«]?apply|apply (?:through|via|on|using) (?:the|our|this) (?:link|button|portal|website|careers? (?:page|site)|form|platform)|apply (?:online )?(?:through|via) (?:the )?(?:link|button) (?:below|above)|inscr[ií]bete (?:en|a trav[eé]s de) (?:el|nuestro|la|nuestra) (?:portal|web|p[aá]gina|plataforma|enlace)|aplica (?:en|a trav[eé]s de) (?:el|nuestro|la) (?:portal|web|enlace|bot[oó]n)|pulsa (?:en )?["«]?(?:inscribirme|aplicar|apply))/i;

// One address, lower-cased, or null.
export function applicationEmailOf(...texts) {
  // Tags go first, so «Candidaturas: <a href="mailto:x">x</a>» reads as «Candidaturas: x».
  const s = texts.filter((t) => t != null).map(String).join('\n').replace(/<[^>]*>/g, ' ').replace(/mailto:/gi, ' ').replace(/[ \t]+/g, ' ');
  // A posting that sends him to its portal has no email channel, whatever an address elsewhere in it says (T1).
  if (PORTAL_APPLY.test(s)) return null;
  const found = new Set();
  // Every address that survives the exclusions counts as a candidate before the offer test: two candidates are
  // ambiguous («send your CV to a@ or b@»), whichever of them the offer wording sits next to.
  const candidates = new Set();
  for (const m of s.matchAll(ADDRESS)) {
    const addr = m[0].replace(/\.+$/, '');
    if (IMAGE_OR_ASSET.test(addr)) continue;
    const local = addr.split('@')[0];
    if (NOT_APPLY_LOCAL.test(local)) continue;
    const before = s.slice(Math.max(0, m.index - 160), m.index);
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 60);
    // The sentence the address sits in: privacy wording there rules it out, apply wording there admits it.
    const sentence = `${before.split(/[.!?\n](?=\s|$)/).pop()} ${after.split(/[.!?\n](?=\s|$)/)[0]}`;
    if (PRIVACY.test(sentence) || QUESTIONS.test(sentence)) continue;
    if (!APPLY.test(sentence)) continue;
    if (REFUSED.test(sentence) || SOMEONE_ELSE.test(sentence)) continue;
    // The sentence before counts for the general-box test: its lead-in is often its own question.
    const parts = before.split(/[.!?\n](?=\s|$)/);
    const context = `${parts.length > 1 ? parts[parts.length - 2] : ''} ${sentence}`;
    if (GENERAL_BOX.test(context) || REFUSED.test(context)) continue;
    candidates.add(addr.toLowerCase());
    if (!THIS_POSTING.test(context)) continue;
    const lead = before.split(/[.!?\n](?=\s|$)/).pop();
    const tail = after.split(/[.!?\n](?=\s|$)/)[0];
    if (!OFFER_BEFORE.test(lead) && !OFFER_AFTER.test(tail)) continue;
    found.add(addr.toLowerCase());
  }
  return found.size === 1 && candidates.size === 1 ? [...found][0] : null;
}

// The posting with its application email when its text states one; otherwise the posting unchanged.
export function withApplyEmail(p, ...raw) {
  const e = applicationEmailOf(p?.text, ...raw);
  return e ? { ...p, applyEmail: e } : p;
}
