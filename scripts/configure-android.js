// Android Capacitor shell configuration helper. Permanent.
// Run by `npm run android:configure -- --app-id "com.example.chores" --url "https://chores.example.com" [--name "Family Chores"]`.
//
// Why it exists: the Capacitor Android project stores the application ID and live site URL in
// several files (capacitor.config.json, build.gradle, strings.xml, error.html, and MainActivity.java).
// This script updates all of them together so a self-hoster never has to hand-edit Java/Gradle files
// (ADR 0038).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ID_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

function escapeXml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Parses CLI flags (falling back to ANDROID_APP_ID / APP_URL / APP_NAME env vars). */
export function parseAndroidConfigArgs(argv, env = process.env) {
  const opts = {
    appId: env.ANDROID_APP_ID?.trim() || '',
    url: env.APP_URL?.trim() || '',
    name: env.APP_NAME?.trim() || 'Family Chores',
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--app-id') {
      opts.appId = (argv[++i] ?? '').trim();
    } else if (arg === '--url') {
      opts.url = (argv[++i] ?? '').trim();
    } else if (arg === '--name') {
      opts.name = (argv[++i] ?? '').trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

/** Validates app ID, HTTPS site URL, and app name, returning normalized values. */
export function validateAndroidConfig({ appId, url, name }) {
  if (!APP_ID_RE.test(appId)) {
    throw new Error(
      `Invalid --app-id "${appId}". Use a lower-case reverse-domain package ID like "com.example.chores".`,
    );
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error(
      `Invalid --url "${url}". Use an https:// origin like "https://chores.example.com".`,
    );
  }
  if (
    parsedUrl.protocol !== 'https:' ||
    (parsedUrl.pathname !== '/' && parsedUrl.pathname !== '')
  ) {
    throw new Error(
      `--url must be an https:// origin without a path (got "${url}"). Example: "https://chores.example.com".`,
    );
  }
  const cleanName = String(name ?? '').trim();
  if (!cleanName || cleanName.length > 40) {
    throw new Error('--name must be between 1 and 40 characters');
  }
  return {
    appId,
    url: parsedUrl.origin,
    name: cleanName,
  };
}

function findMainActivityFiles(javaRoot) {
  const found = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'MainActivity.java') found.push(full);
    }
  };
  walk(javaRoot);
  return found;
}

function pruneEmptyParents(dir, stopDir) {
  let current = dir;
  while (current !== stopDir && current.startsWith(stopDir)) {
    if (!existsSync(current) || readdirSync(current).length > 0) break;
    rmSync(current, { recursive: true, force: true });
    current = dirname(current);
  }
}

function printHelp() {
  console.log(`Usage: npm run android:configure -- --app-id <id> --url <https://...> [--name <name>] [--dry-run]

Configures the Capacitor Android shell (android-app/) for your household domain and package ID.

Options:
  --app-id <id>   Android applicationId, e.g. com.example.chores (or ANDROID_APP_ID env)
  --url <origin>  Live HTTPS app origin, e.g. https://chores.example.com (or APP_URL env)
  --name <name>   App display name (default: "Family Chores", or APP_NAME env)
  --dry-run       Show which files would be updated without writing changes
  -h, --help      Show this help message
`);
}

/** Updates the Android shell files in `rootDir` with the validated configuration. */
export function updateAndroidShell(rootDir, cfg) {
  const capPath = resolve(rootDir, 'android-app/capacitor.config.json');
  const gradlePath = resolve(rootDir, 'android-app/android/app/build.gradle');
  const stringsPath = resolve(rootDir, 'android-app/android/app/src/main/res/values/strings.xml');
  const errorHtmlPath = resolve(rootDir, 'android-app/www/error.html');
  const javaRoot = resolve(rootDir, 'android-app/android/app/src/main/java');
  const targetJavaPath = join(javaRoot, ...cfg.appId.split('.'), 'MainActivity.java');

  const existingActivities = findMainActivityFiles(javaRoot);

  // 1. capacitor.config.json
  const cap = JSON.parse(readFileSync(capPath, 'utf8'));
  cap.appId = cfg.appId;
  cap.appName = cfg.name;
  cap.server = { ...(cap.server ?? {}), url: cfg.url };
  writeFileSync(capPath, `${JSON.stringify(cap, null, 2)}\n`, 'utf8');

  // 2. build.gradle
  const gradle = readFileSync(gradlePath, 'utf8')
    .replace(/namespace\s*=\s*"[^"]+"/, `namespace = "${cfg.appId}"`)
    .replace(/applicationId\s+"[^"]+"/, `applicationId "${cfg.appId}"`);
  writeFileSync(gradlePath, gradle, 'utf8');

  // 3. strings.xml
  const xmlName = escapeXml(cfg.name);
  const xmlId = escapeXml(cfg.appId);
  const stringsXml =
    `<?xml version='1.0' encoding='utf-8'?>\n` +
    `<resources>\n` +
    `    <string name="app_name">${xmlName}</string>\n` +
    `    <string name="title_activity_main">${xmlName}</string>\n` +
    `    <string name="package_name">${xmlId}</string>\n` +
    `    <string name="custom_url_scheme">${xmlId}</string>\n` +
    `</resources>\n`;
  writeFileSync(stringsPath, stringsXml, 'utf8');

  // 4. www/error.html
  const htmlName = escapeHtml(cfg.name);
  const errorHtml = readFileSync(errorHtmlPath, 'utf8')
    .replace(/<title>[^<]*<\/title>/, `<title>${htmlName}</title>`)
    .replace(
      /<p>[^<]*needs a connection the first time you open it\. Connect and try again\.<\/p>/,
      `<p>${htmlName} needs a connection the first time you open it. Connect and try again.</p>`,
    )
    .replace(/onclick="location\.href = '[^']+'"/, `onclick="location.href = '${cfg.url}'"`);
  writeFileSync(errorHtmlPath, errorHtml, 'utf8');

  // 5. MainActivity.java
  for (const oldFile of existingActivities) {
    if (resolve(oldFile) !== resolve(targetJavaPath)) {
      rmSync(oldFile, { force: true });
      pruneEmptyParents(dirname(oldFile), javaRoot);
    }
  }
  mkdirSync(dirname(targetJavaPath), { recursive: true });
  const mainActivity =
    `package ${cfg.appId};\n\n` +
    `// The app's only screen. BridgeActivity is Capacitor's WebView host. With server.url set in\n` +
    `// capacitor.config.json it opens ${cfg.url}, so no app code is needed here.\n` +
    `// Kept as Capacitor generates it. See docs/android-app.md.\n` +
    `import com.getcapacitor.BridgeActivity;\n\n` +
    `public class MainActivity extends BridgeActivity {}\n`;
  writeFileSync(targetJavaPath, mainActivity, 'utf8');
}

function main() {
  const raw = parseAndroidConfigArgs(process.argv.slice(2));
  if (raw.help) {
    printHelp();
    return;
  }
  const cfg = validateAndroidConfig(raw);

  if (raw.dryRun) {
    console.log('android:configure dry-run:');
    console.log(`  appId:  ${cfg.appId}`);
    console.log(`  url:    ${cfg.url}`);
    console.log(`  name:   ${cfg.name}`);
    console.log(
      `  files:  capacitor.config.json, build.gradle, strings.xml, error.html, MainActivity.java`,
    );
    return;
  }

  updateAndroidShell(process.cwd(), cfg);
  console.log(`android:configure: updated Android shell for ${cfg.appId} -> ${cfg.url}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`android:configure: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
