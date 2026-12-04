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
