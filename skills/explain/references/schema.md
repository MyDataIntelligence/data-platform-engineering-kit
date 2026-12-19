# explanation.json (kind "change-explanation")

Required: `kind` "change-explanation", `oneSentence`, `before`, `after` (plain sentences), `diagram` { `before`, `after` } (Mermaid text), `designChoices` [{ `choice`, `alternatives` [{ `option`, `whyNot` }] }], `tellAColleague` (a list of at least 2 sentences), `hunkReasons` [{ `path`, `line` (0 if none), `reason` }].

Optional: `diagrams` [{ `title`, `kind` before-after|flow|architecture|lineage|sequence, `mermaid` }], `risks` [text], `quiz` [{ `question`, `options` (2-5), `answerIndex`, `explanation` }], `concepts` [{ `name`, `eli5`, `exampleFromThisChange` }], `gaps` [{ `mermaid` (with the gap drawn as `??`), `question`, `answer` }], `compute` [{ `columns` [names], `rows` (1-12, one value per column), `question`, `answer` }]. A hunk reason may also carry `before`, `how`, `withoutIt`, `pattern`, `whenToUse`, `watchOut`, `analogy`, `askYourself` { `question`, `answer` }, `findings` [{ `severity` blocker|major|minor|info, `text`, `suggestion` }], `purpose`, `relatesTo`, `effect`, `narration`.

Mermaid: start with `flowchart LR`, `flowchart TD`, `sequenceDiagram`, `erDiagram`, ...; short node labels; no code fences; at most 4000 characters; mark what changed with `:::changed`.

Pictures to make: before/after of the logic; a flow of the new path; architecture (who calls the changed code, from the facts' callers); dbt lineage (from the facts' dbt models: upstream, downstream, sources). `tryIt` is not used.

Learn by doing: add one `gaps` picture (the new step as `??`: the user names it before the answer shows) and, for a merge, dedup, filter or join, one `compute` block (a few input rows from the change's own columns and what comes out). Both from the facts only; Fabric notebooks: `dpek learn item <name>.Notebook` gives what it reads and writes.
