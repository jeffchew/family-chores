// Android APK release metadata and release-notes generator. Permanent. Run by
// `.github/workflows/android-apk.yml` when publishing a GitHub Release, and safe to run locally
// (`node scripts/android-release-notes.js`) to preview the notes before building.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const GRADLE_PATH = resolve(REPO_ROOT, 'android-app/android/app/build.gradle');
const TAG_PREFIX = 'android-v';
const ANDROID_PATHS = ['android-app'];

const CONVENTIONAL_RE = /^(?<type>[a-z]+)(?:\((?<scope>[^)]+)\))?(?<breaking>!)?:\s+(?<desc>.+)$/;

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
}

export function readAndroidVersion(gradlePath = GRADLE_PATH) {
  const gradle = readFileSync(gradlePath, 'utf8');
  const codeMatch = gradle.match(/^\s*versionCode\s*=?\s*(\d+)\b/m);
  const nameMatch = gradle.match(/^\s*versionName\s*=?\s*["']([^"']+)["']/m);
  if (!codeMatch || !nameMatch) {
    throw new Error(`Could not read versionCode and versionName from ${gradlePath}`);
  }
  const versionCode = Number(codeMatch[1]);
  const versionName = nameMatch[1].trim();
  if (!/^[0-9A-Za-z._-]+$/.test(versionName) || versionName.includes('..')) {
    throw new Error(`Invalid versionName "${versionName}" in ${gradlePath}`);
  }
  return {
    versionCode,
    versionName,
    tag: `${TAG_PREFIX}${versionName}`,
    title: `Family Chores Android v${versionName}`,
    apkFileName: `family-chores-v${versionName}.apk`,
  };
}

function inferRepoSlug() {
  try {
    const url = git(['remote', 'get-url', 'origin']);
    const match = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function findPreviousTag(currentTag) {
  const output = git(['tag', '--merged', 'HEAD', '--list', `${TAG_PREFIX}*`, '--sort=-v:refname']);
  if (!output) return null;
  const tags = output
    .split('\n')
    .map((line) => line.trim())
    .filter((tag) => tag && tag !== currentTag);
  return tags[0] ?? null;
}

function findFirstAndroidCommit() {
  const output = git(['log', '--reverse', '--format=%H', '--', 'android-app']);
  if (!output) return null;
  return output.split('\n')[0]?.trim() || null;
}

function readCommits(range, paths = []) {
  const args = ['log', '--no-merges', '--format=%H%x1f%h%x1f%s%x1e'];
  if (range) args.push(range);
  if (paths.length) args.push('--', ...paths);
  const output = git(args);
  if (!output) return [];
  return output
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, shortSha, subject] = entry.split('\x1f');
      return { sha, shortSha, subject: (subject ?? '').trim() };
    });
}

function formatCommitBullet(commit, repoSlug) {
  const match = commit.subject.match(CONVENTIONAL_RE);
  const shaLink = repoSlug
    ? `[\`${commit.shortSha}\`](https://github.com/${repoSlug}/commit/${commit.sha})`
    : `\`${commit.shortSha}\``;

  if (!match?.groups) {
    return `- ${commit.subject} (${shaLink})`;
  }
  const scopePrefix = match.groups.scope ? `**${match.groups.scope}:** ` : '';
  return `- ${scopePrefix}${match.groups.desc} (${shaLink})`;
}

function categorizeCommits(commits) {
  const groups = {
    breaking: [],
    feat: [],
    fix: [],
    perf: [],
    other: [],
  };
  for (const commit of commits) {
    const match = commit.subject.match(CONVENTIONAL_RE);
    if (match?.groups?.breaking) {
      groups.breaking.push(commit);
      continue;
    }
    const type = match?.groups?.type;
    if (type === 'feat') groups.feat.push(commit);
    else if (type === 'fix') groups.fix.push(commit);
    else if (type === 'perf') groups.perf.push(commit);
    else groups.other.push(commit);
  }
  return groups;
}

function readApkMetadata(apkPath) {
  const data = readFileSync(apkPath);
  const sha256 = createHash('sha256').update(data).digest('hex');
  const sizeMb = (statSync(apkPath).size / (1024 * 1024)).toFixed(2);
  return {
    fileName: basename(apkPath),
    sha256,
    sizeMb,
  };
}

export function buildReleaseNotes({ apkPath, repoSlug, customNote, forEmail = false } = {}) {
  const meta = readAndroidVersion();
  const repo = forEmail ? null : repoSlug || inferRepoSlug();
  const headSha = git(['rev-parse', 'HEAD']);
  const headShort = headSha.slice(0, 7);
  const prevTag = findPreviousTag(meta.tag);
  const firstAndroidCommit = prevTag ? null : findFirstAndroidCommit();

  const androidRange = prevTag ? `${prevTag}..HEAD` : 'HEAD';
  const androidCommits = readCommits(androidRange, ANDROID_PATHS);
  const androidShas = new Set(androidCommits.map((c) => c.sha));

  const appRange = prevTag
    ? `${prevTag}..HEAD`
    : firstAndroidCommit
      ? `${firstAndroidCommit}..HEAD`
      : 'HEAD';
  const otherCommits = readCommits(appRange).filter((c) => !androidShas.has(c.sha));
  const grouped = categorizeCommits(otherCommits);

  const lines = [];
  const trimmedNote = customNote?.trim();
  if (trimmedNote) {
    lines.push(trimmedNote, '');
  }

  const headRef = repo
    ? `[\`${headShort}\`](https://github.com/${repo}/commit/${headSha})`
    : `\`${headShort}\``;
  const apkMeta = apkPath ? readApkMetadata(apkPath) : null;
  const downloadFile = apkMeta ? apkMeta.fileName : meta.apkFileName;

  if (!forEmail) {
    lines.push(
      `Download \`${downloadFile}\` from **Assets** below and install it on each Android phone.`,
      '',
    );
  }
  lines.push(
    `- **Version:** \`${meta.versionName}\` (\`versionCode\` \`${meta.versionCode}\`)`,
    `- **Commit:** ${headRef}`,
  );
  if (apkMeta) {
    lines.push(`- **APK size:** ${apkMeta.sizeMb} MB`);
    lines.push(`- **SHA-256:** \`${apkMeta.sha256}\``);
  }

  lines.push('', '## Android APK changes', '');
  if (androidCommits.length > 0) {
    for (const commit of androidCommits) {
      lines.push(formatCommitBullet(commit, repo));
    }
  } else {
    lines.push(
      prevTag
        ? `No native Android changes since \`${prevTag}\` (rebuild).`
        : 'Initial Android APK release.',
    );
  }

  if (otherCommits.length > 0) {
    const scopeHeading = prevTag
      ? `## Web & backend changes since \`${prevTag}\``
      : '## Web & backend changes since Android app was added';
    lines.push(
      '',
      scopeHeading,
      '',
      '_Web and worker changes ship automatically to the live site and are included here for context._',
    );

    const sections = [
      ['Breaking changes', grouped.breaking],
      ['Features', grouped.feat],
      ['Bug fixes', grouped.fix],
      ['Performance', grouped.perf],
      ['Maintenance & docs', grouped.other],
    ];
    for (const [heading, items] of sections) {
      if (items.length === 0) continue;
      lines.push('', `### ${heading}`, '');
      for (const commit of items) {
        lines.push(formatCommitBullet(commit, repo));
      }
    }
  }

  if (repo && prevTag) {
    lines.push(
      '',
      `**Full changelog:** https://github.com/${repo}/compare/${prevTag}...${meta.tag}`,
    );
  }

  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const opts = {
    meta: false,
    forEmail: false,
    apkPath: '',
    repoSlug: '',
    outPath: '',
    customNote: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--meta') opts.meta = true;
    else if (arg === '--for-email') opts.forEmail = true;
    else if (arg === '--apk') opts.apkPath = argv[++i] ?? '';
    else if (arg === '--repo') opts.repoSlug = argv[++i] ?? '';
    else if (arg === '--out') opts.outPath = argv[++i] ?? '';
    else if (arg === '--note') opts.customNote = argv[++i] ?? '';
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.meta) {
    const meta = readAndroidVersion();
    const lines = [
      `version_name=${meta.versionName}`,
      `version_code=${meta.versionCode}`,
      `tag=${meta.tag}`,
      `title=${meta.title}`,
      `apk_file_name=${meta.apkFileName}`,
    ];
    if (opts.outPath) writeFileSync(opts.outPath, `${lines.join('\n')}\n`, 'utf8');
    else process.stdout.write(`${lines.join('\n')}\n`);
  } else {
    const notes = buildReleaseNotes({
      apkPath: opts.apkPath || undefined,
      repoSlug: opts.repoSlug || undefined,
      customNote: opts.customNote || process.env.RELEASE_NOTE || undefined,
      forEmail: opts.forEmail,
    });
    if (opts.outPath) writeFileSync(opts.outPath, notes, 'utf8');
    else process.stdout.write(notes);
  }
}
