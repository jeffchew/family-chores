// Sends the Android release notification payload to the Cloudflare Worker after a GitHub Release
// is published. Permanent. Run by `.github/workflows/android-apk.yml`.
import { readFileSync } from 'node:fs';
import { readAndroidVersion } from './android-release-notes.js';
import { readConfiguredAppUrl } from './wrangler-config.js';

function resolveNotifyUrl() {
  const explicit = process.env.RELEASE_NOTIFY_URL?.trim();
  if (explicit) return explicit;
  const appUrl = (process.env.APP_URL?.trim() || readConfiguredAppUrl()).replace(/\/+$/, '');
  return appUrl ? `${appUrl}/api/android/release-notify` : '';
}

function parseRecipients(raw) {
  return raw
    .split(/[\s,;]+/)
    .map((email) => email.trim())
    .filter(Boolean);
}

const notifySecret = process.env.RELEASE_NOTIFY_SECRET?.trim();
const recipientsRaw = process.env.ANDROID_RELEASE_EMAILS?.trim();
const assetId = Number(process.env.RELEASE_ASSET_ID);
const notesFile = process.env.EMAIL_NOTES_FILE?.trim();
const notifyUrl = resolveNotifyUrl();

if (!notifySecret || !recipientsRaw) {
  console.log(
    'Skipping release email: set RELEASE_NOTIFY_SECRET and ANDROID_RELEASE_EMAILS secrets to enable email notifications.',
  );
  process.exit(0);
}
if (!notifyUrl) {
  throw new Error(
    'Set APP_URL (or RELEASE_NOTIFY_URL) or configure server.url in android-app/capacitor.config.json.',
  );
}

const recipients = parseRecipients(recipientsRaw);
if (recipients.length === 0) {
  throw new Error('ANDROID_RELEASE_EMAILS is set but contains no email addresses');
}
if (!Number.isSafeInteger(assetId) || assetId < 1) {
  throw new Error(`Invalid RELEASE_ASSET_ID: "${process.env.RELEASE_ASSET_ID ?? ''}"`);
}
if (!notesFile) {
  throw new Error('EMAIL_NOTES_FILE is required');
}

const meta = readAndroidVersion();
const notesMarkdown = readFileSync(notesFile, 'utf8');
const origin = new URL(notifyUrl).origin;

const response = await fetch(notifyUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${notifySecret}`,
    Origin: origin,
  },
  body: JSON.stringify({
    versionName: meta.versionName,
    versionCode: meta.versionCode,
    assetId,
    assetName: meta.apkFileName,
    notesMarkdown,
    recipients,
  }),
});

const text = await response.text();
if (!response.ok) {
  throw new Error(`Release email endpoint returned ${response.status}: ${text}`);
}
console.log(`Release email sent: ${text}`);
