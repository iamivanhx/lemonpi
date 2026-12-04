# lemonpi

## What lemonpi does

lemonpi configures an existing Pi with Ivan's packages, settings, subagent definitions, extension configs, and private skills. It is configuration-only: it acts on an existing Pi rather than setting up Pi itself.

**Current scope — Areas 1–3:** Area 1 provides the CLI shell and prerequisite checks. Area 2 manages the eight packages in the catalog below through `install`, `update`, and `status`. Area 3 manages owned config through `install`, `update`, and `status`. Private skills and Readiness are not implemented yet; Areas 4–5 will add them. This README documents Managed packages, Unmanaged packages, Drift, Notice, and Skipped; Area 5 will document Readiness, including Unknown results.

## What lemonpi doesn't do

- Install or upgrade Pi or Claude Code.
- Store credentials.
- Prune Unmanaged packages.
- Run on Windows.
- Prompt for input.

## Requirements

- macOS or Debian/Linux.
- Node.js 22.19 or newer.
- An existing Pi CLI (`pi`) version 1.6.0 or newer on `PATH`.

## Quick start

**Not available yet.** Wait for the first verified stable release before running this command. Without a stable release, it exits without installing anything; it never falls back to `main`.

Use Node with npm and a **user-writable global prefix** whose `bin` directory is on `PATH` in new shells (for example, a per-user Node version manager). Run `gh auth login` with a current GitHub CLI and an account with read access to `iamivanhx/lemonpi`. Then copy and run this one command in a POSIX-compatible shell:

```sh
sh <<'LEMONPI_BOOTSTRAP'
set -eu
export GH_HOST=github.com GH_PROMPT_DISABLED=1
repo=github.com/iamivanhx/lemonpi
fail() { printf 'lemonpi: %s\n' "$1" >&2; exit 2; }
work=$(mktemp -d "${TMPDIR:-/tmp}/lemonpi-bootstrap.XXXXXX")
trap 'rm -rf "$work"' EXIT
gh api repos/iamivanhx/lemonpi/releases/latest > "$work/release.json" ||
  fail 'Could not select a stable release. Check GitHub access and that a stable release exists.'
release=$(node --input-type=commonjs -e '
  const r = JSON.parse(require("node:fs").readFileSync(process.argv[1]));
  if (r?.draft === false && r.prerelease === false && /^v\d+\.\d+\.\d+$/.test(r.tag_name)) {
    const helper = r.assets?.find(a => a.name === "lemonpi-bootstrap.mjs" && a.state === "uploaded");
    console.log(r.tag_name + " " + (helper?.digest ?? "missing"));
  }
' "$work/release.json") || fail 'Could not read stable release metadata.'
[ -n "$release" ] || fail 'No stable release found.'
tag=${release%% *}
digest=${release#* }
[ "$digest" != missing ] || fail 'Missing bootstrap asset or its GitHub digest.'
helper="$work/lemonpi-bootstrap.mjs"
gh release download "$tag" --repo "$repo" --pattern lemonpi-bootstrap.mjs --output "$helper" ||
  fail 'Could not download the bootstrap asset from the selected release.'
node --input-type=commonjs -e '
  const sha = require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1]));
  process.exitCode = "sha256:" + sha.digest("hex") === process.argv[2] ? 0 : 2;
' "$helper" "$digest" || fail 'Could not verify the bootstrap asset from the selected release.'
node "$helper" "$tag"
LEMONPI_BOOTSTRAP
```

This installs the validated lemonpi package from the latest stable GitHub Release, then runs the installed `lemonpi install`. Open a new shell and run `lemonpi --version` to see the installed release. The command does not install or upgrade Pi or Claude Code. If Pi setup fails after the CLI has been installed, the CLI stays installed; rerun `lemonpi install` to retry setup.

## Commands and flags

`install` is the default command when no command is specified.

| Command | Accepted command-specific flags |
| --- | --- |
| `install` | `--dry-run`, `--skip <id,…>`, `--skip-skills` |
| `update` | `--dry-run`, `--skip <id,…>`, `--skip-skills` |
| `status` | `--skip <id,…>` |
| `doctor` | `--skip <id,…>`, `--skip-skills` |
| `skills` | `--dry-run` |

`--help` or `-h` and `--version` are available with any command or without a command.

### Updating lemonpi itself

`lemonpi update` first brings the CLI to the latest stable lemonpi release, using your GitHub CLI login (`gh auth login` with read access to `iamivanhx/lemonpi`). Drafts, prereleases, bare tags, and `main` are never installed. A newer release is downloaded and validated before it replaces the CLI; the newly installed version then applies its own Pi setup, once, with the same flags. When the CLI is already current, nothing is downloaded and the setup update still runs.

- If GitHub cannot be reached, no stable release exists, or the package asset is missing, fails to download, or fails validation, `update` names the failed step and exits 2 without changing the CLI or Pi setup.
- If the new CLI is installed but its setup fails or is partial, the new CLI stays installed and the exit code follows the table below. Rerun `lemonpi update` to retry the setup; Pi changes already made are not rolled back.
- `update --dry-run` does not contact GitHub, replace the CLI, or write Pi state; it previews the setup of the installed version. Usage errors, `install`, `status`, `doctor`, and `skills` never contact GitHub for a lemonpi release.

A lemonpi release versions the CLI and its declared setup; Managed packages still follow their own latest releases.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Ok. Warnings and Skipped parts are allowed. |
| 1 | Partial result: only optional packages failed; or Drift was found by `status` or `doctor`. |
| 2 | Failed: a required failure, a settings write failed, Pi is missing or older than 1.6.0, or usage is invalid. |

With `--dry-run`, the exit code is only 0 or 2.

Interrupted runs use 130 for Ctrl-C (SIGINT) and 143 for SIGTERM. These signal exit codes are outside the table above.

## Packages

### Catalog

A **Managed package** is listed in lemonpi's catalog. Managed packages track the latest release; lemonpi removes pins rather than holding a package to a version.

| ID | Source | Requiredness |
| --- | --- | --- |
| `subagents` | `npm:@tintinweb/pi-subagents` | Required |
| `review` | `git:github.com/earendil-works/pi-review` | Required |
| `tasks` | `npm:@tintinweb/pi-tasks` | Required |
| `claude-code` | `git:github.com/earendil-works/pi-claude-code` | Required |
| `ask-user` | `npm:@juicesharp/rpiv-ask-user-question` | Optional |
| `web-access` | `npm:pi-web-access` | Optional |
| `footer` | `npm:pi-footer` | Optional |
| `pretty` | `npm:@heyhuynhgiabuu/pi-pretty` | Optional |

### What package commands do

- `install` installs missing Managed packages, unpins pinned declarations, and migrates each **Replaced package** to its replacement: `npm:pi-subagents` to `npm:@tintinweb/pi-subagents`, and `npm:@juicesharp/rpiv-todo` to `npm:@tintinweb/pi-tasks`. Migration installs the replacement if needed, verifies its declaration, then removes the Replaced package. An already-declared replacement is kept, and other already-present unpinned Managed packages are left alone; lemonpi does not transfer fields from the different-identity Replaced package to its replacement.
- Object-form package filters and `autoload` are preserved when lemonpi unpins or updates a package. During migration, filters and `autoload` already on the replacement are preserved.
- `update` does the same reconciliation as `install`, then asks Pi to pull the latest for each eligible package, one package at a time in catalog order. A failed update is reported; lemonpi never tests package releases and never downgrades to an older release.
- `--skip <id,…>` leaves the named package completely alone for that run. Valid IDs are `subagents`, `review`, `tasks`, `claude-code`, `ask-user`, `web-access`, `footer`, and `pretty`. A **Skipped** package is never a failure. An unknown ID is a usage error and exits 2.
- `status` lists each Managed package once. **Drift** means a package is missing, pinned, duplicated, or has a pending migration; status exits 1 when it finds Drift. **Notices** are listed separately and do not change the exit code. A failed Required package fails the run (exit 2); a failed Optional package makes it partial (exit 1).

### Scope, notices, and removal

lemonpi manages global Pi settings only. A declaration in project settings is reported as a **Notice** and is never managed. An **Unmanaged package** is any other declared package: it is preserved, reported as a Notice, and never installed, updated, unpinned, or removed. A Managed package declared through a different source type is also reported as a Notice, not acted on.

The `claude-code` package is required, but the `claude` CLI and its login are Readiness concerns; lemonpi never installs the `claude` CLI or Claude Code. `web-access` is optional and comes with no provider configuration or credentials.

lemonpi has no package-removal command. To remove a Managed package, run `pi remove <source>` yourself. Migration cleanup of a Replaced package after its replacement is verified is the only automatic removal.

## Owned config

lemonpi uses `$HOME/.pi/agent` when `PI_CODING_AGENT_DIR` is unset or empty. A value of `~` or `~/…` expands from `$HOME`; a relative path is resolved from the directory where you run lemonpi. Local `file://` URLs work too. Pi package commands use that same resolved directory.

lemonpi owns these settings and files under your Pi agent directory:

- The default model `claude-code/claude-opus-5-5`: `defaultProvider` and `defaultModel` in `settings.json`.
- The compaction reserve floor for the four `openai/` models: only `compaction.modelOverrides["openai/<modelId>"].reserveTokens` in global `settings.json`. Missing values or valid values below the floor are Drift; equal or higher valid values are left alone. Invalid managed values are reported as failures, not replaced.
- The OpenAI model metadata declared in `src/owned-config/openai-models.js`, merged into `models.json` for `openai` and `openai-codex`.
- The three built-in subagent overrides and disabled `explorer` listed in [Subagents](#subagents). The eight workflow agents from [iamivanhx/skills](https://github.com/iamivanhx/skills) are not owned config.
- The pi-subagents settings: `subagents.json`.
- The pi-tasks settings: `tasks-config.json`.
- The pi-footer config: `extensions/pi-footer.json`.

Every other setting and file is never touched or reported. Within `models.json`, unrelated providers, model IDs, credentials, provider endpoints, and undeclared fields are preserved. Model arrays merge by ID; the file is not replaced wholesale. Unreadable or structurally invalid managed sections are reported as failed and left unchanged. `install` and `update` restore owned items without asking; `status` reports them as **Drift** when missing or different from what lemonpi ships, without showing a diff.

Changes made through pi-footer's `/footer` UI, or by editing the agent files lemonpi ships, are reverted by the next `install` or `update`. Make those changes in the lemonpi repo instead.

Before rewriting an existing file that differs, lemonpi backs it up under `<agentDir>/lemonpi-backups/<timestamp>/`, with one folder per run. For `settings.json`, lemonpi backs it up only if it existed when the command began; settings created by Pi earlier in the same run are not backed up. Backups are never pruned or printed. Symlinked files are written through and the link is kept when lemonpi restores owned config. Files lemonpi stops shipping stay as your files.

`--skip footer` holds back only the package, not its config.

### Subagents

lemonpi ships these agent definitions:

| File | Role | Model / thinking |
| --- | --- | --- |
| `agents/Explore.md` | Overrides the built-in `Explore` for read-only exploration | `openai/gpt-6-luna` / high |
| `agents/general-purpose.md` | Overrides the built-in `general-purpose`, the default type for workflow `agent()` calls; all built-in tools and web tools, no nesting | `openai/gpt-6.1-terra` / medium |
| `agents/Plan.md` | Overrides the built-in `Plan` for read-only implementation planning | `claude-code/claude-fable-5-2` / high |
| `agents/explorer.md` | Retired; shipped disabled so an earlier copy stops being advertised | — |

`implementer`, `merger`, `researcher`, `reviewer`, `scout`, `skeptic`, `transcript-auditor`, and `verifier` now come from [iamivanhx/skills](https://github.com/iamivanhx/skills), which generates their Pi definitions in `agents/pi/`. Update lemonpi to a version that no longer ships them first: older versions can overwrite the generated files through symlinks. Once the [link script supports Pi](https://github.com/iamivanhx/skills/issues/648), run `scripts/link-skills.sh` from your skills checkout. It links the generated definitions into your Pi agent directory's `agents/` folder, replacing any existing copies at those paths. lemonpi itself leaves those copies and links alone.

A `tools` list narrows only built-in tools, so `Explore` and `Plan` set `extensions: false`. `general-purpose` loads only `pi-web-access`. `general-purpose` allows skill loading for open-ended tasks; the other shipped agents disable it. Models resolve through the main session's registry even when the subagent doesn't load the provider extension.

The built-in `general-purpose` inherits the main session's model and thinking and is what a workflow `agent()` runs when it names no `agentType`. lemonpi overrides it rather than disabling it, because under `fallbackSubagent: none` those calls would then fail. The override replaces the parent prompt, tells the agent to read `AGENTS.md` itself, and sets no `allowed_subagents`, matching `maxSubagentDepth: 1`.

`subagents.json` makes an unknown `subagent_type` fail instead of falling back to `general-purpose`; fails startup on a broken agent file; caps nesting at one level; shows each agent's model and cost; reports subagent spend to `/cost`; and gives agents 8 grace turns at their turn limit. Of the agents lemonpi ships, only `Explore` sets a turn limit (30). `workflowToolExposure: "skill"` keeps the full workflow script reference out of the tool description, since workflows run only on explicit opt-in. `tasks-config.json` keeps task files under the agent directory instead of each repository, leaves auto-cascade off (`implement-spec` owns the ticket frontier), and collapses completed tasks.

### OpenAI models

lemonpi configures the current GPT-6 family from the [OpenAI model documentation](https://developers.openai.com/api/docs/models):

| Model | Context window | Max API input | Max output | Reasoning efforts |
| --- | ---: | ---: | ---: | --- |
| [GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) | 1,050,000 | 922,000 | 128,000 | low, medium, high, xhigh, max |
| [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) | 1,050,000 | 922,000 | 128,000 | low, medium, high, xhigh, max |
| [GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) | 1,050,000 | 922,000 | 128,000 | none, low, medium, high, xhigh, max |
| [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) | 1,050,000 | 922,000 | 128,000 | none, low, medium, high, xhigh, max |

All four accept text and images and produce text. Pi's `off` maps to `none` only where supported; `minimal` is disabled. Pi 1.6.0 bundles all four, so lemonpi only overrides their metadata; each model keeps Pi's built-in transport, compatibility flags, and image limits. lemonpi removes the Terra definition an earlier version added for Pi 1.4.0, because a full definition would replace Pi's built-in model; an entry carrying any field lemonpi did not write is left alone.

`status` reports retired `gpt-6-astra` and `gpt-6.1-sol` entries under `modelOverrides` for `openai` and `openai-codex` as drift. `install` backs up `models.json` before removing them. If a retired override contains any field lemonpi never wrote, including a nested field, the whole entry is kept and is not reported as drift.

On `openai`, Pi uses the same model metadata whether you supply an API key or use Sign in with ChatGPT. The 922,000-token input cap is documented for the public API; OpenAI does not document the input limit for Sign in with ChatGPT on `openai`. The separate `openai-codex` configuration retains Pi's 272,000-token context window for Astra and Luna and 500,000 for Sol and Terra (Pi 1.6.0's catalog). Those settings do not establish the limit for sign-in on `openai` or guarantee access to a model.

For those four `openai/` models, lemonpi sets a minimum compaction reserve of 144,384 tokens without changing the model metadata. With compaction enabled, the shipped reserve triggers automatic compaction when Pi's estimate exceeds 905,616 tokens, 16,384 below the API input cap. Higher per-model reserves trigger earlier. lemonpi leaves global compaction fields, sibling fields such as `keepRecentTokens`, other models (including `openai-codex`), and project settings alone. Project overrides can change the effective threshold. This check uses Pi's token estimate; a large input or tool result can still exceed the API cap.

Cost estimates use Standard API pricing, including cached reads, 30-minute cache writes, and the request-wide price increase above 272,000 input tokens (2× input/cache and 1.5× output). Codex uses those rates only as estimates, not subscription billing. Fast, Ultrafast, Batch, Flex, regional processing, and longer cache-retention rates are not represented.

Existing subagent selections and the Claude Code default remain unchanged. lemonpi does not create credentials or log in. Use `OPENAI_API_KEY` for API-key access, or Pi's `/login` for Sign in with ChatGPT on `openai` or `openai-codex`. Model access still depends on your account.

Apply or preview the configuration with:

```sh
node bin/lemonpi.js install --dry-run
node bin/lemonpi.js install
```

`status` and `doctor` inspect model configuration locally, without checking network access or authentication. Open `/model` in Pi to reload `models.json` after installing.

To check the boundary locally, point `LEMONPI_PI_SDK` at `dist/index.js` inside an installed `@earendil-works/pi-coding-agent` package. This test generates settings in a temporary directory, calls Pi's SDK, and needs no credentials or provider requests:

```sh
LEMONPI_PI_SDK=/path/to/pi-coding-agent/dist/index.js node --test test/pi-compaction.test.js
```

## Private skills

> **Placeholder — Area 4:** this section will be completed by the Private skills area.

## Contributing

Add a [changeset](docs/changesets.md) to each ordinary PR, even if it has nothing to release.

## Troubleshooting

> **Placeholder — Area 5:** this section will be completed by the Readiness area.
