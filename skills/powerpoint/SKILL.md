---
name: powerpoint
description: "Makes a PowerPoint with dpek: of finished stories or of a workshop. Use when slides are asked for: 'maak een presentatie', 'PowerPoint', '/presentatie', '/powerpoint'."
---
# PowerPoint: slides made by dpek

## When
The user asks for a presentation, slides or a PowerPoint. dpek makes two: finished stories for users (the sprint review), and a workshop series given as a training. The input or the chat says which; unclear: ask that one thing. Another subject: say that dpek has no slides for it.

## Steps
When the user names an output file, copy the generated deck to that path and verify it. Resolve relative paths in the current repository.

1. Which one:
   - Finished stories: `dpek demo slides --id <slug>` (`dpek demo list` has the slug). No `demo.json` yet, or not checked: the `sprint-review` skill prepares it first.
   - A workshop or training: `dpek workshop session --series <slug> --start 09:30` (`dpek workshop list` has the slug). The first run makes `session.json` to fill in, the next one the slides, the run sheet and the invitation; the `workshop` skill says how (its session reference).
2. The team's own style: team.yaml `workshop.slides` (a path in the repository) or `--template <file>` names a .pptx or .potx, widescreen. Its master, logo, fonts and colours are kept, its example slides left out. The user has one and it is not set: ask for the file, never imitate a house style.
3. A slide holds keywords, never a sentence: at most 6 words a line, no full stop. The sentences, the answers and what the presenter says are in the notes below the slide. No number that is not in the source (the story, the wiki page). For users: no technical word.
4. Look at every slide yourself, fix each `!` or ✗ line the command gives, and run it again. Then give the user the file.

## What the CLI fills
The slides with their text, real screenshots and links, the notes, the team's template; for a workshop also the times, the run sheet and the invitation. Never write a slide by hand.

## If it fails
The template is not there or not widescreen: the command says so; without one the slides get dpek's own look. A lesson that is not on the wiki yet: publish it first, or `--draft` to see the slides. Not signed in: `dpek doctor`.

Rules: making it publishes, commits and pushes nothing; never send the file or the invitation yourself.
