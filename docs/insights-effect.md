# Does dpek help? `dpek insights effect`

`dpek insights` says what your conversations cost and where they go wrong. `dpek insights effect` says whether the work
reaches the target faster and better. It reads Azure DevOps itself; no model is asked.

```
dpek insights effect --days 90 --split 2026-12-01
```

Per week, for the repositories in team.yaml (all completed pull requests of the period):

| figure | what it means | better |
|---|---|---|
| doorlooptijd | median time from creating a pull request to its merge | lower |
| review-rondes | median pushes after the first one | lower |
| threads | median comment threads people wrote | lower |
| rood vóór groen | median red PR-build runs before the first green one | lower |
| eerste build groen | share of pull requests whose first PR build was green | higher |

`--split <date>` puts the period before and after a date next to each other: the day dpek came into use, or a release
you want to judge. Whether one pull request was made with dpek cannot be seen, so compare periods, not pull requests.

Under it: the dpek commands that change something and were not run on this PC in the period (read commands are not
recorded). Those are candidates to drop; ask the team before you do.

## Rules

- Team totals only. There is no figure per person: in a small team that is a ranking.
- Under about twenty pull requests in a period the figures say nothing yet; the output says so.
- `--json` gives the same for a sheet or a chart.

## A plan of four weeks

1. Now: `dpek insights effect --days 90` as the starting point (save the output).
2. Four weeks of normal work with dpek.
3. Then: `dpek insights effect --days 120 --split <the start date>`.
4. Decide on the figures: what to build next, what to drop.
