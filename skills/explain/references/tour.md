# A visual lesson (iDiagram Learn)

Only when the user wants to SEE the change ("laat het zien", "maak er een les van in iDiagram", "voor en nu", "rondleiding",
`/leer rondleiding`, the panel's Visualiseer button).
The CLI builds the blocks; you write the story: what to look at, step by step.

1. Read the generated lesson. If it has not been generated yet: `dpek learn lesson --out lesson.json --json` (add `--pr 42` or `--range a..b`). The answer names the lesson file and every block:
   `id`, `parent`, `status` (added, removed, changed, unchanged) and `code` (it has before and after lines). Ids look like
   `d:app` (a folder), `f:app/rules.py` (a file), `s:app/rules.py#scale` (a changed name). Use these ids only.
2. If the facts-only tour needs narration, write a temporary story overlay (UTF-8) outside the repository, in the team language. Keep the generated nodes and edges:
   - `tour`: 5 to 9 steps. One step is one screen: `say` is ONE sentence that tells what the user looks at, `look` is the one
     thing to notice. Plain words, no jargon the picture does not show. Order: the whole, then the folder, then before and
     now, then the lines, then one case, then why it matters.
   - A step shows one picture: a level (`at`: the block whose inside is shown, none for the top; `show`: the blocks the
     step is about, the rest is dimmed), the lines (`"code": true` with the block first in `show`), or a case of a walk
     (`"walk": {"case": 0, "reveal": "ask"}`; with `ask` the user predicts first and `after` explains the outcome).
   - `blocks`: per block id a `detail` sentence, and for the changed ones `decision` and `alternative` when the story or the
     commits give them.
   - `walks`: only for a rule or a decision: `checks` (the questions), `results`, `versions` (before and after, each with
     its `code`, the `checks` it asks in order and `lines` per check) and `cases` with one run per version. Compute every
     run by running the real code on the case (a one-off script, outside the repository), never by reasoning: a wrong
     run teaches the wrong thing.
3. `dpek learn lesson --file <temporary-story.json> --out lesson.json` with the actual temporary path and the same range and requested output path. It lists every id or walk that does not fit and writes nothing until all fit. Remove your temporary overlay.
4. `dpek learn lesson validate --file lesson.json` checks the saved lesson structure and references, independently of the source facts. Tell the user the requested file and how to open it, as the command prints it. The file is read in the browser and not uploaded;
   it holds source lines, so it is personal.
5. After the lesson the user may paste what Copy results gave into a file: `dpek learn lesson results --file results.json`
   keeps the predictions; a miss comes back with `dpek learn due`.

Example of a story:

```json
{"tour": [
  {"say": "This change touches two folders.", "look": "The marked folders hold the change.", "show": ["d:app"]},
  {"at": "d:app", "show": ["f:app/rules.py"], "say": "Left is how it was, right is how it is now.", "look": "A dashed box is a file that was not there yet, or is gone."},
  {"show": ["f:app/rules.py"], "code": true, "say": "The old rule looked at the extension only.", "look": "Red is gone, green is new."}],
 "blocks": {"f:app/rules.py": {"detail": "Decides which files count as documentation."}}}
```

Never invent a block, a line or an outcome: what the facts do not give is `niet geverifieerd` in the sentence, or left out.
