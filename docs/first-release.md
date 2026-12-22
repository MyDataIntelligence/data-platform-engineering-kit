# The first release of Data Platform Engineering Kit (1.0.0): what the owner sets up

> This page is how 1.0.0 was set up, with a `staging` branch between a change and `main`. Since the release after 1.0.2 every change goes
> to `main` and a release is made from a PC: [release-local.md](release-local.md).

Data Platform Engineering Kit 1.0.0 starts in a new repository with one first commit and a new npm package. Nothing of this is done by the code:
no repository was created, nothing was pushed and nothing was published. Do the steps in this order; the order matters at
steps 2, 3 and 6. Two statements about npm below start with "as far as we know": they were not checked against the registry.

## 1. GitHub

- Create the private repository `MyDataIntelligence/data-platform-engineering-kit`, with GitHub Actions enabled. Private repositories use Actions
  minutes of the organisation's plan (the Windows jobs of `ci.yml` and `tarball.yml` count double): check the billing of the
  organisation covers them.
- Push the first commit to `main`. Create `staging` from it. Protect both branches as in `MyDataIntelligence/aihub`
  (pull request required, the checks of `ci.yml` required).
- Check the author of the commits (`git log --format='%an <%ae>'`): the identity was copied from the local aihub checkout.

## 2. npm: claim the name with a version that is not 1.0.0

`release.yml` publishes with npm trusted publishing (OIDC): there is no npm token in the repository. As far as we know a
trusted publisher can only be added to a package that already exists, so the very first publish is by hand, from a signed-in
account with 2FA. Do not publish `1.0.0` by hand: a version cannot be published twice, so the `v1.0.0` tag run would fail at
`npm publish`, and the steps after it (the GitHub release with the team pack, the install check on Linux and Windows) would
not run.

```sh
npm view data-platform-engineering-kit            # must say 404: the name is free (or it is yours already)
cd cli && npm ci --ignore-scripts
npm version --no-git-tag-version 1.0.0-next.0
npm publish --access public --tag next
git checkout package.json package-lock.json
```

As far as we know npm points `latest` at the first version of a new package even with `--tag next`. `dpek update` and the daily
update check read `latest`, so do not tell colleagues to install before step 6 has put `1.0.0` there.

## 3. npm: the trusted publisher

On npmjs.com, package `data-platform-engineering-kit`, Settings, Trusted publisher: GitHub Actions, organisation `MyDataIntelligence`, repository
`data-platform-engineering-kit`, workflow file `release.yml`, no environment. The entry on `@ferronhooi/aihub` does not carry over.

## 4. The live smoke test

`release.yml` publishes a version tag only when the commit status `live-smoke` is green on the tagged commit or on the
release branch it merged ([live-smoke.md](live-smoke.md)). Set up for the new repository whatever posts that status for
aihub: a token that may write commit statuses on `MyDataIntelligence/data-platform-engineering-kit`, and the test organisation's sign-in.

`v1.0.0` has a one-time exception for a missing status (as do `v1.0.1`, `v1.0.6`, `v1.0.7`, `v1.0.8`, `v1.0.9`, `v1.1.0`, `v1.1.1`, `v1.1.2` and `v1.2.0` by separate owner decisions).
The `EXEMPT` list in `cli/scripts/live-smoke-status.mjs` records these tags. The exception applies only when the tagged commit is a merge commit with
exactly two parents whose second parent (the release branch) has the same files. The first commit of the repository has no
parents: tagging it fails the gate. So either follow step 6 as written, or post a green status first with
`node cli/scripts/live-smoke.mjs <org> <project> --report-status`.

## 5. Other services

- Sonar: the repository has no Sonar configuration and no Sonar step. If aihub is analysed by SonarQube Cloud (automatic
  analysis), create or bind a project for `MyDataIntelligence/data-platform-engineering-kit` there.
- VS Code extension: CI only uploads the artifact `dpek-vsix`; no workflow publishes to the Marketplace. `FerronHooi.data-platform-engineering-kit`
  is a new extension id, so a Marketplace release is a new listing (publisher `FerronHooi`, a Marketplace token of that
  publisher). `FerronHooi.ai-context-hub` does not update into it; `dpek legacy remove` uninstalls that one.
- Azure DevOps mirror (`azure-pipelines.yml`): it needs the variable `FeedRegistry`; the feed gets a package named `dpek`.
- The extensions repository: its `install\Install.cmd` still installs `@ferronhooi/aihub` and the `ai-context-hub` vsix, and
  its benchmark is `scripts/aihub-bench`. Change both to Data Platform Engineering Kit there, then put the sentence about it back in the README.

## 6. Release 1.0.0

1. Open a pull request to `staging` with at least one commit (the release change itself, for example a line in the
   changelog). The push to `staging` publishes `1.0.0-next.<run>` under `next`: check `npm i -g data-platform-engineering-kit@next` in a clean folder.
2. Merge `staging` into `main` with a merge commit: no squash, no fast-forward.
3. Tag that merge commit `v1.0.0` and push the tag. The workflow publishes `1.0.0`, moves `latest`, creates the GitHub
   release with `data-platform-engineering-kit-team-pack-1.0.0.zip` and installs the published package on Linux and Windows.
4. `npm view data-platform-engineering-kit dist-tags` must show `latest: 1.0.0`. Now tell the team.

## 7. Afterwards

- `npm deprecate @ferronhooi/aihub "renamed to data-platform-engineering-kit: npm i -g data-platform-engineering-kit, then dpek legacy remove"` (optional).
- Archive `MyDataIntelligence/aihub` or leave it read-only: the history and the old release notes stay there.
