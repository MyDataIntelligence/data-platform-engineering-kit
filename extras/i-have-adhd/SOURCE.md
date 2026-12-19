# i-have-adhd (third party, MIT)

Copied from https://github.com/ayghri/i-have-adhd at commit 08ef2113990e2578f5f3097763211f0d53dc0f87 (version 0.4.1), with its LICENSE.
Two places of `skills/i-have-adhd/SKILL.md` are changed, because the ruleset comes after the dpek agent text in every chat
and said the opposite: rule 5 no longer tells the model to use its task or plan tool (the agent: a to-do list only when
asked), and rules 4 and 5 no longer end with a question to the reader (the agent: done is plain facts, no question).
`dpek skills install` puts these files for opencode where the upstream clone install puts them:
`<opencode config>/vendor/i-have-adhd/`, a loader in the plugin folder, and the always-on flag
`.i-have-adhd-always`. Off for one person: `"iHaveAdhd": false` in `<config home>/settings.json`, then
`dpek skills install`. Update: copy the four files again from a newer commit, make those two changes again and change the commit above.
