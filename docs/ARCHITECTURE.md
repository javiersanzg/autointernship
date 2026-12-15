# Architecture

Three parts share one Firestore database. They coordinate through it, so each can stop without breaking the rest.

| Part | Runs on | Entry point |
|---|---|---|
| Web app | the browser | `src/web/main.js` |
| Nightly worker and HTTPS functions | Firebase Functions, with the computer off | `functions/index.js` |
| Local jobs | your computer, because they need a browser | `scripts/local-apply.mjs`, `scripts/local-assist.mjs` |

## Folders

| Folder | Contents |
|---|---|
| `src/discovery/` | Job board readers, `robots.txt` checks, matching by title and place |
| `src/nightly/` | The night: phases, lease, budget, analysis, evaluation, preparation |
| `src/apply/` | Cover letters, interview practice, and the checker that rejects unsupported claims |
| `src/forms/` | Reading a form, planning answers, filling, sending, the assisted window, Workday |
| `src/mail/` | Classifying mail, tidying the inbox, sending an application by email |
| `src/integrations/` | Google OAuth, Gmail and Calendar readers, LinkedIn alert mails |
| `src/lib/` | The shared model, used by the web, the worker and the tests |
| `src/access/` | Invitations |
| `data/` | Public company lists, sources and room rents |
| `firestore.rules` | Who can read and write each document |

## The night

The main scheduled function wakes up every hour from 02:15 to 06:15 (Madrid time). The first slot does the full run. Later slots continue only if work is left.

1. **Discovery** reads the admitted sources. A failed read changes nothing.
2. **Research** asks Claude for the requirements of each posting.
3. **Match** compares those requirements with the profile using rules. The model does not decide who fits.
4. **Assess** adds viability: dates, duration and housing cost.
5. **Prepare** drafts letters for the best matches and checks them.
6. **Follow-up and digest** read the mail and write the day's summary.

Firestore is the only state. A lease stops two runs from overlapping, checkpoints let a crashed run resume, and each paid call reserves its cost in a transaction before it is made.

## From a prepared application to a sent one

```mermaid
stateDiagram-v2
    [*] --> PREPARED
    PREPARED --> FILLED
    FILLED --> AWAITING_APPROVAL
    AWAITING_APPROVAL --> SUBMISSION_ATTEMPTED
    SUBMISSION_ATTEMPTED --> CONFIRMED
    SUBMISSION_ATTEMPTED --> UNCERTAIN
    SUBMISSION_ATTEMPTED --> FAILED
    UNCERTAIN --> CONFIRMED
    UNCERTAIN --> FAILED
    FAILED --> FILLED
```

Every state except `SUBMISSION_ATTEMPTED` can also move to `CLOSED`. The full machine is in `src/forms/attempt.js`.

**Dry run.** The local job opens the real page with every write request aborted, plans each answer, fills an offline copy and reads each control back. That is how it knows what is missing before you see the form.

**The planner** (`src/forms/controls.js`, `src/forms/filler.js`) answers a question only when a rule accounts for the whole question. "Do you speak English?" and "Do you speak English and French?" are different questions.

**The assisted window** (`src/forms/assist.js`) opens the filled form in a visible browser with its own profile. It never presses send and never touches the CAPTCHA. After you press, it looks for the portal's confirmation. If it cannot read one, it asks you.

**Automatic sending** exists and is off by default. It needs your policy switched on, an approved profile and a verified fill, and it starts with a small pilot.

## Choices and why

| Choice | Reason |
|---|---|
| Scheduled functions, not an agent framework | The steps are known in advance, so a loop that picks its own next step would add cost and nothing else |
| A model for reading, rules for matching | A rule can explain a rejection, and it can be tested |
| Form filling on your computer | The cloud function has no browser, and the CAPTCHA is yours to pass |
| Every write carries a version | Two devices cannot silently overwrite each other |
| A failed read is never "zero results" | Otherwise a redesigned page would close every posting of a company |
