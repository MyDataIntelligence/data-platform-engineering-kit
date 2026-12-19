---
mode: agent
description: Research whether something is possible (Fabric, Azure DevOps, ...)
---
Load the `research` skill and follow it exactly.
Your answer is `report.md`, written with your file-write tool (no template call, no shell redirect), every section filled, including "Waar hoort het: Fabric, DevOps/CI-CD of beide?"; then `dpek research save --file report.md`.
Input: ${input:args:the question: can this be done?}
