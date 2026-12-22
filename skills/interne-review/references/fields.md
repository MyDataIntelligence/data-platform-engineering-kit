# demo.json for the internal review

Change words, never `facts`. The team wants to know what is different and how it works.

| Field | Holds |
| --- | --- |
| `title` | what is different now, at most 10 words: "Dubbele klanten verdwijnen", not "Dedup dim_klant" |
| `now`, `later` | what was seen before and what is seen now, at most 20 words each |
| `show` | what you open, in order, 2 to 6 steps: `kind` item (the pipeline, the table), run (how it ended), build, repo (where it is), page (a report, the website: `url`); `item`: a name in the workspace (`dpek demo items`). `point`: what you point at |
| `how`, `choice`, `watch` | how it works in one or two sentences, the choice made and why, what to mind |
| `question` | one question the team can answer now |
| `users` | false: only the team notices it |

`numbers`: `{ "value": "1204", "source": "<query or run>" }` for a number that is not in the story; measured, never estimated.
