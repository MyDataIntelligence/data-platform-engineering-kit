---
mode: agent
description: Refine a story
---
Load the `story` skill and follow it exactly.
"vragen", "met vragen", "stel vragen" or "interactief" in the input: refine with questions (references/vragen.md), round 0 first: `dpek story refine-facts --id <story id> --json`. "direct": no questions. Otherwise the full proposal and one yes.
Input: ${input:args:story id}
