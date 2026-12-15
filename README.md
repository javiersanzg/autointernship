# Autointernship

**A self-hosted system that finds internships every night, judges them against your profile, and leaves each application filled in and waiting for your click.**

[![Tests](https://github.com/javiersanzg/autointernship/actions/workflows/tests.yml/badge.svg)](https://github.com/javiersanzg/autointernship/actions/workflows/tests.yml)
![Node](https://img.shields.io/badge/node-22%2B-1B1B1F)
![Backend](https://img.shields.io/badge/backend-Firebase-0B5D5A)
![AI](https://img.shields.io/badge/AI-Claude%20API-0B5D5A)
![License](https://img.shields.io/badge/license-MIT-1B1B1F)

![The Prepare page: a letter and a filled form wait for a yes. Invented demo data](docs/images/prepare.png)

The demo runs on your computer with invented people and offers. It needs no account, no API key and no cloud.

---

## Why

Looking for an internship is mostly clerical work: opening the same career pages, reading the same requirements, and typing your phone number into the same form again.

Tools that automate it tend to go wrong in one of two ways. They send hundreds of generic applications, or they let a model make up an answer about you. This one takes the opposite view: **the machine does the reading and the typing, and it only states facts you approved.**

## What it does

| Step | What happens |
|---|---|
| **Discover** | Reads public job boards and career sites every night: Greenhouse, Lever, Ashby, SmartRecruiters, Teamtailor, Recruitee, Personio, Workday, SAP SuccessFactors, Amazon, Apple, Microsoft and AMD |
| **Judge** | Extracts the requirements with Claude, then matches them with plain rules. Every result comes with its reasons, not an opaque score |
| **Check viability** | Flags dates that do not fit an academic internship, and compares pay with the cost of a room in that city |
| **Prepare** | Drafts a cover letter, then checks its claims about you against your approved profile |
| **Fill** | Opens the real form, plans each answer, fills a copy and reads every field back |
| **Hand over** | Opens the filled form in a window on your computer. You pass the CAPTCHA and press send |
| **Follow up** | Reads your mailbox, recognises receipts, interviews and rejections, and writes a short daily digest |

## How it works

```mermaid
flowchart LR
    subgraph Cloud["Every night, in Firebase"]
        D[Discover<br/>job boards] --> R[Research<br/>Claude API]
        R --> M[Match<br/>plain rules]
        M --> P[Prepare<br/>letter + checker]
    end
    P --> F[(Firestore)]
    F --> W[Web app]
    subgraph PC["On your computer"]
        L[Local job<br/>dry-run fill] --> Q[Assisted window<br/>you press send]
    end
    F <--> L
    Q --> F
```

More detail in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

You need **Node 22+** and **Java 21+** (for the Firestore emulator).

```bash
git clone https://github.com/javiersanzg/autointernship.git
cd autointernship
npm install
npx playwright install chromium
npm run demo
```

Open http://127.0.0.1:5180 and sign in with a demo account:

| Account | Email | Password |
|---|---|---|
| Lucía | `lucia@demo.autointernship.test` | `demo-local-2026` |
| Mateo | `mateo@demo.autointernship.test` | `demo-local-2026` |

`npm run demo` runs a whole simulated night first, with invented job boards and a fake model, and then opens the app with the result. Open **Preparar** to see an application waiting for your yes.

To use it with your own data, Firebase project and API key, follow [docs/SETUP.md](docs/SETUP.md).

## Ground rules

These live in code and have tests. They are not left to a prompt.

- **It does not make things up about you.** Answers come from facts you approved. Unknown questions are left for you.
- **It never solves a CAPTCHA.** It parks the application and hands it to you.
- **It respects a block.** Company career pages are checked against `robots.txt` first, and a refusal is recorded, not worked around. The public job board APIs have two exceptions, [listed below](#limits-worth-knowing).
- **An approval covers only the preview you saw.** If the form changes, it needs a new yes.
- **An unclear result is never reported as sent.** Without a readable confirmation, it says so.
- **Job postings and emails are untrusted data.** Instructions hidden inside them are not followed.
- **Private data stays private.** Firestore rules keep each profile, letter and application readable only by its owner.
- **Spending has a ceiling.** Every model call reserves its cost against a budget first.

## In numbers

From about a month of real use by one person, in November and December 2026:

| | |
|---|---|
| Postings collected | about 25,000 |
| Sources read in one night | 191 |
| Claude API cost in November | 13 USD |
| Code | about 17,000 lines, plus as many of tests |

## Tests

```bash
npm run test:unit      # model, readers, form planner, letters, mail
npm run test:rules     # Firestore security rules, against the emulator
npm run test:nightly   # the nightly worker, with simulated sources and model
npm run test:e2e       # a real browser: the web app and a bank of synthetic forms
```

`scripts/sabotage.mjs` and `scripts/sabotage-nightly.mjs` test the tests: they weaken one protection at a time and expect the suite to fail.

## Limits worth knowing

- **The last click is yours.** Many portals use a CAPTCHA, so unattended sending is rare. The time saved is in finding and filling.
- **The interface is in Spanish**, and the matching is tuned for a student in Spain looking for AI, data and technology internships. [You can change that](docs/SETUP.md#make-it-yours).
- **Portals change.** When a reader stops recognising a page, it needs an update.
- **The background jobs on your computer** ship as Windows scheduled tasks. On macOS or Linux, schedule the scripts yourself.
- **Two sources need your decision before you enable them.** The `robots.txt` of the SmartRecruiters API excludes generic bots, and the reader does not check it. Teamtailor sites signal `ai-input=no`, and the nightly analysis sends postings to Claude.
- **Check each site's terms** before you turn on a source or the form filler. You are responsible for what you send.

## Project status

A personal project, finished in December 2026 and published as it was used. It is not actively maintained. Forks are welcome.

Built with Claude Code. Comments that say "he" or "his" mean the person applying.

## License

[MIT](LICENSE)
