---
mode: agent
description: "Finish a story: clean up and close"
---
Run `dpek story finish --id <story id> --dry-run`, then `dpek story finish --id <story id>` (add `--repos a,b` for several repositories). PR not merged yet: `dpek pr checks` says what blocks it; merge only on request (`dpek pr complete --pr <n> --auto --squash`). Report per repository what was removed and kept, and the state; a kept branch keeps its reason: never force or delete by hand. No questions; details: the `story` skill.
Input: ${input:args:story id}
