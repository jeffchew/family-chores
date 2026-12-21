// Type declarations for scripts/release-notes.js so tests can import it. Permanent. Keep in
// sync with the exports of release-notes.js; checked by `npm run typecheck` through tests/.
export interface ReleaseCommit {
  sha: string;
  shortSha: string;
  subject: string;
}

export interface CommitGroups {
  breaking: ReleaseCommit[];
  feat: ReleaseCommit[];
  fix: ReleaseCommit[];
  perf: ReleaseCommit[];
  skipped: number;
}

/** Git data the notes are built from. The real one shells out to git; tests pass a stub. */
export interface NotesSource {
  inferRepoSlug(): string | null;
  resolveEndRef(tag: string): string;
  findPreviousWebTag(tag: string, endRef?: string): string | null;
  readTagSummary?(tag: string): string;
  readCommits(range: string): ReleaseCommit[];
  findMigrationsInRange(range: string): string[];
}

export const gitSource: NotesSource;
export function resolveEndRef(tag: string): string;
export function findPreviousWebTag(tag: string, endRef?: string): string | null;
export function readTagSummary(tag: string): string;
export function readCommits(range: string): ReleaseCommit[];
export function findMigrationsInRange(range: string): string[];
export function categorizeCommits(
  commits: ReleaseCommit[],
  options?: { breakingSection?: boolean },
): CommitGroups;
export function buildReleaseNotes(options?: {
  tag?: string;
  repoSlug?: string | null;
  source?: NotesSource;
}): string;
