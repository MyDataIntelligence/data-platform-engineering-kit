# demo.json for the sprint review

Change words, never `facts`. Users want to know what is different for them, without technology.

| Field | Holds |
| --- | --- |
| `title` | what is different now, at most 10 words: "Dubbele klanten verdwijnen", not "Dedup dim_klant" |
| `now`, `later` | what the user saw and what they see now, at most 20 words each |
| `benefit` | what it brings, to the user ("Aantallen in je overzicht kloppen"), never "ik" from the story |
| `todo` | what they must do; "Niets" only when that is so (the user actions of the pull request) |
| `live` | when they have it; not known: ask. Merged is not the same as available in production |
| `slide`, `caption` | a step of `show` that is also a slide, 1 to 3: what users recognise (the report, the website, the pipeline as a picture of the flow, the green outcome), with what they see in it, without technology. Code, repository and build stay with the team |
| `noPicture` | why users have nothing to see; only when that is so |
| `users` | false: only the team notices it; one line on the slide "Ook gedaan" |

`allowWords`: a technical word these users do use. `numbers`: `{ "value": "1204", "source": "<query or run>" }` for a number that
is not in the story; measured, never estimated.

Refused by the check: a technical word (`allowWords` lets one pass), a code name, a number that is not in the story and has
no source under `numbers`, a text that is too long, a missing screenshot, one image used for two steps, and "available"
while a pull request is still open.
