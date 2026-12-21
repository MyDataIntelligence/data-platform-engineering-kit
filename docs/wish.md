# Wishes: dpek gets better from what you say

You see something and say "voortaan anders". `dpek wish` keeps it, gives it back as one file, and knows when it is in.

| You want | Use |
| --- | --- |
| how agents work for you, now and on this PC | `dpek prefs` |
| dpek itself, or what it makes, different for everyone | `dpek wish` |
| both | `dpek wish add --rule`: a rule now, gone when dpek does it |

## How it goes

1. **Say it.** `/wens de dia's met grotere letters`, or with developer mode on just say it: the agent runs `dpek wish add` with your words,
   what dpek did and what you want to see, names the number and goes on. The same wish again is counted, not kept twice.
2. **Ask for it back.** `/wens` without text, or `dpek wish export`: one markdown file, in `<config home>/wishes` or `--out`. Per part of
   dpek, said most often first. `--since day`, `--since week`, `--new` (not handed over yet), `--about demo`.
3. **Hand it over.** The file says how to work through it: in dpek's repository, look whether it exists, the smallest change with a
   check that fails without it, ask when two wishes contradict, end with a table of what was done and what was not.
4. **Close it.** `dpek wish done 3,4 --result 1.0.7`; `dpek wish drop 5` when you no longer want it. The temporary rule goes too.

## When something changes, and when not

| You say | What happens |
| --- | --- |
| "maak deze titel korter" | only this result; nothing is kept |
| "dit wil ik in dpek anders" | a wish; nothing changes yet |
| "voortaan", "altijd", "standaard" | a wish, and a rule for your agents from the next chat on |
| "geef mijn opmerkingen terug" | the file |
| "voer dit door in de kit" | the wishes are built in dpek's repository, up to a draft pull request |

Noting goes by itself, changing dpek never does. Merging and releasing stay yours, because a release reaches every colleague.

## Developer mode

`dpek wish mode on --kit <folder of dpek's repository>` (off by default) teaches your agents the table above. It is one personal rule in the
instruction files of opencode, Codex and Claude Code on this PC, so colleagues with the same kit do not get it. It holds from the next
chat on. Without `--kit` the last row gives you the file instead.

## What dpek sees by itself

Below your wishes the file lists what this PC recorded: a correction you gave in several chats (`dpek prefs`), an error that keeps coming
back and a remark you repeat (`dpek insights improve`). These are proposals: nothing of it is built without your yes.

## Limits

- An agent decides whether a remark is a wish; `dpek wish list` shows what it kept, `dpek wish drop` takes one out.
- GitHub Copilot reads no global file that dpek writes: use `/wens` there.
- Everything stays on this PC. Secrets, e-mail addresses and your home folder are taken out of the file; names of a team, project or
  customer are not: read it before you pass it on, above all because dpek's repository is public.
