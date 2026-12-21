# ADR 0043: Tagged GitHub Releases for the public template

Status: **Accepted 2026-12-21.** The back-dated tags and their Releases were applied on 2026-12-21 (section 5). The release workflow reaches the template on its next sync and has not run yet.

## Context

The public template ([jeffchew/family-chores](https://github.com/jeffchew/family-chores)) has no tags and no GitHub Releases. Households that made a copy from it have no way to see what changed between the day they copied it and today, and no named point to compare against.

The template's history is also coarse. Work reaches it by `npm run sync:template`, which exports many changes at once, so one commit can carry a whole phase of work under a single subject (for example `test: sync test coverage, ui tests and refusal message fix`). A list built only from commit subjects would miss most of it.

Constraints:

- **$0 a month.** The workflow must be tiny: one short job per release, on a tag push only.
- **A template deploys nothing.** Each household deploys from its own repository on a push to its production branch ([ADR 0004](0004-deploy-pipeline.md)). A release here is a changelog, not a deployment.
- **Copies inherit workflows.** A repository made with **Use this template** copies `.github/workflows/`, so anything added there must be harmless in a copy.

## Decision

### 1. Tags and versions

- Tags are `vMAJOR.MINOR.PATCH`, on a commit on `main`. Android builds keep the separate `android-v*` prefix ([ADR 0024](0024-android-app.md)), so the two never collide.
- The template numbers its own releases from `v1.0.0`. They are not the same numbers as any other repository's releases.
- Guideline, not enforced by code: a release with a `feat` bumps the minor, a release with only fixes bumps the patch, and the major changes only when the maintainer decides. `package.json` stays at `0.0.0`. The tag is the version.
- Tags are not moved or deleted once pushed. A mistake is fixed with a new patch tag.

### 2. The release workflow

[`.github/workflows/release.yml`](../../.github/workflows/release.yml) runs on a push of a tag matching `v[0-9]*`. It fails closed, and creates nothing, unless:

1. The tag is `vMAJOR.MINOR.PATCH`.
2. The tagged commit is on `main`.
3. The `ci` workflow's **push** run on that exact commit succeeded, with the `check`, `e2e` and `secrets` jobs all `success`. A skipped job is not success.

`ci` skips docs-only pushes, so a docs-only commit has no run and cannot be tagged. Tag the last code commit instead.

When the gates pass, the workflow generates the notes and runs `gh release create --verify-tag`. It needs `contents: write` and `actions: read`, and nothing else. It does not push any branch.

The job runs only when `github.repository` is `jeffchew/family-chores`. A copy made from the template inherits the file, but its own tags are not releases of the template, so the job is skipped there.

### 3. Release notes

[`scripts/release-notes.js`](../../scripts/release-notes.js) builds the body from the Conventional Commits ([ADR 0006](0006-commit-conventions-and-code-quality.md)) between the previous `v*` tag and this one:

- **Summary:** if the tag is annotated, the body of its message comes first. This is where a release says in plain words what it brings, because sync commits hide it from the subjects.
- **Features** (`feat`), **Fixes** (`fix`), **Performance** (`perf`), and a **Breaking** list for any `!` commit.
- **Database migrations** added in the range, so a household knows to apply them.
- A count of the `build`, `ci`, `docs`, `test`, `chore` and `refactor` commits left out, and a full changelog link.

The first release has no previous tag, so it covers all history and lists only features and fixes.

Preview before tagging with `node scripts/release-notes.js --tag vX.Y.Z`. If the tag does not exist yet, the range ends at `HEAD`.

### 4. Cutting a release

1. Sync the template and push to `main`, then wait for `ci` to finish green on the pushed commit.
2. Pick the version, and write two or three sentences on what the release brings for someone who copied the template earlier. Mention any migration they must apply.
3. Tag with the summary and push:

   ```sh
   git tag -a vX.Y.Z <sha> -m "vX.Y.Z" -m "Summary of the release."
   git push origin vX.Y.Z
   ```

4. The `release` workflow creates the GitHub Release. If a gate fails nothing is created: read the failing step, fix the cause and push a new tag.

GitHub rejects a push that publishes a private email address (`GH007`), and an annotated tag records the tagger's email. Tag with the same `…@users.noreply.github.com` address the commits use.

### 5. Back-dated tags

The template existed for two days before this ADR. Its history is grouped into two releases, not one per commit, and each tag sits on the last **code** commit of its group that had a green `ci` run. Tags were created with the original commit date, oldest first, each as an annotated tag with a summary.

| Tag | Commit | Date | Contents |
|---|---|---|---|
| `v1.0.0` | `cc6beb7` | 2026-12-18 | First public release: the self-hostable template, `ci` on every pull request, grouped Dependabot updates, and scripts that stop on placeholder configuration |
| `v1.0.1` | `02a29a1` | 2026-12-20 | Refusal messages stay on screen after the shop and vault reload, the large automated test suite with enforced coverage thresholds, and patched dependency overrides |

Notes:

- **`v1.0.0` is not on the last commit of 2026-12-18.** The commits after `cc6beb7` that day are docs or Dependabot updates, and the last of them failed `ci`, so they fall into `v1.0.1`.
- **`cc6beb7` has no `ci` run of its own.** The commit that `ci` passed on that day (`c64b9ba`) is no longer on `main`. It has the same tree as `cc6beb7`, so the tagged content is what `ci` verified.
- **Releases are not back-dated.** The tags carry the original dates, but GitHub stamps a Release with the time it was created. The backfilled Releases were created with `--latest=false`, oldest first, except the newest.
- **No workflow ran for them.** A tag-push workflow runs from the tagged commit, and neither commit contains `release.yml`, so the Releases were created by hand with the same script and `gh release create`. Confirmed: no run started for either tag.

## Alternatives considered

- **Reuse the staging-first workflow.** Rejected. It needs a staging Worker, a `release` branch and Workers Builds check runs, none of which a template has.
- **GitHub's generated release notes.** Rejected. They list pull requests, and this repository is committed to directly, so they would be empty or noisy.
- **One tag per synced commit.** Rejected. It would give many releases with empty notes.
- **release-please or semantic-release.** Rejected. A bot and a release pull request add steps nothing else here uses.
- **Run the workflow in every copy.** Rejected. A copy's tags mean nothing to the template, and a copy with different CI job names would fail every tag.

## Consequences

- Anyone who copied the template can read what changed between releases and whether a migration is involved.
- A release needs one deliberate step, the tag. Forgetting it leaves the template untagged, which is safe.
- Syncing does not tag. After a sync, the maintainer tags the pushed commit by hand once `ci` is green.
- Docs-only commits cannot be tagged, by design.
