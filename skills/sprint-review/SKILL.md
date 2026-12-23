---
name: sprint-review
description: "Shows finished stories to users, as a PowerPoint without technology. Use when users see finished work: 'maak de sprint review', '/sprint-review'."
---
# Sprint review: show finished stories to users

## When
Users or stakeholders see what is finished: what is different for them and what it means, without technology. The result is a PowerPoint. For the team (live in Fabric, how it works) it is the `interne-review` skill. Not said which: "gebruikers", "stakeholders", "sprint review" is this one. Unclear: ask that one thing.

## Steps
When the user names an output file, copy the generated deck to that path and verify it. Resolve relative paths in the current repository.

1. `dpek demo start --story 123` (`123,124`), or `--sprint current` (its finished stories). Merged work: `--env DEV|ACC` or `--workspace <name>`. The answer names `demo.json` and what could not be found.
2. Fill in `demo.json`: [the fields](references/fields.md). Write what the user sees and gains, never how it is built. Run `start` again later: new facts, your words stay.
3. One to three real screenshots a story, of what users recognise: `dpek demo shots --id <slug>` names per step the link, what to capture and the file. Open each in the browser the user is signed in with (OpenCode Browse, else the client's own browser tools; never sign in yourself), wait until it is loaded, capture that part. Then `dpek demo mark --id <slug> --shot 123-1 --mask x,y,w,h --box x,y,w,h --crop x,y,w,h`: names covered, one frame round what counts. Look at every image. Never a drawn or generated picture. No browser: give the user the list and ask for the images.
4. `dpek demo check --id <slug> --for slides`, fix each ✗.
5. `dpek demo slides --id <slug>` makes the PowerPoint: now and later, a slide per screenshot, what it means for you. Look at every slide. The team's own template and the rules of a slide: the `powerpoint` skill.

After it: a question or decision from the review: offer to put it on the story (`dpek workitem comment --id 123`), write only after a yes. A colleague must work differently from now on: offer a lesson, `dpek workshop start --pr <N> --title "<what they do>"`.

## What the CLI fills
The stories, their criteria, pull requests and what they changed; the slides with their text, screenshots and links; the story and the pull requests in the notes. Do not ask for them.

## If it fails
The check names each word or number it refuses. Not signed in: `dpek doctor`. A fact the CLI lacks is unknown: say so; when users have it is asked, never guessed.

Rules: it only reads Azure DevOps and Fabric, and writes on this PC; never send the slides yourself.
