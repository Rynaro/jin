# Publisher Google Calendar setup

This guide configures the Google OAuth client embedded in Jin's official
desktop bundles. The local pilot is already covered by the [Google Calendar
smoke test](google-smoke-test.md). A user of an official build sees **Connect
Google Calendar**, signs in in the system browser, and never imports a Cloud
JSON file. Google documents the console flow in its [OAuth consent-screen
configuration](https://developers.google.com/workspace/guides/configure-oauth-consent)
and [desktop OAuth guide](https://developers.google.com/identity/protocols/oauth2/native-app).

## 1. Create the production Google project

1. Open [Google Cloud Console](https://console.cloud.google.com/), choose
   **New project**, set **Project name** to `Jin Calendar Production`, and
   select **Create**. Select this project from the project picker before doing
   the remaining steps.
2. Open **APIs & Services → Library**, search **Google Calendar API**, and
   click **Enable**.
3. Open **Google Auth Platform → Branding**. Enter the product name `Jin`, an
   authorized support email, developer contact email, homepage URL, privacy
   policy URL, and the **Authorized domain** that owns those pages. The domain
   must be verified by the publisher in [Google Search
   Console](https://search.google.com/search-console/about). Jin's repository
   does not publish these pages. Use real, public HTTPS URLs that explain Jin's
   Calendar access, local token storage, and support contact. The homepage must
   be publicly readable, and its privacy-policy link must be publicly readable
   on the same authorized domain. Do not use a localhost URL, filesystem path,
   or placeholder domain.
4. Open **Google Auth Platform → Audience** and select **External**. Add a
   controlled test account under **Test users** while validation is in progress.
   Audience status, published branding, and sensitive-scope approval are
   independent readiness checks. Follow the Console prompts to publish the
   audience when Google indicates it is ready.
5. Open **Google Auth Platform → Data access → Add or remove scopes** and add
   exactly these four scopes:

   - `openid` identifies the Google account used for the connection.
   - `email` (also shown by Google as `https://www.googleapis.com/auth/userinfo.email`)
     lets Jin label the connected account.
   - `https://www.googleapis.com/auth/calendar.events` lets Jin read and
     change calendar events.
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly` lets Jin
     discover calendars that the user can select.

   Do not add broader Calendar scopes. The scope list must match Jin's source
   and the verification submission.
6. Open **Google Auth Platform → Clients → Create client**, choose
   **Desktop app**, and set the client **Name** (the internal credential label,
   distinct from Branding's app name) to `Jin Desktop – Production`. Click
   **Create**.
7. Google provides the full client JSON, including the client secret, only at
   creation. Click **Download JSON** immediately and save it outside the
   repository as `jin-google-desktop-production.json`. Restrict the file to
   your user, do not put it in a synced folder, and never commit it. Jin uses
   `installed.client_id` for `JIN_PUBLISHER_GOOGLE_CLIENT_ID` and
   `installed.client_secret` for `JIN_PUBLISHER_GOOGLE_CLIENT_SECRET`.

## 2. Verify the production app

Before verification, prove ownership of the publisher domain in [Google Search
Console](https://search.google.com/search-console/about). Make the homepage and
privacy-policy pages public over HTTPS. Their content must accurately describe
Jin's Calendar access, local token storage, and a support contact.

Use the existing local pilot procedure with this production client and a
controlled test account before submitting verification. Do not upload the JSON
or credentials. Capture the actual English OAuth flow from this client for the
reviewer, using a disposable calendar and the fresh-install steps in
[google-smoke-test.md](google-smoke-test.md).

In **Google Auth Platform → Branding**, choose **Verify branding**. Wait for
Google to mark branding **Ready to publish**, then choose **Publish branding**.
Published branding is required before the data-access verification can proceed.
Next open the **Verification Center**, select the production project, and start
the sensitive-scope verification. The Google Cloud project owner or editor
submits the app, explains each scope, and responds to Google's verification
email. Google asks for the OAuth flow in English and an unlisted YouTube demo.
Show **Connect Google Calendar**, the consent screen, return to Jin, listing
calendars, and creating and editing one disposable event. Keep the test user
available for reviewer access. Follow Google's [sensitive-scope verification
requirements](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification).

Follow the **Audience** Console prompts to publish the app when the production
audience is ready. Review audience status, branding publication, and the
sensitive-scope verification result independently before distributing the
client. Publishing the audience does not replace either of the other checks.

Use that same downloaded file as the input to CI provisioning after verification.
Do not expect Google to provide the client secret again. Treat the file as an
input to provisioning, not as a build artifact. Users receive the client
metadata in the application, while their access and refresh tokens are created
on their own devices and never enter CI.

## 3. Protect the CI build

In **Rynaro/jin → Settings → Environments → New environment**, create an
environment named exactly `publisher-release`.

Configure its deployment branch rule as **Selected branches and tags → Branch →
`main`**. Do not permit tags, pull requests, or wildcard patterns. Approval by
release maintainers is recommended. If a solo maintainer uses required
reviewers, leave **Prevent self-review** disabled or the maintainer cannot
approve the deployment.

Create these two environment secrets individually, or use the helper below:

- `JIN_PUBLISHER_GOOGLE_CLIENT_ID`
- `JIN_PUBLISHER_GOOGLE_CLIENT_SECRET`

The helper parses the local JSON and sends each value to GitHub over standard
input. It does not print the values. Run it from a checked-out Jin repository
with GitHub CLI authenticated for `Rynaro/jin`:

```sh
python3 scripts/publisher_oauth.py provision \
  --repo Rynaro/jin \
  --file /absolute/path/outside/jin/jin-google-desktop-production.json
```

The helper targets the fixed `publisher-release` environment. Confirm only the
secret names in GitHub. Never paste the JSON or values into a workflow, issue,
log, or shell command line. If production credentials are unavailable, leave
both secrets unset. The official release workflow must fail before producing a
credential-bearing bundle.

The release workflow runs from a push to `main`, checks out the exact release
SHA, injects the two fields only into the native build steps, and creates a
draft release. This is an OAuth configuration gate, not macOS notarization or
Windows signing. Jin currently uses an ad-hoc macOS signature and has no
Windows signing certificate. These release-integrity controls remain separate
from OAuth.

## 4. Validate before publishing

Run ordinary pull-request CI without production secrets first. It uses the
repository's fake values and remains secret-free. A Release Please merge may
create the tag and draft release before the protected matrix is approved. The
environment gate controls the credential-bearing build and asset upload, not
tag creation, so approve that environment deployment before publishing assets.
No manual workflow dispatch is needed. Inspect the draft assets and checksums,
then install the generated artifact on a clean machine or
fresh OS user, open **Settings → Calendars & Sync**, and click **Connect Google
Calendar**. Confirm that the browser consent names Jin, that the user is not
asked to import a JSON file, and that calendars appear after returning to Jin.

Do not publish the draft until that fresh-install test succeeds. A client
rotation may require users to reconnect because refresh tokens are associated
with the original OAuth client. Keep the previous client available during the
transition and plan the reconnect communication before retiring it.
