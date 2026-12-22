# Wishes: dpek learns how you want it

You see something and say how it should be. It works that way at once on your PC, and what is good for everyone ends up in dpek itself.

```
you say it -> asked: for whom? -> built in on your PC -> the team's list -> you choose -> one file -> into dpek -> the local version goes
```

## For whom

| Choice | What happens |
| --- | --- |
| Alleen nu | only this result |
| Voortaan bij mij | kept as your wish and built in on your PC |
| In de kit, voor iedereen | the same, and on the team's list |

Say it with `/wens <what should be different>`, or switch developer mode on (`dpek wish mode on`, off by default): then a remark while you work gets this
question by itself. It is one personal rule in the instruction files of opencode, Codex and Claude Code on this PC; colleagues do not get it.

## Built in at once

`dpek wish build <n>` adds to dpek on this PC, in every client that has its skills:

- `--skill <name> --text "..."`: a short instruction at the end of that skill, which wins over the text above it.
- `--command <name> --description "..." --text-file f`: a slash command of your own.

A new chat has it. An update of dpek keeps it, because it is written together with the skills. `--undo` takes it out. `dpek wish list` shows what works here.
A general rule for every agent, dpek or not: `dpek wish add --rule` (it becomes one of `dpek prefs`).

## The team's list

`dpek wish share` puts your wishes for the kit on one wiki page (team.yaml `wishes.wikiPage`, default `/Wensen voor dpek`), a line per person. A new
wish about the same part as another is asked about first: `--with <number>` joins it, `--separate` does not. `dpek wish team` lists them, what most people
ask for first. The wiki is written only after your yes (`--confirmed`). What colleagues wish is never built in on your PC by itself.

## Into dpek for good

1. `dpek wish export` (yours) or `dpek wish export --team --pick 1,3` (the team's): one markdown file with the words, now and wanted, what works
   already locally, and how to work through it. `--since day|week`, `--new`, `--about demo`, `--mine`.
2. Give it to whoever maintains dpek, or to an agent in its repository.
3. `dpek wish done 3 --result 1.0.7`, or for the team `dpek wish done 1,3 --team --result 1.0.7`. The local version goes; a colleague's goes with
   their next `dpek wish team`.

Below your own wishes the file lists what this PC saw by itself: a correction given in several chats, an error that keeps coming back, a remark you repeat.
These are proposals: nothing of it is built without your yes.

## Limits

- Built in at once: what an agent does (skills, commands). A change of the `dpek` program, such as how a PowerPoint is drawn, waits for a new version.
- An addition is an instruction, not a guard: an agent can miss it. At most 800 characters each and 2400 per skill, since every chat reads them.
- GitHub Copilot gets the additions, not developer mode: use `/wens` there.
- A skill file you edited by hand is left alone; `build` says so.
- Secrets, e-mail addresses and your home folder are taken out of the file and the page, and the team's file has no names of people. Names of a project or
  customer are not recognised: read it before you pass it on, dpek's repository is public.
