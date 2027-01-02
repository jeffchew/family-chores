// Tests for repository operational and setup scripts: wrangler config parser, Android
// shell configurator, first-parent bootstrapper, and environment chooser. Permanent. Run by `npm test`.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildBootstrapSql, parseBootstrapArgs } from '../../scripts/bootstrap-parent.js';
import { PRODUCTION_BRANCH, chooseEnv } from '../../scripts/cf-env.js';
import {
  parseAndroidConfigArgs,
  updateAndroidShell,
  validateAndroidConfig,
} from '../../scripts/configure-android.js';
import {
  builtConfigError,
  isPlaceholderValue,
  parseWranglerConfig,
  prodDatabaseConfigError,
  readConfiguredAppUrl,
  readWranglerConfig,
} from '../../scripts/wrangler-config.js';

describe('wrangler-config helper', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wrangler-config-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('reads and parses a wrangler.toml file from disk and raw string', () => {
    const tomlContent = `
name = "my-staging-worker"

[[d1_databases]]
binding = "DB"
database_name = "my-staging-db"
database_id = "staging-id-1234"

[env.production]
name = "my-prod-worker"

[[env.production.d1_databases]]
binding = "DB"
database_name = "my-prod-db"
database_id = "prod-id-5678"
`;
    const tomlPath = join(tempDir, 'wrangler.toml');
    writeFileSync(tomlPath, tomlContent, 'utf8');

    const cfgFromFile = readWranglerConfig(tomlPath);
    const cfgFromString = parseWranglerConfig(tomlContent);

    expect(cfgFromFile).toEqual({
      stagingWorkerName: 'my-staging-worker',
      stagingDbName: 'my-staging-db',
      stagingDbId: 'staging-id-1234',
      prodWorkerName: 'my-prod-worker',
      prodDbName: 'my-prod-db',
      prodDbId: 'prod-id-5678',
    });
    expect(cfgFromString).toEqual(cfgFromFile);
    expect(prodDatabaseConfigError(cfgFromFile)).toBe('');
  });

  it('identifies unconfigured placeholder values', () => {
    expect(isPlaceholderValue('')).toBe(true);
    expect(isPlaceholderValue(undefined)).toBe(true);
    expect(isPlaceholderValue('REPLACE_WITH_PRODUCTION_D1_ID')).toBe(true);
    expect(isPlaceholderValue('your-family-chores')).toBe(true);
    expect(isPlaceholderValue('changeme')).toBe(true);
    expect(isPlaceholderValue('<your-db-id>')).toBe(true);
    expect(isPlaceholderValue('custom-db-name')).toBe(false);
    expect(isPlaceholderValue('a1b2c3d4-e5f6-7890-abcd-ef1234567890')).toBe(false);
  });

  it('reports errors for missing or placeholder production databases', () => {
    expect(
      prodDatabaseConfigError({
        stagingWorkerName: '',
        stagingDbName: '',
        stagingDbId: '',
        prodWorkerName: '',
        prodDbName: 'REPLACE_WITH_PROD_DB',
        prodDbId: 'valid-id',
      }),
    ).toContain('not configured yet');

    expect(
      prodDatabaseConfigError({
        stagingWorkerName: '',
        stagingDbName: '',
        stagingDbId: '',
        prodWorkerName: '',
        prodDbName: 'valid-name',
        prodDbId: 'REPLACE_WITH_PROD_ID',
      }),
    ).toContain('not configured yet');
  });

  it('reads configured app url from capacitor config, trimming trailing slashes', () => {
    const capPath = join(tempDir, 'capacitor.config.json');
    expect(readConfiguredAppUrl(capPath)).toBe('');

    writeFileSync(capPath, 'not-valid-json', 'utf8');
    expect(readConfiguredAppUrl(capPath)).toBe('');

    writeFileSync(
      capPath,
      JSON.stringify({ server: { url: 'https://chores.example.com///' } }),
      'utf8',
    );
    expect(readConfiguredAppUrl(capPath)).toBe('https://chores.example.com');

    writeFileSync(capPath, JSON.stringify({ server: {} }), 'utf8');
    expect(readConfiguredAppUrl(capPath)).toBe('');
  });
});

describe('configure-android helper', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'android-configure-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses CLI flags and falls back to environment variables', () => {
    const opts = parseAndroidConfigArgs([
      '--app-id',
      'com.test.chores',
      '--url',
      'https://test.example.com',
      '--name',
      'Test Chores',
      '--dry-run',
    ]);
    expect(opts).toEqual({
      appId: 'com.test.chores',
      url: 'https://test.example.com',
      name: 'Test Chores',
      dryRun: true,
      help: false,
    });

    const envOpts = parseAndroidConfigArgs([], {
      ANDROID_APP_ID: 'com.env.chores',
      APP_URL: 'https://env.example.com',
      APP_NAME: 'Env Chores',
    } as NodeJS.ProcessEnv);
    expect(envOpts).toEqual({
      appId: 'com.env.chores',
      url: 'https://env.example.com',
      name: 'Env Chores',
      dryRun: false,
      help: false,
    });

    expect(parseAndroidConfigArgs(['--help']).help).toBe(true);
    expect(parseAndroidConfigArgs(['-h']).help).toBe(true);
    expect(() => parseAndroidConfigArgs(['--invalid'])).toThrow('Unknown argument');
  });

  it('validates Android configuration inputs', () => {
    const valid = validateAndroidConfig({
      appId: 'com.family.chores',
      url: 'https://chores.myfamily.com',
      name: 'My Family Chores',
    });
    expect(valid).toEqual({
      appId: 'com.family.chores',
      url: 'https://chores.myfamily.com',
      name: 'My Family Chores',
    });

    // Invalid app IDs
    expect(() =>
      validateAndroidConfig({ appId: 'InvalidAppId', url: 'https://a.com', name: 'App' }),
    ).toThrow('Invalid --app-id');
    expect(() =>
      validateAndroidConfig({ appId: 'com.123bad', url: 'https://a.com', name: 'App' }),
    ).toThrow('Invalid --app-id');
    expect(() =>
      validateAndroidConfig({ appId: 'singleword', url: 'https://a.com', name: 'App' }),
    ).toThrow('Invalid --app-id');

    // Invalid URLs
    expect(() =>
      validateAndroidConfig({ appId: 'com.app.test', url: 'not-a-url', name: 'App' }),
    ).toThrow('Invalid --url');
    expect(() =>
      validateAndroidConfig({ appId: 'com.app.test', url: 'http://insecure.com', name: 'App' }),
    ).toThrow('--url must be an https:// origin');
    expect(() =>
      validateAndroidConfig({ appId: 'com.app.test', url: 'https://a.com/subpath', name: 'App' }),
    ).toThrow('--url must be an https:// origin without a path');

    // Invalid names
    expect(() =>
      validateAndroidConfig({ appId: 'com.app.test', url: 'https://a.com', name: '' }),
    ).toThrow('--name must be between 1 and 40 characters');
    expect(() =>
      validateAndroidConfig({ appId: 'com.app.test', url: 'https://a.com', name: 'x'.repeat(41) }),
    ).toThrow('--name must be between 1 and 40 characters');
  });

  it('updates Android shell files and prunes old MainActivity directories in a temp folder', () => {
    // Scaffold template files
    const capPath = join(tempDir, 'android-app', 'capacitor.config.json');
    const gradlePath = join(tempDir, 'android-app', 'android', 'app', 'build.gradle');
    const stringsPath = join(
      tempDir,
      'android-app',
      'android',
      'app',
      'src',
      'main',
      'res',
      'values',
      'strings.xml',
    );
    const errorHtmlPath = join(tempDir, 'android-app', 'www', 'error.html');
    const oldJavaDir = join(
      tempDir,
      'android-app',
      'android',
      'app',
      'src',
      'main',
      'java',
      'com',
      'old',
      'package',
    );
    const oldJavaPath = join(oldJavaDir, 'MainActivity.java');

    mkdirSync(oldJavaDir, { recursive: true });
    mkdirSync(join(tempDir, 'android-app', 'android', 'app', 'src', 'main', 'res', 'values'), {
      recursive: true,
    });
    mkdirSync(join(tempDir, 'android-app', 'www'), { recursive: true });

    writeFileSync(
      capPath,
      JSON.stringify({
        appId: 'com.old.package',
        appName: 'Old Name',
        server: { url: 'https://old.com' },
      }),
      'utf8',
    );
    writeFileSync(
      gradlePath,
      `
android {
    namespace = "com.old.package"
    defaultConfig {
        applicationId "com.old.package"
    }
}
`,
      'utf8',
    );
    writeFileSync(
      stringsPath,
      '<resources><string name="app_name">Old</string></resources>',
      'utf8',
    );
    writeFileSync(
      errorHtmlPath,
      `
<!DOCTYPE html>
<html>
<head><title>Old Name</title></head>
<body>
<p>Old Name needs a connection the first time you open it. Connect and try again.</p>
<button onclick="location.href = 'https://old.com'">Retry</button>
</body>
</html>
`,
      'utf8',
    );
    writeFileSync(oldJavaPath, 'package com.old.package; public class MainActivity {}', 'utf8');

    updateAndroidShell(tempDir, {
      appId: 'com.new.household',
      url: 'https://chores.newhousehold.com',
      name: "Jack & Jill's Chores",
    });

    // Check capacitor.config.json
    const updatedCap = JSON.parse(readFileSync(capPath, 'utf8'));
    expect(updatedCap.appId).toBe('com.new.household');
    expect(updatedCap.appName).toBe("Jack & Jill's Chores");
    expect(updatedCap.server.url).toBe('https://chores.newhousehold.com');

    // Check build.gradle
    const updatedGradle = readFileSync(gradlePath, 'utf8');
    expect(updatedGradle).toContain('namespace = "com.new.household"');
    expect(updatedGradle).toContain('applicationId "com.new.household"');

    // Check strings.xml (verifying XML escaping for & and ')
    const updatedStrings = readFileSync(stringsPath, 'utf8');
    expect(updatedStrings).toContain('Jack &amp; Jill&apos;s Chores');
    expect(updatedStrings).toContain('com.new.household');

    // Check error.html (verifying HTML escaping)
    const updatedHtml = readFileSync(errorHtmlPath, 'utf8');
    expect(updatedHtml).toContain('<title>Jack &amp; Jill&#39;s Chores</title>');
    expect(updatedHtml).toContain('onclick="location.href = \'https://chores.newhousehold.com\'"');

    // Check MainActivity.java moved to new path and old file/dirs removed
    const newJavaPath = join(
      tempDir,
      'android-app',
      'android',
      'app',
      'src',
      'main',
      'java',
      'com',
      'new',
      'household',
      'MainActivity.java',
    );
    expect(readFileSync(newJavaPath, 'utf8')).toContain('package com.new.household;');
    expect(() => readFileSync(oldJavaPath)).toThrow();
  });
});

describe('bootstrap-parent helper', () => {
  it('parses CLI arguments', () => {
    const opts = parseBootstrapArgs([
      '--name',
      'Alex Smith',
      '--email',
      'alex@example.com',
      '--local',
      '--dry-run',
    ]);
    expect(opts).toEqual({
      name: 'Alex Smith',
      email: 'alex@example.com',
      local: true,
      dryRun: true,
      help: false,
    });

    expect(parseBootstrapArgs(['--help']).help).toBe(true);
    expect(parseBootstrapArgs(['-h']).help).toBe(true);
    expect(() => parseBootstrapArgs(['--name'])).toThrow('--name requires a display name');
    expect(() => parseBootstrapArgs(['--email'])).toThrow('--email requires an email address');
    expect(() => parseBootstrapArgs(['--unknown'])).toThrow('Unknown argument');
  });

  it('builds idempotent SQL with normalized email and escaped SQL values', () => {
    const sql = buildBootstrapSql(
      { name: "Pat O'Connor", email: '  PAT@EXAMPLE.COM  ' },
      1700000000,
    );
    expect(sql).toContain(
      'INSERT OR IGNORE INTO users (role, display_name, email, active, created_at)',
    );
    expect(sql).toContain("'parent', 'Pat O''Connor', 'pat@example.com', 1, 1700000000");

    expect(() => buildBootstrapSql({ name: '', email: 'a@b.com' })).toThrow(
      '--name must be between 1 and 60 characters',
    );
    expect(() => buildBootstrapSql({ name: 'x'.repeat(61), email: 'a@b.com' })).toThrow(
      '--name must be between 1 and 60 characters',
    );
    expect(() => buildBootstrapSql({ name: 'Pat', email: '' })).toThrow(
      '--email must be a valid email address',
    );
    expect(() => buildBootstrapSql({ name: 'Pat', email: 'invalid-email' })).toThrow(
      '--email must be a valid email address',
    );
  });
});

describe('chooseEnv (ADR 0042)', () => {
  const originalEnv = process.env;
  // The private repository's production branch is `release`. The public template export rewrites
  // it to `main`, so these tests read the constant instead of naming a branch.
  const production: string = PRODUCTION_BRANCH;
  const other = production === 'main' ? 'release' : 'main';

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('returns production when WORKERS_CI_BRANCH is the production branch', () => {
    process.env = { ...originalEnv, WORKERS_CI_BRANCH: production, CLOUDFLARE_ENV: undefined };
    expect(chooseEnv()).toBe('production');
  });

  it('returns staging for the other of main and release', () => {
    process.env = { ...originalEnv, WORKERS_CI_BRANCH: other, CLOUDFLARE_ENV: undefined };
    expect(chooseEnv()).toBe('staging');
  });

  it('returns staging for any other branch name', () => {
    for (const branch of ['feature/foo', 'hotfix', 'develop', '']) {
      process.env = { ...originalEnv, WORKERS_CI_BRANCH: branch, CLOUDFLARE_ENV: undefined };
      expect(chooseEnv()).toBe('staging');
    }
  });

  it('returns production without WORKERS_CI_BRANCH when CLOUDFLARE_ENV is "production"', () => {
    process.env = { ...originalEnv, CLOUDFLARE_ENV: 'production' };
    delete process.env.WORKERS_CI_BRANCH;
    expect(chooseEnv()).toBe('production');
  });

  it('returns staging without WORKERS_CI_BRANCH when CLOUDFLARE_ENV is not set', () => {
    process.env = { ...originalEnv };
    delete process.env.WORKERS_CI_BRANCH;
    delete process.env.CLOUDFLARE_ENV;
    expect(chooseEnv()).toBe('staging');
  });

  it('WORKERS_CI_BRANCH takes precedence over CLOUDFLARE_ENV', () => {
    // Even with CLOUDFLARE_ENV=production, a non-production branch means staging.
    process.env = { ...originalEnv, WORKERS_CI_BRANCH: other, CLOUDFLARE_ENV: 'production' };
    expect(chooseEnv()).toBe('staging');
  });
});
describe('builtConfigError (ADR 0042)', () => {
  const built = { name: 'family-chores-staging', d1_databases: [{ database_name: 'staging-db' }] };

  it('returns an empty string when the Worker and database match', () => {
    expect(builtConfigError(built, 'family-chores-staging', 'staging-db')).toBe('');
  });

  it('reports a Worker name mismatch', () => {
    expect(builtConfigError(built, 'family-chores', 'staging-db')).toContain(
      'expected family-chores / staging-db',
    );
  });

  it('reports a database mismatch', () => {
    expect(builtConfigError(built, 'family-chores-staging', 'prod-db')).toContain(
      'built config is "family-chores-staging" / "staging-db"',
    );
  });

  it('reports a config with no database binding', () => {
    expect(
      builtConfigError({ name: 'family-chores-staging' }, 'family-chores-staging', 'staging-db'),
    ).not.toBe('');
  });
});
