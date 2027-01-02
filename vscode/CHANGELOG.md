# Changelog

## 1.2.0

- Preview and follow feature deployments in the status bar, DPEK panel and Command Palette with DPEK CLI 1.8.0. Right-click a file or folder in Explorer to inspect its impact on the full deployment.
- Inspect the selected pipeline YAML and template revisions. Choose a different YAML for one local preview or validation, or confirm an Azure DevOps run of a matching pipeline at the pushed revision.
- Run local CI checks and see the target branch and remaining online checks separately from the local result.
- Review Azure pipeline improvements on any branch from a YAML file or the Command Palette. Inspect the affected line, suggested change, verification steps and Microsoft Learn reference.
- Inspect pipeline branches and commits, test a repository branch once, preview published YAML or confirm a single ref edit. Recorded runs distinguish the selected revision from the revision reported by Azure DevOps.
- The branch picker suggests the current Git branch first when its full name is available and explains when it is missing. A suggestion never changes a saved ref.
- Review a local pipeline on first use or after a change. Inspect its inputs, steps and warnings before saving a separate approval on this PC. Starting a run is a separate choice.
- Choose local or online deployment before a supported DPEK push, or cancel the operation. Review the workspace and snapshot before a separate deployment.
- Inspect step sources, masked logs for a single step or the full run, and mapped errors in Problems. Choose a diagnosis or a local fix and validation, then review the masked draft in your configured chat.

## 1.1.1

- Mijn kennis shows linked solutions, notes and errors together with DPEK CLI 1.7.0. Save a private cause, change and retest directly from the selected error.

## 1.0.0

- Data Platform Engineering Kit for VS Code: the extension `FerronHooi.data-platform-engineering-kit`, a thin status bar and panel over the `dpek` CLI. It is the aihub extension 3.15.0 (`FerronHooi.ai-context-hub`) under its new name; commands and settings start with `dpek.`. It needs the dpek CLI 1.0.0 or newer.
- Coming from the aihub extension: `dpek legacy remove --yes` uninstalls it; settings under `aihub.*` and `aiContextHub.*` are not taken over. Its history is in the repository MyDataIntelligence/aihub (`vscode/CHANGELOG.md`).
