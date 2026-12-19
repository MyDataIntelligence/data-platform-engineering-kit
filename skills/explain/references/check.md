# The check before approve: predict, look, explain back

Reading an explanation gives the feeling of understanding; testing yourself builds it. So the user answers first and the
facts grade the answers. Three to five minutes; skipping is always allowed and only counted.

## Steps
1. Facts: `dpek learn check --json` (add `--pr 42`, a link, or `--range a..b`). It gives `title`, `files` (paths only),
   `risky` (path, line, why), `depth` (`skip`, `quick`, `full`) and `lineage` (what changed Fabric notebooks read and write).
   For the expected answers also `dpek learn change --json` with the same target. Nothing else first.
2. `depth: skip`: say in one line that the check may be skipped (small, or docs only) and ask "toch doen?" with the
   question tool (Ja / Overslaan). Overslaan: save `{"kind":"check","title":…,"skipped":true}` and stop.
3. **Predict.** Show only the title and the file list. Ask with the question tool, own answer only: "Wat verandert er
   volgens jou, en welke tabel of welk notebook wordt geraakt?" Never show code, a diff or an explanation before.
4. **Look.** One Mermaid before/after picture with one gap: the new step drawn as `[ ?? ]`, and under it the question
   what stands on `??` and why. With `lineage`, draw what the notebook reads and writes and put the gap on a write.
   Then name the 2 or 3 `risky` pieces (file:line and why), nothing more; the user may open them.
5. **Explain back.** Three open questions (quick) or up to five (full), in this order, one question-tool call each:
   - "Wat doet dit in één zin?"
   - "Wie merkt het als dit fout is, en waaraan?" (callers, tests, lineage, the report or table downstream)
   - one compute question from the facts: small input rows and what comes out, e.g. "3 rijen in, order 17 staat er twee
     keer in: hoeveel rijen staan er na de run in silver?" (from a merge key, dedup, a filter or a join in the hunks)
   Full depth adds one on the risky piece ("wat gebeurt er bij een tweede run?", "welke rechten krijgt dit?").
6. **Grade** each answer against the facts only: `correct` true or false, with `expected` from the facts in one line.
   What the facts cannot settle is `verified: false` (niet geverifieerd): never right, never wrong. Show per question
   ✓ or ✗ with the expected answer, then the score ("2 van 3 raak"). The prediction hits (`predictionHit`) when it named
   what really changed.
7. Write `check.json` with your file tool and run `dpek learn check save --file check.json`. What was missed and
   verified goes into the review queue (back after 2 days, 1 week, 3 weeks: `dpek learn due`).

```json
{"kind":"check","title":"#123 Klantsegment per regio","source":{"pr":42},
 "prediction":"dedup op order_id","predictionHit":true,
 "questions":[{"question":"Wat doet dit in één zin?","kind":"open","expected":"…","given":"…","correct":true,"verified":true,"concept":"Delta merge"}]}
```

## A Terraform change (the facts have `terraform`)
The plan is the source, not the *.tf files: run its `plan` command (`dpek tf plan --pr 42`) and use only what it printed.
- /leer: explain in the fixed `order`: (1) what disappears or is replaced and why, (2) access and identity, (3) the rest as
  numbers. Each symbol once in plain words: `+` nieuw, `~` aangepast, `-` weg, `-/+` eerst weg dan nieuw, `+/-` eerst nieuw
  dan weg, `<=` alleen gelezen; "(known after apply)" is "nog niet bekend". One line in detail: `dpek tf explain <address>`.
- /check: the prediction is "wat verdwijnt, wie krijgt of verliest toegang?". With `identity: true` the open questions are
  the fixed `checkQuestions` (who gets access, which scope, which role, who loses access even for a minute, a new secret and
  where it is after apply, which environment), graded against the plan summary only.
- VEROUDERD, no plan step or no summary: say so; never guess a plan from the code, never paste plan text, state or values.

## Rules
- The user's own words first, always; then the picture; then the questions. No multiple choice.
- Never invent a table, column or number: from the facts, or `verified: false`.
- No ranking, no score to anyone else, never block the approve. One line at the end, no question.
- Weekly (`dpek learn week --practice`): the review questions due (`dpek learn answer --id Q --right|--wrong` after the
  user answered), one change of a few weeks ago to explain cold, one thing to do by hand.
