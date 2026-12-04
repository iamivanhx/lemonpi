# Private releases for lemonpi

**Status:** Design agreed; not yet implemented. **First release:** `v0.1.0`.

Merging an ordinary PR changes `main`. Merging a checked **release PR** ships a version. Running **`lemonpi update`** installs that version and applies its Pi setup. These are three distinct actions: a machine must never install unreleased code just because a PR merged.

Today the [quick start](../../README.md#quick-start) runs `npx github:iamivanhx/lemonpi` from the default branch. The manifest says `0.1.0`, but no tag identifies that version. Replace the quick start with a one-time private install, not a public npm package. Keep the existing macOS and Debian/Linux, Node, and Pi requirements. Installing lemonpi does not install or upgrade Pi or Claude Code. A [lemonpi release](../../GLOSSARY.md) versions the CLI and its declared setup, not the upstream versions of managed packages.

## What the maintainer does

1. **Record each PR’s release decision.** Every ordinary PR adds a changeset of its own: a user-facing description and `patch`, `minor`, or `major`, or an explicit no-release changeset for work with nothing to announce. CI rejects a missing or invalid decision. A changeset already on `main` does not count. The generated release PR consumes changesets and is exempt from adding one.
2. **Prepare when ready.** Manually start the GitHub Actions release workflow. It opens or refreshes one release PR showing the proposed manifest version, changelog, and consumed changesets. Starting it does not create a tag or publish a package. The first release is `v0.1.0`, with a baseline summary. Thereafter use the largest pending bump **once** and include every user-facing description once. For example, two patches and a minor after `v0.2.0` yield `v0.3.0`. No-release decisions add neither a bump nor an entry; by themselves they do not justify another release.
3. **Review what will ship.** If `main` changes while the release PR is open, refresh it against the new base and rerun required checks. A stale release PR cannot merge with a version or changelog that omits newly included work. A refreshed release PR still needs the maintainer to merge it.
4. **Merge to publish.** Only the merged, checked release PR authorizes publication. Tag its exact released revision `vX.Y.Z`; the manifest, `lemonpi --version`, changelog, and GitHub Release must agree. Publish two assets on that private GitHub Release: the tested `npm pack` tarball `lemonpi-X.Y.Z.tgz`, and `bin/lemonpi-bootstrap.js` from the same revision, copied byte-for-byte as `lemonpi-bootstrap.mjs`. The quick start checks both assets against their SHA-256 digests in GitHub's authenticated release metadata. Package the executable and all required runtime files, not a copy of the development tree. Assemble and check both assets before publishing the release as stable.
5. **Correct by releasing again.** Enable GitHub release immutability **before** `v0.1.0`. Never move a published tag, replace its package, or reuse its version. A retry after a publishing failure must resume the same approved revision or stop on a conflict; it must not publish the current tip of `main` instead. A bad published package needs a new release.

## What happens on a machine

**First install.** After `gh auth login` with read access to `iamivanhx/lemonpi`, one documented command installs the latest stable package, leaves `lemonpi` on `PATH` in a new shell, and immediately applies the release’s `install` behavior. No local checkout, hand-entered tag, separate lemonpi credential, or npm registry login. The quick start must work from an empty directory without fetching executable code from `main`.

**Subsequent updates.** Resolve the latest published stable lemonpi release using the GitHub CLI login. Drafts, prereleases, bare tags, and `main` are not install sources. Fetch and validate the selected package before replacing the working CLI. Then run the existing Pi setup update **using the installed version**, once, without recursively invoking self-update. If already current, skip the replacement, not the setup update. Preserve the [CLI contract](../../README.md#commands-and-flags): `--dry-run` must not replace the CLI or write Pi state, `--skip` and `--skip-skills` still apply, and a partial or failed setup must not be reported as success. Local inspection commands do not acquire an update or require a GitHub login.

| Failure | Required result |
| --- | --- |
| No GitHub access, no stable release, missing asset, or failed download or validation | Report the failed step and exit nonzero. Leave the installed CLI and Pi setup untouched. Do not fall back to `main`. |
| CLI installation succeeds, then the Pi update fails | Keep the newly installed CLI. Report the setup result using the existing exit-code contract. A rerun retries the setup; do not promise rollback of Pi changes. |

## Repository cutover and protection

The target is a **private, personally owned repository** that a solo maintainer can release from without bypassing checks. Perform the cutover before publishing the first stable release.

1. **Preflight the account and history.** See the [preflight decision](private-cutover-preflight.md). Verify that the owner’s plan supports enforced branch rules on a private personal repo (GitHub Pro). If support cannot be confirmed, **pause before changing visibility**. Do not upgrade billing or silently substitute advisory CI. Scan existing history and rotate any exposed credentials before the switch; privacy does not recall existing clones or public forks.
2. **Get the checks running, then require them.** Cover the supported macOS and Linux environments, the existing test suite, changeset validation, and secret scanning. Enable Dependabot alerts and security updates, and configure dependency updates for GitHub Actions. Pin external Actions to full commit SHAs. PR checks use read-only permissions; grant narrowly scoped writes only to the release preparation and publication jobs. Do not expose release credentials to code under PR review.
3. **Protect `main`, including from the maintainer.** Require a PR, passing required checks for the current revision, and signed commits. Block direct pushes, force-pushes, and deletion. Require zero *other* reviewers: the maintainer must be able to merge their own passing PR, not waive failing checks. Release automation gets no bypass.
4. **Verify signing end to end.** Local Git is already configured for SSH signing and GitHub verified the five most recent commits at design time. Keep signing enabled; do not rewrite history. Automation must create GitHub-verified commits under its **own** identity, including refreshes of the release PR. Never put the maintainer’s private signing key in Actions. Test the actual release PR merge method with the signing rule enabled.
5. **Switch visibility and verify again.** Confirm anonymous requests cannot read the repo or release assets and an authorized `gh` login can. Check effective protection on private `main`, not just the presence of a settings file. The required PR secret scan blocks a detected secret from merging; it is **not** equivalent to GitHub-hosted push protection on the first push to a feature branch. Do not rely on public-repo security features remaining available after the switch.

## Acceptance checks

Use disposable install directories and Pi state for install/update tests. Exercise protection failures without risking a change to production `main` (for example, on a disposable branch with identical rules, plus inspection of the effective rules on `main`).

| Scenario | Evidence required |
| --- | --- |
| Ordinary PRs | Missing changeset fails; explicit no-release passes validation without creating a changelog entry. Merging an ordinary PR creates no stable release. |
| Release preparation | Manually prepare a release, then merge another changeset. The same release PR refreshes, the largest bump and all descriptions are correct, and stale checks cannot authorize merge. |
| Private protections and signing | Verify the private visibility and Pro-backed rules. A normal direct push is rejected. An otherwise passing PR with an unsigned commit is blocked, as is a signed PR with a failing required check. A signed maintainer PR and a bot-authored, refreshed release PR can pass and merge without bypass. |
| Package and publication | Before publication, test a fresh install and an older CLI updating to the candidate package. Use an older-version fixture for `v0.1.0`, then a real prior release. Failure blocks publication. Verify that the published bytes match the tested package, the tag identifies the released revision, and immutability is in effect. |
| Private distribution | On a clean supported machine with prerequisites, use the documented one-time command. Verify a new shell finds `lemonpi`, `--version` matches the release, and the released Pi setup was applied. Anonymous access must fail. |
| Update and recovery | Prove the **new** version applies its setup during an upgrade, and a second run still reconciles setup when already current. Exercise failed fetch, failed setup followed by retry, and dry run; verify the installed version, Pi state, and exit result in each case. |

Related existing issues: [package contents #68](https://github.com/iamivanhx/lemonpi/issues/68), [CI #69](https://github.com/iamivanhx/lemonpi/issues/69), [version traceability #70](https://github.com/iamivanhx/lemonpi/issues/70). GitHub references: [ruleset availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets), [commit signature verification](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification), [visibility changes](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility), and [immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases).
