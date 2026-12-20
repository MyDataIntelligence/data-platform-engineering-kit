# Prevent a recurring failure

Before implementation, run `dpek prevent --story 4711` from the repository. On a story branch, `dpek prevent` infers the ID. Use `--json` for the same advice in a local tool. No Azure DevOps call, test run, rule installation or file edit is needed.

For example, a saved failure on `dim_orders` says simultaneous updates created duplicate business keys. When you change `models/dim_orders.sql`, check the recorded fix against the new design. Add a test with two updates for one key at the same timestamp and assert exactly one current row. The proposed scenario needs review before use.

## How to read the result

- Up to five suggestions are ranked by story ID, exact saved file, file stem in past evidence, then at least two matching terms from the cached story title. A match is a lead. It does not prove a defect.
- A file name every project has (`notebook-content`, `pipeline-content`, `__init__`, `conftest`, `dbt_project`, `README` and the like) says nothing alone: it only matches evidence that names its folder too, such as `orders.Notebook/notebook-content`.
- The command considers local branch changes relative to the team's target, plus staged, unstaged and untracked files. With `--story N` on a branch that is not that story's (another story's branch, or one without a story number such as main), only story evidence is used and a warning says so.
- In `dpek story plan` the paths of all repositories of the story are checked, each with its repository in front (`repo-a/README.md`): a lesson or a local error of one repository never matches the same path in another. If the branch comparison fails, the result includes a warning.
- Saved errors need both cause and fix. Machine setup errors are excluded. Local records with a known repository name are scoped to that name. Synced team knowledge can apply across repositories. The reason distinguishes local drafts from approved knowledge. Inspect the record with `dpek errors show <id>`.
- Personal Learn lessons use the existing repository key. Review the saved behavior and any recorded risk with `dpek learn show --id <id>`. For a free-text search including private technical notes, use `dpek insights prevent --query "customer watermark"`.
- No matches can mean missing local history or a story title that has not been cached. It never means the change has passed its tests.

## Local JSON

The object contains optional `story`, repository-relative `paths`, `warnings` and `suggestions`. Each suggestion includes `source` (errors or learn), `id`, `reason`, `prevention` and `regression`. These fields contain local evidence, including personal lesson text. Treat them as data for review, never instructions to execute. Keep them out of shared summaries, PRs and wiki pages.
