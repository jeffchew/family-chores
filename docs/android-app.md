# Android app

An optional Android APK that opens your live Family Chores site (for example,
`https://chores.example.com`) in Android System WebView, so kids can use the app even when Google
Family Link has locked Chrome or put the phone in downtime. The decision and options weighed are in
[ADR 0024](adr/0024-android-app.md). Optional push notifications use Firebase Cloud Messaging
through `@capacitor/push-notifications` ([ADR 0028](adr/0028-push-notifications.md)).

## What it is

- `android-app/capacitor.config.json` sets `server.url` to your live site. The APK holds no site
  files except `www/index.html` (a placeholder Capacitor requires) and `www/error.html` (shown
  when the first launch has no signal).
- `android-app/android/` is the Capacitor-generated Android project, with the app's icon, splash
  colour, signing setup, and an optional Firebase `google-services` hook for push notifications.

## When a new APK is needed

Only for a native change: the application ID, live URL, icon, name, colours, a native Capacitor
plugin, or the Capacitor version. Changes to the web app reach phones automatically the next time
they open the app.

## Step 1: Configure for your household

Point the Android project at your own application ID, live URL, and app name in one command:

```sh
npm run android:configure -- \
  --app-id com.example.chores \
  --url https://chores.example.com \
  --name "Family Chores"
```

This updates `capacitor.config.json`, `android/app/build.gradle`, `strings.xml`, `www/error.html`,
and the `MainActivity.java` package path together. Commit and push the changes to your private
repository.

## Step 2: Create a signing key (one-time)

Done once by the household owner. Do **not** commit any of these files.

1. Make a private key and a PKCS12 keystore:

   ```sh
   openssl req -x509 -newkey rsa:2048 -nodes -days 10000 -subj "/CN=Family Chores" \
     -keyout chores.key -out chores.crt
   openssl pkcs12 -export -inkey chores.key -in chores.crt -name chores \
     -out chores-release.p12 -passout pass:CHOOSE_A_PASSWORD
   ```

   Encode the keystore to single-line base64:
   - macOS: `base64 -i chores-release.p12 | pbcopy`
   - Linux: `base64 -w 0 chores-release.p12`
   - Windows (PowerShell): `[Convert]::ToBase64String([IO.File]::ReadAllBytes("chores-release.p12")) | Set-Clipboard`

2. In GitHub, open **Settings > Secrets and variables > Actions** and add three secrets:
   - `ANDROID_KEYSTORE_BASE64`: the base64 output above
   - `ANDROID_KEYSTORE_PASSWORD`: the password you chose
   - `ANDROID_KEY_ALIAS`: `chores`
3. **Back up `chores-release.p12` and its password** outside the repo (such as in a password
   manager). Android only allows an in-place update when the new APK is signed with the same key;
   if the key is lost, every phone must uninstall the app (clearing the 90-day login session) before
   installing a new build.
4. Delete `chores.key`, `chores.crt`, and the temporary clipboard copy from your machine.

## Optional: Firebase push notifications (ADR 0028)

You can skip this section completely. If `GOOGLE_SERVICES_JSON_BASE64` is not set, Gradle skips the
`google-services` plugin and builds a **push-free WebView APK** that still works with Family Link.

To enable push notifications on the free Firebase Spark plan (no billing account required; never
commit `google-services.json` or the service account key):

1. In the Firebase console, create a project on the **Spark** plan and add an Android app using the
   exact `--app-id` from Step 1 (for example, `com.example.chores`).
2. Download `google-services.json`, encode it to single-line base64, and save it as a GitHub
   Actions secret named `GOOGLE_SERVICES_JSON_BASE64`.
3. In Firebase **Project settings > Service accounts**, generate a new private key (JSON file) and
   load it into your production Cloudflare Worker secret:

   ```sh
   npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON --env production < firebase-service-account.json
   ```

4. Delete the downloaded JSON files from your machine (or keep a backup in your password manager).

## Optional: release emails and one-tap APK downloads

Gmail blocks `.apk` attachments and your household repository is private, so the workflow can
notify your Cloudflare Worker (`POST /api/android/release-notify`), which emails each recipient
from your configured `EMAIL_FROM` address with release notes and a 30-day HMAC-signed download link
(`GET /api/android/download`) that streams the APK from your private GitHub Release.

If you prefer to download APKs manually from GitHub **Releases** or Actions artifacts, uncheck
`send_email` when running the workflow and skip this section.

1. Make sure `GITHUB_REPO` is set to `<you>/<your-repo>` in `wrangler.toml` (`[env.production.vars]`).
2. Generate a shared secret (`openssl rand -hex 32`) and save it in both places:
   - Production Worker secret: `npx wrangler secret put RELEASE_NOTIFY_SECRET --env production`
   - GitHub Actions secret: `RELEASE_NOTIFY_SECRET`
3. Create a fine-grained GitHub personal access token scoped to your private repository with
   **Contents: Read-only**, and save it as a production Worker secret:
   - `npx wrangler secret put GITHUB_RELEASE_TOKEN --env production`
4. In GitHub **Settings > Secrets and variables > Actions**:
   - Add secret `ANDROID_RELEASE_EMAILS` with comma-separated recipient emails (each must be a
     verified Cloudflare Email Routing destination, per [ADR 0001](adr/0001-email-code-sign-in.md)).
   - Add variable `APP_URL` set to your live app URL (for example, `https://chores.example.com`).

## Build the APK

### Option A: GitHub Actions (recommended, no Android Studio required)

1. For any release after the first, raise `versionCode` (an integer, up by one) and `versionName`
   in `android-app/android/app/build.gradle`, then commit and push.
2. In GitHub, open **Actions**, pick **android-apk**, and press **Run workflow** (optionally add a
   short note for the release notes, or uncheck `send_email` to skip emailing).
3. When it finishes:
   - The signed APK (`family-chores-v<versionName>.apk`) is attached to a private GitHub Release
     under tag `android-v<versionName>` and kept as a 30-day Actions artifact.
   - If `send_email` was checked and release emails are configured, each recipient in
     `ANDROID_RELEASE_EMAILS` receives an email with release notes and a one-tap download button.

Release notes are compiled automatically by `scripts/android-release-notes.js` from git history
since the previous `android-v*` tag (preview locally with `node scripts/android-release-notes.js`).
The workflow fails on purpose if `android-v<versionName>` already exists on an earlier commit, if a
signing secret is missing, or if `apksigner` fails to verify the APK signature.

### Option B: Build locally with Gradle

If you prefer to build on your own machine instead of GitHub Actions, install **JDK 21** and the
**Android SDK** (command-line tools or Android Studio), then run:

```sh
cd android-app
npm ci
npx cap sync android
# Optional: copy your Firebase google-services.json to android/app/google-services.json
cd android
ANDROID_KEYSTORE_FILE=/path/to/chores-release.p12 \
  ANDROID_KEYSTORE_PASSWORD=YOUR_PASSWORD \
  ANDROID_KEY_ALIAS=chores \
  ./gradlew assembleRelease
```

The signed APK is written to `android-app/android/app/build/outputs/apk/release/app-release.apk`.

## Install (sideload) on family phones

Because the APK is signed with your own keystore rather than published on Google Play, Android
requires a one-time permission to install it.

### Standard Android phones (parents or unsupervised phones)

1. Download the `.apk` file to the phone (from your release email link, GitHub Releases, or USB /
   Nearby Share) and tap it in the browser or **Files** app.
2. When Android prompts that the browser or Files app is not allowed to install unknown apps, tap
   **Settings**, turn on **Allow from this source**, and tap **Back**.
3. Tap **Install**.
4. **Google Play Protect prompt:** Play Protect may warn that it does not recognize the developer
   (expected for a self-signed household APK). Choose **More details > Install anyway** (or **Scan
   app** if offered, then **Install**).
5. Open **Family Chores** and sign in with your email and 6-digit code. You can turn off **Allow
   from this source** afterward for hygiene.

### Google Family Link supervised phones (kids)

On a phone supervised by Google Family Link, Android blocks sideloading until a parent temporarily
unlocks it:

1. **Allow unknown sources temporarily:** on the parent's phone, open the **Family Link** app,
   select the child, open **Controls > Devices**, pick the child's phone, and turn on **Apps from
   unknown sources**. (Some Android versions also prompt for the parent's password directly on the
   child's phone.)
2. **Download and install the APK** on the child's phone: tap the `.apk` file, allow the browser or
   Files app to install unknown apps, confirm the Play Protect self-signed prompt, and tap
   **Install**.
3. **Re-lock unknown sources:** back in **Family Link > Controls > Devices**, turn **Apps from
   unknown sources** back **off** (and turn off **Allow from this source** on the child's phone).
4. **Mark as Always allowed:** in **Family Link > Controls > App limits** (or **Content
   restrictions / App limits**), find **Family Chores** and set it to **Always allowed**. That lets
   your child check off chores even during bedtime downtime or when Chrome is locked.
5. Open **Family Chores** on the child's phone and sign in once (sessions last 90 days).

### Installing future APK updates

When you build a newer APK with a higher `versionCode` signed with the **same** `chores-release.p12`
keystore, simply download and tap the new `.apk` to update in place — the 90-day login session and
offline cache stay intact. On Family Link phones, temporarily re-enable **Apps from unknown
sources** for the install, then turn it back off.
