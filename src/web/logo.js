// The Autointernship mark: an A drawn as a path that climbs, with the goal where the crossbar would be, white on the
// action blue. The same drawing is the favicon (public/favicon.svg).
export const LOGO_SVG = '<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true" focusable="false"><rect width="64" height="64" rx="14" fill="#0071e3"/><path d="M14.5 49 32 14l17.5 35" fill="none" stroke="#fff" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="32" cy="39" r="5.2" fill="#fff"/></svg>';

export function brandMark(cls = 'brand-mark') {
  const s = document.createElement('span');
  s.className = cls;
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = LOGO_SVG; // a constant of this module, never data
  return s;
}
