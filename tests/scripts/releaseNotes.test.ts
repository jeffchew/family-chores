// Tests for scripts/release-notes.js: Conventional Commit categorization and the real
// buildReleaseNotes output, driven by a stub git source (workerd cannot run git). Permanent.
// Run by `npm test`.
import { describe, expect, it } from 'vitest';
import { buildReleaseNotes, categorizeCommits } from '../../scripts/release-notes.js';

interface TestCommit {
  sha: string;
  shortSha: string;
  subject: string;
}

function commit(subject: string, sha = 'aaaaaa'): TestCommit {
  return { sha, shortSha: sha.slice(0, 7), subject };
}

// --- categorizeCommits ---

describe('categorizeCommits', () => {
  it('puts feat commits in feat', () => {
    const { feat } = categorizeCommits([commit('feat: add savings goals')]);
    expect(feat).toHaveLength(1);
    expect(feat[0]?.subject).toBe('feat: add savings goals');
  });

  it('puts fix commits in fix', () => {
    const { fix } = categorizeCommits([commit('fix(web): keep refusal messages on screen')]);
    expect(fix).toHaveLength(1);
  });

  it('puts perf commits in perf', () => {
    const { perf } = categorizeCommits([commit('perf: add D1 indexes')]);
    expect(perf).toHaveLength(1);
  });

  it('puts breaking commits in breaking regardless of type', () => {
    const { breaking } = categorizeCommits([commit('feat!: remove legacy endpoint')]);
    expect(breaking).toHaveLength(1);
  });

  it('groups a breaking commit by its type when the breaking section is off', () => {
    const { breaking, feat } = categorizeCommits([commit('feat!: remove legacy endpoint')], {
      breakingSection: false,
    });
    expect(breaking).toHaveLength(0);
    expect(feat).toHaveLength(1);
  });

  it('skips build, ci, docs, test, chore, refactor commits', () => {
    const subjects = [
      'build(deps): bump minimatch',
      'ci: raise timeout',
      'docs: update runbook',
      'test: add coverage',
      'chore: update lockfile',
      'refactor: extract helper',
    ];
    const { skipped } = categorizeCommits(subjects.map((s) => commit(s)));
    expect(skipped).toBe(6);
  });

  it('counts non-conventional subjects as skipped', () => {
    const { skipped } = categorizeCommits([commit('Merge branch foo')]);
    expect(skipped).toBe(1);
  });

  it('handles mixed input', () => {
    const { feat, fix, perf, breaking, skipped } = categorizeCommits([
      commit('feat: savings goals'),
      commit('fix: offline queue'),
      commit('docs: update adr'),
      commit('feat!: breaking rename'),
      commit('perf: index'),
      commit('chore: lockfile'),
    ]);
    expect(feat).toHaveLength(1);
    expect(fix).toHaveLength(1);
    expect(perf).toHaveLength(1);
    expect(breaking).toHaveLength(1);
    expect(skipped).toBe(2); // docs + chore
  });
});

// --- buildReleaseNotes ---

interface StubOptions {
  prevTag?: string | null;
  commits?: TestCommit[];
  migrations?: string[];
  endRef?: string;
  summary?: string;
}

/** A stub git source that records the ranges it was asked for. */
function stubSource({
  prevTag = null,
  commits = [],
  migrations = [],
  endRef,
  summary,
}: StubOptions = {}) {
  const calls = { commitRanges: [] as string[], migrationRanges: [] as string[] };
  const source = {
    inferRepoSlug: () => 'owner/repo',
    resolveEndRef: (tag: string) => endRef ?? tag,
    findPreviousWebTag: () => prevTag,
    ...(summary === undefined ? {} : { readTagSummary: () => summary }),
    readCommits: (range: string) => {
      calls.commitRanges.push(range);
      return commits;
    },
    findMigrationsInRange: (range: string) => {
      calls.migrationRanges.push(range);
      return migrations;
    },
  };
  return { source, calls };
}

describe('buildReleaseNotes', () => {
  it('throws for a non-vMAJOR.MINOR.PATCH tag', () => {
    expect(() => buildReleaseNotes({ tag: 'android-v1.0.0', repoSlug: 'x/y' })).toThrow(
      'Invalid web-app tag',
    );
    expect(() => buildReleaseNotes({ tag: '', repoSlug: 'x/y' })).toThrow('Invalid web-app tag');
    expect(() => buildReleaseNotes({ tag: 'v1.0', repoSlug: 'x/y' })).toThrow(
      'Invalid web-app tag',
    );
    expect(() => buildReleaseNotes({ tag: '1.0.0', repoSlug: 'x/y' })).toThrow(
      'Invalid web-app tag',
    );
  });

  it('reads the range from the previous tag to the tag, not to HEAD', () => {
    const { source, calls } = stubSource({ prevTag: 'v1.0.0' });
    buildReleaseNotes({ tag: 'v1.1.0', source });
    expect(calls.commitRanges).toEqual(['v1.0.0..v1.1.0']);
    expect(calls.migrationRanges).toEqual(['v1.0.0..v1.1.0']);
  });

  it('ends the range at HEAD when the tag does not exist yet', () => {
    const { source, calls } = stubSource({ prevTag: 'v1.0.0', endRef: 'HEAD' });
    buildReleaseNotes({ tag: 'v1.1.0', source });
    expect(calls.commitRanges).toEqual(['v1.0.0..HEAD']);
  });

  it('renders scoped and plain features with commit links', () => {
    const { source } = stubSource({
      prevTag: 'v1.0.0',
      commits: [
        commit('feat(web): add savings goals', 'abc1234567'),
        commit('feat: add ledger filter', 'def4567890'),
      ],
    });
    const notes = buildReleaseNotes({ tag: 'v1.1.0', source });
    expect(notes).toContain('### ✨ Features');
    expect(notes).toContain('- **web:** add savings goals ([`abc1234`]');
    expect(notes).toContain('(https://github.com/owner/repo/commit/abc1234567)');
    expect(notes).toContain('- add ledger filter');
  });

  it('renders fixes and performance sections', () => {
    const { source } = stubSource({
      prevTag: 'v1.0.0',
      commits: [commit('fix: keep refusal messages'), commit('perf: add D1 indexes')],
    });
    const notes = buildReleaseNotes({ tag: 'v1.1.0', source });
    expect(notes).toContain('### 🐛 Fixes');
    expect(notes).toContain('### ⚡ Performance');
  });

  it('renders breaking changes before features', () => {
    const { source } = stubSource({
      prevTag: 'v1.0.0',
      commits: [commit('feat: add goals'), commit('feat!: drop legacy endpoint')],
    });
    const notes = buildReleaseNotes({ tag: 'v2.0.0', source });
    const breakIdx = notes.indexOf('### ⚠️ Breaking changes');
    expect(breakIdx).toBeGreaterThanOrEqual(0);
    expect(notes.indexOf('### ✨ Features')).toBeGreaterThan(breakIdx);
  });

  it('lists database migrations added in the range', () => {
    const { source } = stubSource({
      prevTag: 'v1.0.0',
      commits: [commit('feat: add goals')],
      migrations: ['0034_savings_goals.sql'],
    });
    const notes = buildReleaseNotes({ tag: 'v1.1.0', source });
    expect(notes).toContain('### 🗄️ Database migrations');
    expect(notes).toContain('- `0034_savings_goals.sql`');
  });

  it('says how many maintenance commits were left out, singular and plural', () => {
    const one = stubSource({ prevTag: 'v1.0.0', commits: [commit('docs: a')] });
    expect(buildReleaseNotes({ tag: 'v1.1.0', source: one.source })).toContain(
      '_1 maintenance/docs/ci commit not shown._',
    );
    const three = stubSource({
      prevTag: 'v1.0.0',
      commits: [commit('docs: a'), commit('ci: b'), commit('chore: c')],
    });
    expect(buildReleaseNotes({ tag: 'v1.1.0', source: three.source })).toContain(
      '_3 maintenance/docs/ci commits not shown._',
    );
  });

  it('puts the annotated tag summary above the generated sections', () => {
    const { source } = stubSource({
      prevTag: 'v1.0.0',
      commits: [commit('feat: add goals')],
      summary: 'Savings goals arrive.\n\nSync your copy.',
    });
    const notes = buildReleaseNotes({ tag: 'v1.1.0', source });
    expect(notes.startsWith('Savings goals arrive.\n\nSync your copy.\n\n### ✨ Features')).toBe(
      true,
    );
  });

  it('adds nothing when the tag has no summary', () => {
    const { source } = stubSource({
      prevTag: 'v1.0.0',
      commits: [commit('feat: add goals')],
      summary: '',
    });
    expect(buildReleaseNotes({ tag: 'v1.1.0', source }).startsWith('### ✨ Features')).toBe(true);
  });

  it('links a compare view to the previous tag', () => {
    const { source } = stubSource({ prevTag: 'v1.0.0' });
    expect(buildReleaseNotes({ tag: 'v1.1.0', source })).toContain(
      '**Full changelog:** https://github.com/owner/repo/compare/v1.0.0...v1.1.0',
    );
  });

  it('omits the changelog link when the repo is unknown', () => {
    const { source } = stubSource({ prevTag: 'v1.0.0' });
    const notes = buildReleaseNotes({
      tag: 'v1.1.0',
      source: { ...source, inferRepoSlug: () => null },
    });
    expect(notes).not.toContain('Full changelog');
  });

  describe('first release (no previous tag)', () => {
    const commits = [
      commit('feat: add goals'),
      commit('fix: queue retry'),
      commit('perf: add index'),
      commit('feat!: rename api'),
      commit('docs: adr'),
    ];

    it('covers all history up to the tag', () => {
      const { source, calls } = stubSource({ commits });
      buildReleaseNotes({ tag: 'v1.0.0', source });
      expect(calls.commitRanges).toEqual(['v1.0.0']);
    });

    it('lists only features and fixes, with breaking commits grouped by type', () => {
      const { source } = stubSource({ commits, migrations: ['0001_init.sql'] });
      const notes = buildReleaseNotes({ tag: 'v1.0.0', source });
      expect(notes).toContain('### ✨ Features');
      expect(notes).toContain('rename api');
      expect(notes).toContain('### 🐛 Fixes');
      expect(notes).not.toContain('Breaking changes');
      expect(notes).not.toContain('Performance');
      expect(notes).not.toContain('Database migrations');
      expect(notes).toContain('_2 maintenance/docs/ci commits not shown._');
    });

    it('links the commit list for the tag', () => {
      const { source } = stubSource({ commits });
      expect(buildReleaseNotes({ tag: 'v1.0.0', source })).toContain(
        '**Full changelog:** https://github.com/owner/repo/commits/v1.0.0',
      );
    });
  });
});
