# Run it for yourself

The demo in the README needs none of this. Follow these steps to use your own data in your own Firebase project.

You can stop after any step. Cloud Functions need Firebase's pay-as-you-go plan (Blaze), so **set a budget alert first.**

## 1. Name your project

Create a project at [console.firebase.google.com](https://console.firebase.google.com). The code uses the placeholder id `my-autointernship`. Replace it everywhere with yours. On macOS, use `sed -i ''`.

```bash
git grep -l my-autointernship | xargs sed -i 's/my-autointernship/YOUR-PROJECT-ID/g'
```

The local jobs use that id as an allow-list: they refuse to run against any other project.

## 2. Sign-in, database and web

1. In **Authentication**, enable **Google** only. With email and password enabled, someone could register another person's address.
2. Create a **Firestore** database.
3. Add a **web app** in the project settings. Copy its values to the local environment file that Vite reads (`.env.local`):

   ```text
   VITE_AUTOINTERNSHIP_MODE=live
   VITE_FIREBASE_API_KEY=
   VITE_FIREBASE_AUTH_DOMAIN=
   VITE_FIREBASE_PROJECT_ID=
   VITE_FIREBASE_APP_ID=
   ```

4. Deploy the rules and the web:

   ```bash
   npx firebase login
   npx firebase deploy --only firestore --project dev
   npm run build
   npx firebase deploy --only hosting --project dev
   ```

5. Sign in once in the web. It will say you have no access, which is right. Then admit yourself with the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install):

   ```bash
   gcloud auth application-default login
   node scripts/member.mjs add you@example.com --project YOUR-PROJECT-ID
   ```

## 3. The night

Create an API key at [platform.claude.com](https://platform.claude.com) with a monthly spending limit. Then store the secrets; each command asks for its value at a hidden prompt.

```bash
npx firebase functions:secrets:set ANTHROPIC_API_KEY --project dev
npx firebase functions:secrets:set GOOGLE_OAUTH_CLIENT_SECRET --project dev
npx firebase functions:secrets:set TOKEN_ENCRYPTION_KEY --project dev
npx firebase functions:secrets:set OAUTH_STATE_SECRET --project dev
npx firebase deploy --only functions --project dev
```

Three parameters start as `no`, so a first deploy reads no boards and makes no paid calls. Set them to `yes` one at a time:

| Parameter | What it allows |
|---|---|
| `AUTOINTERNSHIP_LIVE_SOURCES` | Reading real job boards |
| `AUTOINTERNSHIP_LIVE_API` | Paid calls to Claude |
| `AUTOINTERNSHIP_LIVE_GOOGLE` | Reading the mailbox and calendar you connect |

Preview a list of sources before admitting it. Remove `--dry` to write it.

```bash
node scripts/admit-sources.mjs --project YOUR-PROJECT-ID --file data/sources-spain.json --dry
```

**To stop the night,** pause its jobs in Cloud Scheduler.

## 4. Mail and calendar (optional)

Create an OAuth client of type **Web application** in Google Cloud, with this redirect URI:

```text
https://europe-west1-YOUR-PROJECT-ID.cloudfunctions.net/oauthCallback
```

Put its id in the `GOOGLE_OAUTH_CLIENT_ID` parameter. While the consent screen is in **Testing**, Google expires the authorisation every seven days.

## 5. The jobs on your computer

```bash
npx playwright install chromium
node scripts/local-apply.mjs --owner YOUR-UID --project YOUR-PROJECT-ID --no-send
node scripts/local-assist.mjs --owner YOUR-UID --project YOUR-PROJECT-ID
```

The first fills forms as a dry run. The second waits for you to press "Rellenar y abrir en mi ordenador" in the web, then opens the window. On Windows, `scripts/local-apply-task.ps1` and `scripts/local-assist-task.ps1` schedule them.

## Make it yours

| To change | Edit |
|---|---|
| Target companies | `data/target-companies.json` and `src/lib/known-companies.js` (a test keeps them in step) |
| Companies in the catalogue | `data/companies.public.json`, `data/companies-es.public.json` |
| What counts as an AI, data or tech role | `src/discovery/match.js` |
| Which applications go first | `src/lib/priority.js` |
| The dates of your academic internship | `src/nightly/viability.js` |
| The email used for Workday accounts | `WORKDAY_ACCOUNT_EMAIL` in `src/forms/workday.js` |

Your skills, studies and preferences are not in the code. You enter them in the web, under your profile.

## Privacy

Environment files, `.local/` and downloaded OAuth clients are ignored by git. Keep it that way: profiles, CVs and exports never belong in a commit.
