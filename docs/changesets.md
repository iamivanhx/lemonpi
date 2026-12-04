# Record a release decision

Every ordinary PR adds a new file under `.changesets/`. Pick a unique name made of lowercase letters and digits separated by hyphens, such as `.changesets/keep-local-extensions.json`. Use one of these JSON forms:

```json
{
  "bump": "patch",
  "description": "Keep local extensions enabled during updates."
}
```

Choose `patch` for a fix, `minor` for a backward-compatible feature, or `major` for a breaking change. Write a nonblank description of what lemonpi users will notice, not a commit summary.

If nothing needs a release or changelog entry (for example, a CI-only change), use:

```json
{ "bump": "none" }
```

The check accepts only the fields shown. A file already on the base branch does not count: add your own instead of editing, moving, or deleting a pending changeset. Keep documentation and other files outside `.changesets/`.

## Release automation exemption

The release-preparation workflow ([#79](https://github.com/iamivanhx/lemonpi/issues/79)) must open its PR into `main` from the same repository's reserved `release/lemonpi` branch, using its own GitHub App bot account. Set the repository Actions variable `LEMONPI_RELEASE_BOT_ID` to that account's numeric GitHub **user ID** (the PR author's `user.id`, not the app ID). Keep writes to the reserved branch under the release automation's control. Leave the variable unset until the automation exists; that disables the exemption.

The check uses GitHub's PR author and repository metadata, never the PR title. A matching release PR must update `CHANGELOG.md` and consume all pending changesets without adding or editing any. Only the baseline release that adds `CHANGELOG.md` can proceed with none pending. The `Validate PR changeset` check runs from the default branch and reads the proposed merge as data. It does not check out PR code or publish a release. Run it on a PR after the workflow lands on the default branch, before making it required.

## Prepare a release

Run the **Release PR** workflow from the Actions tab (`workflow_dispatch` on `main`). It reads the pending changesets on `main` and opens one PR from `release/lemonpi`, or refreshes the one already open. The PR sets the `package.json` version, adds a `CHANGELOG.md` section, and deletes every changeset it consumed:

- The first release is `v0.1.0`, with a baseline summary.
- Each later release applies the largest pending bump once. For example, two patches and a minor after `v0.2.0` give `v0.3.0`. Each description appears once.
- `{"bump":"none"}` decisions are consumed without a bump or an entry. After the first release, if they are all that is pending, no release PR opens.

Each push to `main` reruns the workflow. If a release PR is open, it is rebuilt on the new `main` with all the work now pending, and its new revision reruns the PR checks; results from the old revision do not count. A push never opens a release PR. Neither path merges the PR, creates a tag, or publishes a package: merging it is the maintainer's decision.

The workflow commits through the GitHub API as the release app, without a custom author or signature, so GitHub signs each commit and shows it as verified under the app's identity. The maintainer's signing key is never used, and the app has no ruleset bypass. One-time setup:

1. Create a GitHub App owned by the maintainer, installed only on this repository, with repository permissions **Contents**, **Pull requests**, and **Workflows** set to read and write. Workflows lets the release branch move onto a `main` that changed `.github/workflows/`.
2. Create the `release` environment with a deployment branch rule allowing only `main`. Set its variable `LEMONPI_RELEASE_APP_CLIENT_ID` to the app's client ID and its secret `LEMONPI_RELEASE_APP_PRIVATE_KEY` to a private key generated for the app. Keep the key out of repository-level secrets, which a workflow changed on a PR branch could read.
3. Set `LEMONPI_RELEASE_BOT_ID` to the user ID of the app's bot account, `<app-slug>[bot]` (`gh api users/<app-slug>%5Bbot%5D --jq .id`).
