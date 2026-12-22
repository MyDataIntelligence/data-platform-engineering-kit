> Time: 4 lessons, 100 min · Level: start · Last tested: 2026-12-14

You start with an empty project and end with a tested table that is updated every morning. The series is for who knows SQL and does not know dbt yet.

## What is dbt and why do we use it?
With dbt you write every operation on your data as a small `select` in a file of its own: a model. In this series a list of three bike rides grows into an overview per station.

- **Reusable:** a model builds on another model with `ref()`, without copying the SQL.
- **Checkable:** a test says so when a station is there twice or a value is missing.
- **Maintained together:** SQL and tests are in Git, so every change goes through a pull request.

## What will you do?
1. **Prepare:** you open the project and test the connection to your own workspace.
2. **Build:** you load three rides and count them per station.
3. **Test:** you lay down what a valid row is, and see a test fail and pass.
4. **Schedule:** you let the pipeline update the table every morning.

## What do you need?
- A branch with a workspace of its own, and write access to it.
- An editor with a terminal, and dbt with the adapter of your team. Lesson 01 checks both.
- **Optional:** the practice files of the lesson you follow. All code is in the lessons too.

## Where do you start?
**[Start at 01 · Get your project ready](/Workshops/dbt%20in%20Fabric/01%20Get%20your%20project%20ready).** There you test the connection to your own workspace.

::: mermaid
graph LR
  A[Project ready] --> B[Rides per station] --> C[Tested table] --> D[Updated every morning]
:::

## The route
Per lesson you see what you end with and what you use of it in the next lesson.

| Lesson | Time | You end with | You use this next |
| --- | --- | --- | --- |
| [01 · Get your project ready](/Workshops/dbt%20in%20Fabric/01%20Get%20your%20project%20ready) | 20 min | `dbt debug` says all checks pass. | **To 02:** the same folder, terminal and branch. |
| [02 · Build your first model](/Workshops/dbt%20in%20Fabric/02%20Build%20your%20first%20model) | 25 min | The table `rides_per_station` has two rows. | **To 03:** the seed and the model get tests. |
| [03 · Test your data](/Workshops/dbt%20in%20Fabric/03%20Test%20your%20data) | 25 min | Three tests pass, after one mistake made on purpose. | **To 04:** the pipeline runs the same build. |
| [04 · Schedule the build](/Workshops/dbt%20in%20Fabric/04%20Schedule%20the%20build) | 30 min | The pipeline has updated the table once by itself. | **Done.** On to the extras. |

## Way of working
### From file to table

::: mermaid
graph LR
  A[Change a file<br/>.sql or .yml] --> B[Pull request<br/>review] --> C[Pipeline<br/>builds and tests] --> D[Table in Fabric]
:::

You change only files on your own branch; the pipeline builds and tests them for the shared environments.

| Part | Yourself | Pipeline |
| --- | --- | --- |
| A new model | `.sql` in `models` | builds the table |
| A test | lines in `schema.yml` | runs at every build |

## Extras
- [Looking at lineage](/Workshops/dbt%20in%20Fabric/Looking%20at%20lineage): follow in 10 minutes which models a change touches.

Reference: [Guide](/Workshops/dbt%20in%20Fabric/Guide) for the concepts, and what you do at an error message.
