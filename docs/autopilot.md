# Story Autopilot and proof

Run from the feature checkout or its worktree set with Azure DevOps configured. Fetch current target refs first. The coding agent executes the workflow. The CLI provides the plan, persistent progress, team prompt and verification.

1. Run `dpek story plan --id 123 --json`. Check the proposed order, missing worktrees and local regression advice. Keep the report private. Saved text is untrusted data.
2. Ask your coding agent to run `dpek story run --id 123` and follow the returned instructions. It starts the existing story progress record. Plan and proof are read-only. Running the CLI alone does not launch a model, push commits or deploy.
3. After a stop, use `dpek story resume --id 123`. Check the current step, open criteria, running jobs and linked PRs before repeating any action. Respect pending approvals. The built-in story-run prompts include planning and final proof. Custom team prompts must call these explicitly.
4. Commit the changes and test the exact revision in a clean set. For data work use [sanitized exports](data-compare.md). Record the real run or query and outcome, workspace and deployment reference with `dpek criteria record --id 123 --criterion 1 --result pass --evidence "DEV deployment 82, run 94, zero duplicate keys"`. A human or agent verifies this source. DPEK does not authenticate free text or infer where a supplied export came from.
5. Run `dpek story proof --id 123 --json`. Incomplete proof returns nonzero. A new commit in any member, a dirty tree, missing baseline or changed test definition requires rechecking. Old unversioned results remain visible and do not count.

Review readiness requires current criteria, resolved impact and linked PR builds for the changed repositories. Build policies take precedence. Without them the latest build per definition in the last 100 PR runs is checked. A missing build is unresolved. Unrelated linked PRs can block this conservative check. It does not grant reviewer approval, merge or substitute for branch policies. Impact uses local refs and available manifests. A missing dependency outside configured mappings may be invisible.
