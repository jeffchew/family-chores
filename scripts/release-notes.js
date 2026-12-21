// Web-app release notes generator. Permanent. Run by `.github/workflows/release.yml` when
// creating a GitHub Release, and safe to run locally (`node scripts/release-notes.js`)
// to preview notes before tagging.
//
// Reads Conventional Commits (ADR 0006) between the previous `v*` tag and the given tag and
// prints a Markdown release body. If the tag is annotated, the body of its message is printed
// first as a hand-written summary (ADR 0043). Modeled on scripts/android-release-notes.js
// (ADR 0024). Shared by the private household repository (ADR 0042) and the public template.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** Regex matching a Conventional Commit subject (ADR 0006). */
const CONVENTIONAL_RE = /^(?<type>[a-z]+)(?:\((?<scope>[^)]+)\))?(?<breaking>!)?:\s+(?<desc>.+)$/;

/** Tag pattern that filters web-app releases; excludes `android-v*` tags. */
const WEB_TAG_RE = /^v\d+\.\d+\.\d+$/;

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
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

/**
 * Returns the ref the release ends at: the tag when it exists locally (the release workflow and
 * back-dated tags), otherwise `HEAD` so notes can be previewed before tagging.
 */
export function resolveEndRef(tag) {
  try {
    git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
    return tag;
  } catch {
    return 'HEAD';
  }
}

/** Finds the web-app tag that immediately precedes `tag`, looking back from `endRef`. */
export function findPreviousWebTag(tag, endRef = resolveEndRef(tag)) {
  const output = git(['tag', '--merged', endRef, '--list', 'v*', '--sort=-v:refname']);
  if (!output) return null;
  const tags = output
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => t && WEB_TAG_RE.test(t) && t !== tag);
  return tags[0] ?? null;
}

/**
 * Returns the hand-written summary of an annotated tag: its message after the first paragraph
 * (the subject). Returns '' for a lightweight tag, a missing tag, or a subject-only message, so
 * a plain `git tag vX.Y.Z` still gets generated notes. Needs the tag object, which a shallow
 * `actions/checkout` drops, so the release workflow fetches full history and tags.
 */
export function readTagSummary(tag) {
  try {
    if (git(['cat-file', '-t', `refs/tags/${tag}`]) !== 'tag') return '';
    const body = git(['for-each-ref', `refs/tags/${tag}`, '--format=%(contents:body)']);
    // A signed tag appends its signature to the message. It is not part of the summary.
    return body.split(/^-----BEGIN [A-Z ]*SIGNATURE-----/m)[0].trim();
  } catch {
    return '';
  }
}

/** Reads all non-merge commits in the given git range (e.g. `v1.0.0..v1.1.0`, or one ref). */
export function readCommits(range) {
  const output = git(['log', '--no-merges', '--format=%H%x1f%h%x1f%s%x1e', range]);
  if (!output) return [];
  return output
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, shortSha, subject] = entry.split('\x1f');
      return { sha: sha ?? '', shortSha: shortSha ?? '', subject: (subject ?? '').trim() };
    });
}

/** Returns the migration file names added in the given range (or all history up to one ref). */
export function findMigrationsInRange(range) {
  const output = git([
    'log',
    '--diff-filter=A',
    '--name-only',
    '--format=',
    range,
    '--',
    'migrations',
  ]);
  if (!output) return [];
  const names = output
    .split('\n')
    .map((f) => f.trim().replace(/^migrations\//, ''))
    .filter(Boolean);
  return [...new Set(names)].sort();
}

/** The real git-backed data source for `buildReleaseNotes`. Tests pass their own. */
export const gitSource = {
  resolveEndRef,
  findPreviousWebTag,
  readTagSummary,
  readCommits,
  findMigrationsInRange,
  inferRepoSlug,
};

/**
 * Groups commits into feat, fix, perf, breaking, and other. Returns the groups and a count of
 * the skipped maintenance/docs/ci/chore/refactor/test/build commits.
 *
 * With `breakingSection: false`, a `!` commit is grouped by its type instead of listed under
 * breaking.
 */
export function categorizeCommits(commits, { breakingSection = true } = {}) {
  const groups = {
    breaking: [],
    feat: [],
    fix: [],
    perf: [],
    skipped: 0,
  };
  const SKIP_TYPES = new Set(['build', 'ci', 'docs', 'test', 'chore', 'refactor']);

  for (const commit of commits) {
    const match = commit.subject.match(CONVENTIONAL_RE);
    if (breakingSection && match?.groups?.breaking) {
      groups.breaking.push(commit);
      continue;
    }
    const type = match?.groups?.type ?? '';
    if (SKIP_TYPES.has(type)) {
      groups.skipped += 1;
    } else if (type === 'feat') {
      groups.feat.push(commit);
    } else if (type === 'fix') {
      groups.fix.push(commit);
    } else if (type === 'perf') {
      groups.perf.push(commit);
    } else {
      // Non-matching subjects that don't parse as conventional commits count as skipped.
      groups.skipped += 1;
    }
  }
  return groups;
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

/**
 * Builds the GitHub Release body for a web-app release tag.
 *
 * The range runs from the previous `v*` tag to `tag`, so notes for a back-dated tag do not
 * include later commits. If `tag` does not exist yet, the range ends at `HEAD` (a preview).
 * The first release has no previous tag: it covers all history and lists only features and
 * fixes (ADR 0042 section 6). An annotated tag's message body leads the notes (ADR 0043).
 *
 * @param {object} opts
 * @param {string} opts.tag - The release tag, e.g. `v1.4.0`.
 * @param {string|null} [opts.repoSlug] - GitHub `owner/repo` slug for commit links. Inferred from
 *   git remote when omitted.
 * @param {typeof gitSource} [opts.source] - Git data source. Tests pass a stub.
 */
export function buildReleaseNotes({ tag, repoSlug, source = gitSource } = {}) {
  if (!tag || !WEB_TAG_RE.test(tag)) {
    throw new Error(`Invalid web-app tag "${tag}". Expected vMAJOR.MINOR.PATCH.`);
  }

  const repo = repoSlug ?? source.inferRepoSlug();
  const endRef = source.resolveEndRef(tag);
  const prevTag = source.findPreviousWebTag(tag, endRef);
  const isFirst = !prevTag;
  const range = isFirst ? endRef : `${prevTag}..${endRef}`;

  const commits = source.readCommits(range);
  const { breaking, feat, fix, perf, skipped } = categorizeCommits(commits, {
    breakingSection: !isFirst,
  });
  const migrations = isFirst ? [] : source.findMigrationsInRange(range);

  const lines = [];

  const summary = source.readTagSummary?.(tag) ?? '';
  if (summary) lines.push(summary, '');

  // Breaking changes first, then features, fixes, and performance. The first release lists only
  // features and fixes.
  const sections = [
    ['⚠️ Breaking changes', breaking],
    ['✨ Features', feat],
    ['🐛 Fixes', fix],
    ['⚡ Performance', isFirst ? [] : perf],
  ];

  for (const [heading, items] of sections) {
    if (items.length === 0) continue;
    lines.push(`### ${heading}`, '');
    for (const commit of items) {
      lines.push(formatCommitBullet(commit, repo));
    }
    lines.push('');
  }

  if (migrations.length > 0) {
    lines.push('### 🗄️ Database migrations', '');
    for (const m of migrations) {
      lines.push(`- \`${m}\``);
    }
    lines.push('');
  }

  const notShown = isFirst ? skipped + perf.length : skipped;
  if (notShown > 0) {
    const noun = notShown === 1 ? 'commit' : 'commits';
    lines.push(`_${notShown} maintenance/docs/ci ${noun} not shown._`, '');
  }

  if (repo && prevTag) {
    lines.push(`**Full changelog:** https://github.com/${repo}/compare/${prevTag}...${tag}`, '');
  } else if (repo) {
    lines.push(`**Full changelog:** https://github.com/${repo}/commits/${tag}`, '');
  }

  return lines.join('\n');
}

function parseArgs(argv) {
  const opts = { tag: '', repoSlug: '', outPath: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tag') opts.tag = argv[++i] ?? '';
    else if (arg === '--repo') opts.repoSlug = argv[++i] ?? '';
    else if (arg === '--out') opts.outPath = argv[++i] ?? '';
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.tag) {
    console.error(
      'Usage: node scripts/release-notes.js --tag v1.4.0 [--repo owner/repo] [--out notes.md]',
    );
    process.exit(1);
  }
  const notes = buildReleaseNotes({ tag: opts.tag, repoSlug: opts.repoSlug || undefined });
  if (opts.outPath) {
    writeFileSync(opts.outPath, notes, 'utf8');
  } else {
    process.stdout.write(notes);
  }
}
