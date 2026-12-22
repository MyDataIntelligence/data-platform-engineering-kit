# Show finished work (/demo)

Two audiences, one file with the facts. Users (the sprint review): PowerPoint, no technology, what does it mean for me.
The team (teamreview): live in Fabric, links in order, functional first and then how it works. Not said which: "sprint review",
"gebruikers", "stakeholders" is slides; "team", "intern", "laten zien in Fabric" is live. Unclear: ask that one thing.

## Steps

1. `dpek demo start --story 123` (`123,124`), or `--sprint current` (its finished stories). The links go to the workspace of the
   feature branch; merged work: `--env DEV|ACC` or `--workspace <name>`. The answer names `demo.json`, the changed Fabric items
   with their links, the changed tables, and what could not be found.
2. Fill in `demo.json` (below). Change words, never `facts`. Take out each step of `show` that tells this audience nothing, and add
   what is missing: the report or website that changed. Run `start` again later: new facts, your words stay.
3. Take the screenshots yourself, for real: `dpek demo shots --id <slug>` names per step the link, what to capture and the file. Open
   each in the browser the user is signed in with (OpenCode Browse: how is in the images part of the workshop reference;
   not there: the client's own browser tools; never sign in yourself), wait until it is loaded, capture that part. Then `dpek demo mark --id <slug> --shot 123-1
   --mask x,y,w,h --box x,y,w,h --crop x,y,w,h`: names covered, one frame round what counts. Look at every image. Never a drawn or
   generated picture, never one image for two steps. No browser: give the user the list and ask for the images.
4. `dpek demo check --id <slug> --for slides|live`, fix each ✗.
5. Users: `dpek demo slides --id <slug>`; look at every slide. Team: `dpek demo live --id <slug>`; show its text with the links
   as it is, and name the page. A link marked as not tried: ask the user to click it before the meeting.

## The fields

| Field | Holds |
| --- | --- |
| `title` | what is different now, at most 10 words: "Dubbele klanten verdwijnen", not "Dedup dim_klant" |
| `now`, `later` | what the user saw and what they see now, at most 20 words each |
| `benefit` | what it brings, to the user ("Aantallen in je overzicht kloppen"), never "ik" from the story |
| `todo` | what they must do; "Niets" only when that is so (the user actions of the pull request) |
| `live` | when they have it; not known: ask. Merged is not the same as available in production |
| `show` | what you open, in order, 2 to 6 steps: `kind` item (the pipeline, the table), run (how it ended), build, repo (where it is), page (a report, the website: `url`); `item`: a name in the workspace (`dpek demo items`). `point`: what you point at, for the team |
| `slide`, `caption` | a step that is also a slide for users, 1 to 3: what they recognise (the report, the website, the pipeline as a picture of the flow, the green outcome), with what they see in it, without technology. Code, repository and build stay with the team |
| `noPicture` | why users have nothing to see; only when that is so |
| `how`, `choice`, `watch` | for the team: how it works in one or two sentences, the choice made and why, what to mind |
| `question` | one question the team can answer now |
| `users` | false: only the team notices it; one line in the sprint review |

`allowWords`: a technical word these users do use. `numbers`: `{ "value": "1204", "source": "<query or run>" }` for a number that
is not in the story; measured, never estimated.

## After it

A question or decision from the review: offer to put it on the story (`dpek workitem comment --id 123`), write only after a yes. A colleague
must work differently from now on: offer a lesson, `dpek workshop start --pr <N> --title "<what they do>"`.
