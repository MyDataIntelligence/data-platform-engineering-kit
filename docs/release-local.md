# A release from a PC

`cli/scripts/release-local.mjs` releases the version in `cli/package.json` from your own PC. It is how a release is made;
the release workflow on GitHub is the second way, for a tag pushed without it.

## Before

1. The version, `CHANGELOG.md` and `docs/releases/<version>.md` are raised in a pull request and merged to `main`.
2. You are signed in to npm (`npm login`, an account that may publish the package, with two-factor authentication) and to
   GitHub (`gh auth login`).

## Run it

```sh
git switch main && git pull --ff-only
node cli/scripts/release-local.mjs --dry-run     # everything but the publish, the tag and the release
node cli/scripts/release-local.mjs
```

| Step | Stops when |
| --- | --- |
| The checkout | it is not `main`, has changed or untracked files, is not at a freshly fetched `origin/main`, the version is on npm already, the tag is on another commit, or the Git/npm checks cannot verify those facts |
| `npm ci`, build, tests, skill lint | anything fails. A test file this PC cannot run is named with `--allow-test-failure <file>`, once per file; any other failure stops the release |
| Offline workflow and agent evaluation | an existing CLI workflow replay or, on Linux, a dialogue, scorer or fixture provenance test fails |
| The packed package | it contains files outside the tracked package sources and named build outputs, does not install into an empty folder, `dpek --version` is not the version, or `dpek doctor --offline` is not OK |
| Publish | you are not signed in to npm; npm asks for your one-time code |
| Registry verification | npm does not serve the exact tested archive within the retry window, or integrity cannot be established |
| Tag and GitHub release | never stops: a tag or release that could not be made is said with the command to make it |

`--tag next` publishes under another dist-tag (a pre-release version is refused for `latest`). `--no-github` leaves the tag
and the GitHub release out.

The script checks versions, signs in and publishes against the public npm registry. It reads the published versions into a fresh private npm cache. An unavailable
registry or unknown package cannot establish that the version is free. For a new package use the [first release](first-release.md)
procedure. The script checks Git and npm again after the tests, since another release or a change to main can happen in the meantime.

The packing step validates the actual npm file manifest, including files that are ignored by Git. It installs and starts
that archive, then publishes those same bytes. If a local extra file appears in the manifest, remove it from the package
source and retry. The dry run performs the same package check and uses npm's dry-run flag.

## Exercise the checks before merging

The pull request's read-only CI runs the same deterministic gate after building the CLI. It also installs
the same package archive into disposable prefixes on Ubuntu and Windows with npm install scripts disabled.
A PR triggers no publication. Run the gate locally from a checkout with Node 22 and Git (and Python 3 for
the Linux agent evaluation checks).

```sh
cd cli
npm ci --ignore-scripts
npm run build
node scripts/release-check.mjs
```

The gate exercises existing workflows against synthetic fixtures. It uses no model and has no timing
thresholds. See [benchmarks](benchmarks.md) for experimental measurements of agent quality and cost.

## Verify after publishing

If npm accepts the upload but the version is briefly missing, verification retries only that exact
version and its archive for up to fifteen minutes. Reads start immediately and then back off from five to
thirty seconds apart. The download checks the registry's SHA512 integrity and
the tested archive's SHA256. A malformed response, failed authentication or hash mismatch stops verification.

If the local script reports that npm accepted the upload but verification did not finish, do not publish
again. Use the printed `node cli/scripts/release-registry.mjs download` command with the tested SHA256.
After verification, continue the documented tag and GitHub release steps from the reported release commit.
For GitHub Actions, rerun the failed verification job once the archive is visible.

## What it does not do

- It runs on one operating system. The workflow installs and starts the package on Windows as well; from a PC that is not
  checked. With GitHub Actions available, run the Windows suite first: `gh workflow run ci`.
- It tests with what is on this PC. A clean machine may differ.
- npm's sign-in is yours. The workflow publishes through trusted publishing without a secret; from a PC the publish is
  under your npm account.
- Nothing enforces the gates but the script: someone who publishes with `npm publish` by hand skips them all.

After a release the tag is pushed. If the release workflow runs for that tag, it finds the version on npm and publishes
nothing.
