// a portal shaped like SmartRecruiters' oneclick-ui, shared by test/e2e/shadow-form.test.js and the session
// rehearsal.
export const POSTING = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Legal AI Intern</title><body><h1>Legal AI Intern</h1>
  <p>Join us.</p><a href="/oneclick-ui/company/X/publication/1?dcr_ci=X">I'm interested</a></body></html>`;
export const JS = `
const shadowed = (tag, inner) => customElements.define(tag, class extends HTMLElement {
  connectedCallback() { if (this.shadowRoot) return; const r = this.attachShadow({ mode: 'open' }); r.innerHTML = inner(this); } });
shadowed('spl-input', (h) => (h.getAttribute('label') ? '<label for="' + h.id + '">' + h.getAttribute('label') + (h.hasAttribute('required') ? '*' : '') + '</label>' : '') + '<input id="' + h.id + '" type="' + (h.getAttribute('type') || 'text') + '" aria-required="' + h.hasAttribute('required') + '">');
shadowed('spl-textarea', (h) => '<label for="' + h.id + '">' + h.getAttribute('label') + '</label><textarea id="' + h.id + '"></textarea>');
shadowed('spl-dropzone', (h) => '<label for="' + h.getAttribute('data-test') + '-file">Choose a file or drop it here</label><input type="file" id="' + h.getAttribute('data-test') + '-file">');
shadowed('spl-dropdown-search', (h) => '<input type="text" aria-label="' + h.getAttribute('arialabel') + '">');
shadowed('spl-phone-field', (h) => '<label>Phone number*</label><spl-dropdown-search slot="search" arialabel="Search by country/region or code"></spl-dropdown-search><spl-input id="tel-1" type="tel" required splarialabel="Phone number"></spl-input>');
`;
export const APPLY = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Apply</title><body><main><oc-oneclick-form>
  <div class="form-section"><spl-dropzone data-test="apply-with-resume-container"></spl-dropzone></div>
  <div class="form-section">
    <spl-input id="first-name-input" label="First name" required></spl-input>
    <spl-input id="last-name-input" label="Last name" required></spl-input>
    <spl-input id="email-input" type="email" label="Email" required></spl-input>
    <spl-input id="confirm-email-input" type="email" label="Confirm your email" required></spl-input>
    <spl-phone-field label="Phone number" required></spl-phone-field>
    <spl-input id="linkedin-input" label="LinkedIn"></spl-input>
  </div>
  <div class="form-section"><spl-dropzone data-test="resume-upload"></spl-dropzone></div>
  <div class="form-section"><spl-textarea id="hiring-manager-message-input" label="Let the company know about your interest working there"></spl-textarea></div>
  <button type="button">Submit</button></oc-oneclick-form></main><script>${JS}</script></body></html>`;

