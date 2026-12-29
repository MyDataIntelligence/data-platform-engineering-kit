With dbt you write every operation on your data as a small query in a file of its own. In this workshop you start with three bike rides and make a tested overview per station, step by step.

You start in Microsoft Fabric. After that you can have the table updated every morning, or go on locally in VS Code.

<small>Beginner · Basic route 70 minutes · No local installation needed for the basic route</small>

[Start with lesson 01 · Get your project ready](/Workshops/dbt%20in%20Fabric/01%20Get%20your%20project%20ready) · [See all workshops](/Workshops)

## What will you learn?

| Part | What will you do? | Time |
|---|---|---:|
| Training 1 · Your first table | Open your dbt job and count three rides per station. | 45 min |
| Training 2 · Tests | Let a test fail, repair the mistake and see the test pass. | 25 min |
| Training 3 · Schedule (optional) | Let the pipeline update the table every morning. | 30 min |

## What do you need?

- Access to the repository of your team and to Fabric.
- A feature branch of your own with a workspace. <span title="A feature branch is a separate version of the project files in which you keep your own changes."><img src="icons/info.png" alt="Explanation" width="16" height="16" style="vertical-align:middle;"/></span>
- Only for the local route: VS Code, and dbt with the adapter of your team.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/info.png" alt="Explanation" width="16" height="16" style="vertical-align:middle;"/> Why do we use dbt?</summary>

A dbt model is an SQL query that describes one step in the processing of your data. That is how you use the separate rides to make an overview per station.

- Reusable: with `ref()` you build on another model without copying the SQL.
- Checkable: a test says so when a station is there twice or a value is missing.
- Maintained together: SQL and tests are in Git, so you can see every change.

</details>

</div>

<div style="margin:8px 0 12px;">

<details>
<summary>What is the difference between Fabric and VS Code?</summary>

Do you work in both editors? Commit in Fabric first and pull that commit in VS Code before you go on.

| | <img src="icons/globe.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Fabric | <img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> VS Code |
|---|---|---|
| Edit | In the dbt job | In the local Git folder |
| Run | build → Run | `dbt build` in the terminal |
| Share | Commit through Source control | Commit and push through Source Control |

</details>

</div>

## Straight to work on your own job?

Do you want to make a dbt job without following the workshop? Go straight to the guide.

- [Make and set up a dbt job](/Workshops/dbt%20in%20Fabric/Guide)

<small>Last tested: 14 December 2026</small>
