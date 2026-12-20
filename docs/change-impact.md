# Change impact before review

Run `dpek impact` from a clone or worktree set. To select a story and an explicit comparison branch, use:

```sh
dpek impact --story 42 --base staging
dpek impact --story 42 --base staging --json
```

DPEK resolves the target separately in each repository unless you supply a base. The report compares the merge base to the working tree, including committed, staged, unstaged and non-ignored untracked paths. Renames appear as removal plus addition. It uses local refs, so update them first when you need the latest remote changes. A story number selects a local worktree set when available. Without one, check the reported branch and any warning about story association.

## How to read the result

- `repos` gives the branch, HEAD, target, merge base, changed paths and deleted paths. HEAD alone does not identify uncommitted changes.
- `mapped` uses team.yaml `crossRepo.pathMaps` and repository aliases. Maps named after another repository point to that destination. A generic map suggests each other configured repository. Verify these proposed paths before porting. No destination is modified.
- `order` is a suggested validation sequence inferred from those mappings. Independent repositories are sorted by name. Cycles leave blocked entries out and appear in `unknown`. This is not a deployment order.
- `tests` suggests checks. Per-repository entries include the source paths behind test selection. Configure `tests.map` for custom suites such as Robot. Fabric items are ordered by logical-ID references, with a maximum of 25 steps. dbt uses existing project-local `target/manifest.json` files for selectors, downstream models, tests and exposures. Regenerate stale manifests before relying on them. Test names are sampled by the dbt planner.
- `risk` is high for changed contract paths (`pullRequest.userImpact.contractPaths`), non-document deletions or exposed dbt changes. Otherwise unresolved analysis yields unknown, mapped or substantive changes yield medium, and documentation-only or empty diffs yield low. Check `unknown` even when risk is high.

The command runs no tests and writes no PR, work item or deployment. Its suggestions are local evidence for planning. It cannot infer runtime lineage, confirm remote deployment state, or certify that a change is safe. Automation should inspect `unknown` and `risk` even on exit code zero.
