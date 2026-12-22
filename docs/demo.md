# Show finished work

Finished stories are shown to two audiences, each with a skill of its own: the team (`/interne-review`, or `/demo`: the
`interne-review` skill) and users (`/sprint-review`: the `sprint-review` skill). The facts are read once, by `dpek demo`;
there are two results. The rules of the PowerPoint itself are in the `powerpoint` skill (`/powerpoint`, `/presentatie`).

| | Sprint review | Team review |
| --- | --- | --- |
| For | users | the team |
| Command | `dpek demo slides` | `dpek demo live` |
| Form | a PowerPoint: the change, 1 to 3 screenshots, what it means | live in Fabric, with a page of links beside it |
| Answers | what does this mean for me? | what is different, and how does it work? |
| Technology | none, refused by the check | one thing to point at, the choice behind it |

## How it goes

1. `dpek demo start --story 123` or `--sprint current` reads the story, its criteria (as recorded on this PC), its pull requests in any
   repository of the organisation and the Fabric items they changed. It makes `<config home>/demos/<slug>/demo.json`; nothing goes
   into a repository, and nothing is written to Azure DevOps or Fabric. A sprint takes its finished stories (`--all`: every story).
2. The Fabric links go to `--workspace`, else to the workspace of `--env` (team.yaml `fabric.environments`), else to the one of the
   feature branch. Without a workspace the slides can still be made, and the answer says that the links are missing.
3. The steps to show are proposed from the facts: each changed Fabric item, the outcome of the last run, the build, the folder in the
   repository. The agent takes out what says nothing, adds the report or website that changed, and fills in the words.
4. Every step gets a real screenshot of its own. `dpek demo shots` names the link, what to capture and the file; the agent takes it in the
   browser you are signed in with, and `dpek demo mark` covers names, draws one frame and crops.
5. `dpek demo check --for slides|live` says what is missing or does not fit the audience.

## The slides

Now and later, a slide per screenshot (the pipeline, its outcome, the report or website; with a caption and the link "Openen in Fabric"), what it means for you (what it brings, what you do, when you have it). What only
the team notices, such as a pipeline change, is one line on the slide "Ook gedaan". The story and the pull requests are in the notes.
`workshop.slides` in team.yaml or `--template` names the team's own PowerPoint, as for a workshop session.

Refused: a technical word (`allowWords` lets one pass), a code name, a number that is not in the story and has no source under
`numbers`, a text that is too long, a missing screenshot, one image used for two steps, and "available" while a pull request is still open.

## The page

What you tell, a button per step that opens in its own tab (Fabric item, run, build, repository, website), what you point at there, how the last run ended, how it works, the choice, how many criteria
are proven, and the question for the team. The screenshot of a step is folded below it, for when it does not open. It is one HTML file on
this PC, without scripts; `dpek demo live` prints the same with links for the chat.

## Limits

- Fabric opens with the viewer's own rights: a link shows nothing to someone without access to the workspace.
- A link opens the item, not one table or cell in it. The form of the notebook link is verified; the others follow the same pattern
  and are marked "not tried".
- There is no link to one Fabric run: that step opens the item, and the page says how its last run ended.
- dpek takes no screenshot itself: the agent needs a browser with your sign-in. The check sees that an image is there and is not used
  twice, not what is on it.
- The check knows a list of technical words; it does not know whether a sentence is clear.
- dpek does not know when something is in production: the author says it under `live`.
