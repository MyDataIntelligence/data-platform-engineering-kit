---
name: interne-review
description: "Shows finished stories to the team, live in Fabric. Use when the team reviews finished work: 'interne review', 'teamreview', '/demo', '/interne-review'."
---
# Interne review: show finished stories to the team

## When
The team looks at what is finished: live in Fabric, links in order, what it does first and then how it works. For users (no technology, a PowerPoint) it is the `sprint-review` skill. Not said which: "team", "intern", "laten zien in Fabric" is this one; "gebruikers", "stakeholders", "sprint review" is the other. Unclear: ask that one thing.

## Steps
1. `dpek demo start --story 123` (`123,124`), or `--sprint current` (its finished stories). The links go to the workspace of the feature branch; merged work: `--env DEV|ACC` or `--workspace <name>`. The answer names `demo.json`, the changed Fabric items with their links, the changed tables, and what could not be found.
2. Fill in `demo.json`: [the fields](references/fields.md). Take out each step of `show` that tells the team nothing, and add what is missing: the report or website that changed. Run `start` again later: new facts, your words stay.
3. A real screenshot per step, for when a link does not open: `dpek demo shots --id <slug>` names per step the link, what to capture and the file. Open each in the browser the user is signed in with (OpenCode Browse, else the client's own browser tools; never sign in yourself), wait until it is loaded, capture that part. Then `dpek demo mark --id <slug> --shot 123-1 --mask x,y,w,h --box x,y,w,h --crop x,y,w,h`: names covered, one frame round what counts. Look at every image. Never a drawn or generated picture, never one image for two steps. No browser: give the user the list and ask for the images.
4. `dpek demo check --id <slug> --for live`, fix each ✗.
5. `dpek demo live --id <slug>`: show its text with the links as it is, and name the page. A link marked as not tried: ask the user to click it before the meeting.

After it: a question or decision from the review: offer to put it on the story (`dpek workitem comment --id 123`), write only after a yes.

## What the CLI fills
The stories, their criteria, pull requests and the Fabric items they changed; the links; the steps to show; the page with a button per step. Do not ask for them.

## If it fails
No workspace: the links are missing, say so, or `--workspace <name>`. Not signed in: `dpek doctor`. A fact the CLI lacks is unknown: say so.

Rules: it only reads Azure DevOps and Fabric, and writes on this PC. Done is done: end with the result, never with a question.
