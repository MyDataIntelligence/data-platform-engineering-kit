# Give a workshop as a training: slides, run sheet, invitation

"Maak de dia's voor de workshop", "ik geef deze workshop als training", "draaiboek": `dpek workshop session --series
<slug> --start 09:30`. `dpek workshop list` has the slug. The series is on the wiki but not in that list: take it over
first (`dpek workshop series --title "<series>" --page <its page>`, each lesson with `--page`, then `dpek workshop
pull`), never write the slides by hand. The command reads the wiki; it publishes and commits nothing.

1. The lessons are live first: the slides take their text, pictures and links from the wiki (`--draft`: from the work
   folders).
2. The first run makes `session.json`. Slides hold keywords in the right order, never a sentence: at most 6 words a
   line, no full stop, no "je" or "wij", no slogan ("CSV → tabel", "schema.yml invullen", "PR openen"). The sentences of
   the wiki go to the notes by themselves; `answer` and `say` are notes too. No number that is not on the page.
3. The wiki is the workshop; the slides only present it and point the way, so nothing is on a slide that is not on the
   wiki. The same command again makes the PowerPoint (title, programme, structure of the workshop, way of working,
   then three slides a lesson: key concepts, assignment, discussion), the run sheet and the invitation.
4. What each slide of a lesson is read from: the key concepts are the ones the page explains where they are needed
   (a tooltip that starts with "Een seed is een ..."; at most five), the assignment is its assignments with their last screenshot, the discussion is
   your question with the extra exercise and the download. A lesson that explains no concept has no concept slide.
5. The team's own style: team.yaml `workshop.slides` or `--template <file>` names their PowerPoint (widescreen). The
   user has one and it is not set: ask for the file, never imitate a house style.
6. Look at every slide, fix each `!` line, and give the user the three files. The answers are in the notes and the run
   sheet: never put those on the wiki, and never send the invitation yourself.

The times of the run sheet come from the small line on top of each lesson ("... · Les 2 van 4 · 25 min"); a lesson
without a time stops the command.
