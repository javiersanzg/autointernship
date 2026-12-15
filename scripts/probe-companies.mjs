// measure «Buscar empresa»'s probe on real companies, read-only, with the headless render the local job provides.
// node scripts/probe-companies.mjs [--no-render] [--no-read] [--only "Name"] For each company: probeCompany (careers
// page, its links, sibling subdomains, one render, Workday tenant by name, slug probes), then every board found is
// read once through fetchBoard, as the night would, and its postings counted. Public GET/POST reads of job listings
// only, through the shared RateLimiter (one request a second per host), robots.txt obeyed for every company page. No
// Firestore, no key, nothing written anywhere but stdout.
import { probeCompany } from '../src/discovery/company-probe.js';
import { RateLimiter, fetchBoard, postingsOf, boardFound } from '../src/discovery/discovery.js';
import { createRenderer } from '../src/discovery/render.js';
import { inSpain } from '../src/discovery/places.js';

const COMPANIES = [
  { name: 'Deloitte', careerUrl: 'https://deloitte.com/jobs' },
  { name: 'NVIDIA', careerUrl: 'https://www.nvidia.com/en-us/about-nvidia/careers/' },
  { name: 'IBM', careerUrl: 'https://www.ibm.com/careers' },
  { name: 'EY', careerUrl: 'https://ey.com/careers' },
  { name: 'Accenture', careerUrl: 'https://www.accenture.com/us-en/careers' },
  { name: 'NTT DATA', careerUrl: 'https://careers.nttdata.com' },
  { name: 'Nunsys' },
  { name: 'Aunoa' },
  { name: 'Imperia SCM' },
];
const has = (f) => process.argv.includes(f);
const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1] : null; })();
const render = has('--no-render') ? null : createRenderer();
const limiter = new RateLimiter(1000);
const rows = [];
try {
  for (const c of COMPANIES.filter((x) => !only || x.name === only)) {
    const t0 = Date.now();
    const r = await probeCompany(c, { limiter, render });
    const boards = [];
    for (const b of r.boards) {
      let read = null;
      let spain = null;
      if (!has('--no-read')) {
        const res = await fetchBoard({ ats: b.ats, board: b.board }, { limiter, retries: 1 });
        const list = boardFound(res, b.ats) ? postingsOf(b.ats, res, b.board) : null;
        read = list ? list.length : `error: ${String(res.error || res.status || 'no postings').slice(0, 80)}`;
        spain = list ? list.filter((p) => inSpain(p.location)).length : null;
      }
      boards.push({ board: `${b.ats}:${b.board}`, via: b.via, listed: b.postings, read, spain });
    }
    const row = { company: c.name, status: r.status, careersUrl: r.careersUrl, boards, unsupported: r.unsupported, requests: r.requests, seconds: Math.round((Date.now() - t0) / 1000), tried: r.tried };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
} finally {
  if (render) await render.close();
}
const read = rows.filter((x) => x.boards.some((b) => typeof b.read === 'number' ? b.read > 0 : b.listed > 0));
console.log(`\nSUMMARY ${read.length}/${rows.length} companies with postings read`);
for (const x of rows) console.log(`${x.company.padEnd(12)} ${x.status.padEnd(18)} ${x.boards.map((b) => `${b.board} listed=${b.listed} read=${b.read} spain=${b.spain} (${b.via})`).join(' | ') || '-'}`);
