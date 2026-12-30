# Boards, test plans and artifacts

Work items beyond `dpek story`, the sprint and board, Test Plans, or Azure Artifacts feeds. Reads at once; writes support
`--dry-run`, deletes need `--yes`.

1. One work item: `dpek workitem get --id 12`, `update --field "title=New" --field "assignedto=Anna"`, `comment --text-file c.md`,
   `link --type parent --to 9`, `tag --tags a,b`, `attach --file x.png`, `history`. Deleting a work item is refused (do it in Azure
   DevOps yourself). Types and states: `dpek workitem types`.
2. Find work: `dpek boards query run --mine`, `--query-file q.wiql` or `--saved "Open bugs"`; `dpek boards query list`.
3. Sprint and board: `dpek boards sprint list|items`, `capacity show`, `areas list`, `iterations list`, `show`, `backlog`, `tags`.
4. Test plans: `dpek testplan plans`, `suites --plan 1`, `points --plan 1 --suite 3`, `outcome --plan 1 --suite 3 --point 100 --to passed`.
   Results of a build: `testplan runs --build 265`, then `results --run 48` (failures first).
5. Packages: `dpek artifacts feeds`, `packages --feed F --filter lib`, `versions --feed F --package lib-core`. Read only.

```sh
dpek workitem tag --id 12 --tags blocked
dpek testplan runs --build 265
```

The CLI fills field names (title, state, assignedto, area, iteration, priority, tags), link types, JSON patch, the default team,
the feed hosts, paging.

403 on test plans: the account needs the Test Plans license. Not signed in: `dpek doctor`. Never delete what you did not create.

Rules: prose goes in files; `--json` when you parse.

## One field at a time
For “wat vul ik hier in?” use the current screen or screenshot. Give the visible field label, the value supported by
the story or settings, and how to check it. Mark a synthetic example as an example. If the screen is unclear, request
only the missing label or a redacted crop. Wait for the next screen. “Done” advances the explanation only.
Do not ask for credentials, submit the form or change access while giving directions.
