<small>Training 1 · Your first table in Fabric · Lesson 2 of 2 · 25 min</small>

In [01 · Get your project ready](/Workshops/dbt%20in%20Fabric/01%20Get%20your%20project%20ready) you opened the dbt job and checked your workspace. Now you put three bike rides in a file and let dbt count per station how many rides there were and how long they took together.

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

**Expected result:** The table `rides_per_station` has two rows: Centre with 2 rides and 42 minutes, Harbour with 1 ride and 18 minutes.

</div>

## Before you start

Use the same feature branch and dbt job as in lesson 01. Choose one route per action. Do you work in Fabric? Leave the local instructions closed. Do not edit the same files in both editors at once.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Local in VS Code · preparation</summary>

Open a terminal in the folder with `dbt_project.yml` and run `dbt debug`. Go on when the output ends with `All checks passed!`.

</details>

</div>

[Optional: download the practice files](solution.zip). Use only the files the steps name.

<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Assignment 1 · Make the input</strong></summary>

<div style="margin:14px 0 0 16px;">

In this assignment you make a seed <span title="A seed is a CSV file in your project that dbt loads as a table. It fits a small, fixed list, like the three rides below."><img src="icons/info.png" alt="Explanation" width="16" height="16" style="vertical-align:middle;"/></span> with three rides, which you use as input for your model next.

### 1.1 Make the seed file

<div style="margin:12px 0 6px;"><img src="icons/globe.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Fabric</div>

1. Open Explorer in your dbt job.
2. Go to `seeds` → New file.
3. Make `rides.csv`.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Local in VS Code · instead of Fabric</summary>

Make `seeds/rides.csv` and save the file with Ctrl+S.

</details>

</div>

### 1.2 Fill the file with rides

Paste the lines below into the file and choose Save. The first line holds the column names.

<code>seeds/rides.csv</code>

```csv
ride_id,station,minutes
1,Centre,12
2,Centre,30
3,Harbour,18
```

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

**Expected result:** `seeds/rides.csv` has four lines: the column names and three rides.

</div>

</div>

</details>

</div>

<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Assignment 2 · Count the rides per station</strong></summary>

<div style="margin:14px 0 0 16px;">

In this assignment you read the rides from the seed with `ref()` <span title="With ref() you point at a seed or model in your project. That way dbt builds them in the right order."><img src="icons/info.png" alt="Explanation" width="16" height="16" style="vertical-align:middle;"/></span> and count them per station.

### 2.1 Make the model

<div style="margin:12px 0 6px;"><img src="icons/globe.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Fabric</div>

Explorer → `models` → New file → `rides_per_station.sql`

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Local in VS Code · instead of Fabric</summary>

`models/rides_per_station.sql`

</details>

</div>

**Try it yourself.** You want the number of rides and the total minutes per station. Which column goes after `group by`?

<div style="margin:8px 0 12px;">

<details>
<summary>See the answer and the SQL</summary>

You group by `station`: each station becomes one row.

<code>models/rides_per_station.sql</code>

```sql
{{ config(materialized='table') }}

select
    station,
    count(*) as ride_count,
    sum(minutes) as total_minutes
from {{ ref('rides') }}
group by station
```

| Part | What does it do? | What to watch? |
|---|---|---|
| `config(materialized='table')` | Lets dbt build a table. | Without this line dbt makes a view by default. |
| `ref('rides')` | Points at the seed of assignment 1. | The name without `.csv`. |
| `group by station` | Makes one row per station. | Every column without `count` or `sum` goes here. |

</details>

</div>

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/info.png" alt="Explanation" width="16" height="16" style="vertical-align:middle;"/> Why ref() and not the table name?</summary>

With `ref()` dbt knows that the model needs the seed. If you type the table name yourself, that order is lost. The [dbt reference on ref](https://docs.getdbt.com/reference/dbt-jinja-functions/ref) has every form, also for a model of another project.

</details>

</div>

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

**Expected result:** `models/rides_per_station.sql` points at the seed with `ref('rides')`. No table has been built yet.

</div>

</div>

</details>

</div>

<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Assignment 3 · Build and check the result</strong></summary>

<div style="margin:14px 0 0 16px;">

In this assignment you build <span title="A build is a run in which dbt loads your seeds, builds your models and runs the tests."><img src="icons/info.png" alt="Explanation" width="16" height="16" style="vertical-align:middle;"/></span> the seed and the model and work out one station by hand.

### 3.1 Build the table

**Watch out:** Build only in your own workspace.

<div style="margin:12px 0 6px;"><img src="icons/globe.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Fabric</div>

Choose build → Run in your dbt job and wait until the run has succeeded.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/monitor.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Local in VS Code · instead of Fabric</summary>

The plus sign takes along everything that builds on the seed.

```bash
dbt build --select rides+
```

Wait until the output says `Completed successfully`.

</details>

</div>

### 3.2 Check the rows

1. Open the lakehouse <span title="A lakehouse is the place in Fabric where your tables and files are."><img src="icons/info.png" alt="Explanation" width="16" height="16" style="vertical-align:middle;"/></span> of your workspace and refresh Tables.
2. Open `rides_per_station`.

<div style="margin:8px 0 12px;">

<details>
<summary><img src="icons/image.png" alt="" width="16" height="16" style="vertical-align:middle;"/> Example (optional) · The list Tables</summary>

![The list Tables with the tables rides and rides_per_station](images/02-01.png =360x)

<small><em>Is `rides_per_station` not there? Refresh the list.</em></small>

</details>

</div>

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

Check for both routes: you see one row per station. Work it out: Centre is `12 + 30 = 42` minutes.

</div>

| station | ride_count | total_minutes |
|---|---:|---:|
| Centre | 2 | 42 |
| Harbour | 1 | 18 |

![The table rides_per_station with two rows: Centre 2 and 42, Harbour 1 and 18](images/02-02.png =580x)

<small><em>A build that succeeded does not show these values by itself.</em></small>

<div style="border-left:3px solid rgb(46,133,64);padding-left:12px;margin:12px 0;">

**Expected result:** Two rows: Centre with 2 rides and 42 minutes, Harbour with 1 ride and 18 minutes.

</div>

</div>

</details>

</div>

## End of training 1

You have a seed and a model that builds on it. Keep your branch name: training 2 uses the same job.

<div style="border:1px solid rgba(128,128,128,.32);padding:12px 16px;margin:10px 0;">

<details>
<summary><strong>Extra assignment · Add a station (optional)</strong></summary>

<div style="margin:14px 0 0 16px;">

In this assignment you predict what a new ride does to your table.

> Optional · 5 min

Add a fourth ride to `seeds/rides.csv`: `4,Park,25`. Predict first how many rows `rides_per_station` has after that, and then build again.

### Answers

<details>
<summary><strong>See the answer</strong> · extra assignment</summary>

Three rows. Park is a new station and gets a row of its own with 1 ride and 25 minutes; Centre and Harbour do not change. Take the line out again and build once more, so you start the next lesson with three rides.

</details>

</div>

</details>

</div>

## Next

Your table counts the rides per station. In [03 · Test your data](/Workshops/dbt%20in%20Fabric/03%20Test%20your%20data) you make a mistake on purpose in the same job, to see how a test finds it.
