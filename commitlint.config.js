// Commit message rules. Permanent. Run by the commit-msg hook (.husky/commit-msg) and by CI.
// Rationale: ADR 0006. Every commit on main must follow Conventional Commits individually.
export default {
  extends: ['@commitlint/config-conventional'],
  // Dependabot writes its own titles (for example "bump @scope/pkg from 1.0.0 to 1.0.1 in
  // /android-app") that can exceed the header limit, so its commits are not linted.
  ignores: [(message) => /^Signed-off-by: dependabot\[bot\]/m.test(message)],
  rules: {
    // Keeps headers readable in `git log --oneline`.
    'header-max-length': [2, 'always', 72],
    // Only these scopes are allowed. Scope is optional, but if present it must be one of them.
    'scope-enum': [
      2,
      'always',
      ['web', 'worker', 'db', 'auth', 'ledger', 'chores', 'rewards', 'pwa', 'deps', 'ci', 'docs'],
    ],
    // Style rules from ADR 0006: lower-case subject, no trailing period.
    'subject-case': [2, 'always', 'lower-case'],
    'subject-full-stop': [2, 'never', '.'],
  },
};
