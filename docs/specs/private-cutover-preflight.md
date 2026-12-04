# Private cutover preflight

**Decision (2026-12-04): Preflight passed.** The personal owner has GitHub Pro and the scanned history contained no identified exposed credentials. Keep `iamivanhx/lemonpi` public until the remaining [cutover requirements](private-releases.md#repository-cutover-and-protection) are met. This preflight did not change visibility, billing, or repository rules. Advisory CI is not a substitute for enforced private branch rules.

## Owner entitlement

GitHub reported the repository as `PUBLIC` and owned by the personal account `iamivanhx`. The authenticated user API returned no plan name, but the maintainer pointed out the **PRO** badge under Highlights, and the badge was independently confirmed on the [owner's public profile](https://github.com/iamivanhx) on 2026-12-04. GitHub [documents the badge as an indicator of GitHub Pro](https://docs.github.com/en/account-and-profile/reference/profile-reference#displaying-badges-on-your-profile) and [lists Pro as supporting branch rulesets on private repositories](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets).

This confirms the account can use private branch rulesets, not that rules are configured or enforced on private `main`. Recheck the plan before the switch; pause if Pro cannot be confirmed.

## History scan and disposition

Scanned a fresh, non-shallow mirror of `origin`. It contained `main` at `b0ef3c6bb4cdba9a18b99ab55c12b2de54d6e6e7`, 23 advertised PR head refs, and no tags: 117 distinct reachable commits. Gitleaks [v8.30.1](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1) was checked against its release checksum manifest. It scanned patches across all mirrored refs, including merge diffs (`--log-opts='--all --full-history -m --text --no-textconv --no-ext-diff'`), with default rules, full redaction, and no repository allow directives or ignore file. A separate scan of reachable commit messages found no matches.

| Patch matches | Redacted evidence | Disposition |
| --- | --- | --- |
| 1 (`private-key`) | [`test/cli.test.js`, commit `36152d0`, lines 298–325](https://github.com/iamivanhx/lemonpi/blob/36152d0e4d6e1184a599ee3347a74edeb5eca494/test/cli.test.js#L298-L325) | False positive: the diagnostic-redaction tests construct placeholder key blocks from explicitly fake fixture strings. No credential to rotate. |

No exposed credentials were identified in the scanned history. This does not cover fork-only or unreachable history and does not prove that no secret exists. Refresh the mirror and repeat the scan immediately before the cutover. If a real credential is found, the maintainer must revoke or rotate it before switching and record only the affected service or credential type and disposition, never the value.

## What privacy does not undo

Making the repository private cannot revoke existing clones or public forks. GitHub [detaches public forks into a separate network](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility#making-a-repository-private); those forks remain public. Existing local clones remain with whoever copied them. Treat anything already exposed as public regardless of the visibility change.
