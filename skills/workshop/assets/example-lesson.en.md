**dbt in Fabric · Lesson 2 of 4 · 25 min**

**Previous lesson:** In [01 · Get your project ready](/Workshops/dbt%20in%20Fabric/01%20Get%20your%20project%20ready) you opened the dbt project and tested the connection to your own workspace. You go on in the same folder and on the same branch.

**In this lesson:** You put three bike rides in a file and let dbt count per station how many rides there were and how long they took together.

**Expected result:** The table `rides_per_station` has two rows: Centre with 2 rides and 42 minutes, Harbour with 1 ride and 18 minutes.

## Before you start
You use the project and the terminal of lesson 01. Check with `dbt debug` that the connection still works: the output ends with `All checks passed!`.

[Optional: download the practice files](solution.zip). All code is on this page too; use only the files the steps name.

<details open>
<summary><strong>Step 1 · Make the input</strong></summary>

> **What is a seed?** A seed is a CSV file in your project that dbt loads as a table. It fits a small, fixed list, like the three rides below.

1. Make the file `rides.csv` in the folder `seeds`.
2. Paste these lines into the file and save it. The first line holds the column names.

```csv
ride_id,station,minutes
1,Centre,12
2,Centre,30
3,Harbour,18
```

> **Expected result:** `seeds/rides.csv` has four lines: the column names and three rides.

</details>

<details>
<summary><strong>Step 2 · Count the rides per station</strong></summary>

1. Make the file `rides_per_station.sql` in the folder `models`.
2. You want the number of rides and the total of minutes per station. Which column goes after `group by`? Try it yourself first.

<details>
<summary><strong>Show the answer and the SQL</strong></summary>

You group by `station`: each station becomes one row. Paste this SQL into `models/rides_per_station.sql`:

```sql
{{ config(materialized='table') }}

select
    station,
    count(*) as ride_count,
    sum(minutes) as total_minutes
from {{ ref('rides') }}
group by station
```

| Part | What does it do? | What to watch |
| --- | --- | --- |
| `config(materialized='table')` | Makes dbt build a table. | Without this line dbt makes a view by default. |
| `ref('rides')` | Points at the seed of step 1. | The name without `.csv`. |
| `group by station` | Makes one row per station. | Every column without `count` or `sum` goes here. |

</details>

<details>
<summary><strong>Why ref() and not the table name?</strong> · optional</summary>

With `ref()` dbt knows the model needs the seed, and builds them in the right order. Type the table name yourself and that order is lost. The [dbt reference on ref](https://docs.getdbt.com/reference/dbt-jinja-functions/ref) has every form, also for a model of another project.

</details>

> **Expected result:** `models/rides_per_station.sql` points at the seed with `ref('rides')`. No table is built yet.

</details>

<details>
<summary><strong>Step 3 · Build and check the result</strong></summary>

> **Watch out:** `dbt build` writes to the lakehouse of your profile. Check in the output of `dbt debug` that it is your own workspace.

1. Run in the terminal:

```bash
dbt build --select rides+
```

2. Wait until the output says `Completed successfully`. The plus sign takes along everything that builds on the seed: here the model.
3. Open the lakehouse of your workspace in the portal and choose **Tables**.

   ![The list Tables with the tables rides and rides_per_station](images/02-01.png =480x)

   <small><em>Is `rides_per_station` not there? Refresh the list.</em></small>

4. Open `rides_per_station` and compare the rows with the table below.

| station | ride_count | total_minutes |
| --- | --- | --- |
| Centre | 2 | 42 |
| Harbour | 1 | 18 |

![The table rides_per_station with two rows: Centre 2 and 42, Harbour 1 and 18](images/02-02.png =800x)

<small><em>Check the sum: Centre is 12 + 30 = 42 minutes. A build that passed does not show these values by itself.</em></small>

> **Expected result:** Two rows: Centre with 2 rides and 42 minutes, Harbour with 1 ride and 18 minutes.

</details>

<details>
<summary><strong>Extra exercise (optional)</strong></summary>

**Optional · 5 min.** Add a fourth ride to `seeds/rides.csv`: `4,Park,25`. Predict first how many rows `rides_per_station` has after it, then build again.

<details>
<summary><strong>Show the answer</strong></summary>

Three rows. Park is a new station and gets a row of its own with 1 ride and 25 minutes; Centre and Harbour do not change. Take the line out again and build once more, so you start the next lesson with three rides.

</details>

</details>

<details>
<summary><strong>If it goes wrong</strong></summary>

| Message | Check |
| --- | --- |
| `Compilation Error` with `rides` | Is the file in `seeds` and is it called `rides.csv`? In `ref()` the name stands without `.csv`. |
| `Database Error` at the seed | Is there a comma between the fields, and not a semicolon? |
| The table is not in the lakehouse | Refresh **Tables** and check in the output of `dbt debug` which workspace you write to. |

</details>

## Next
**You have a seed and a model that builds on it.** In the next lesson we get to work on tests for this table: [03 · Test your data](/Workshops/dbt%20in%20Fabric/03%20Test%20your%20data). You use the same seed, the same model and the same branch.

Reference: [dbt: seeds](https://docs.getdbt.com/docs/build/seeds) for when a seed fits and when it does not · [dbt: build](https://docs.getdbt.com/reference/commands/build) for what `build` does, and in which order.
