/** These adapters match complete tool invocations. The caller runs a fixed argument
 * vector from a clean checkout, never the text of the YAML command. */
export function qualityTool(inline: string) {
  const commands = inline.replace(/\\\r?\n[ \t]*/g, " ").split(/\r?\n/).map(s => s.trim().replace(/[ \t]+/g, " "));
  const end = commands.at(-1) ?? "";
  if (end.match(/^(?:COVERAGE_RCFILE="\$coverage_config" )?python -m pytest --disable-warnings -q --junitxml=test-results\/pytest-junit\.xml --cov --cov-report=xml:coverage\.xml --cov-report=term-missing$/) &&
    commands.slice(0, -1).every(s => /^(?:mkdir -p test-results|coverage_config="[^";]+"|cat > "\$coverage_config" <<'EOF'|\[run\]|relative_files = True|EOF)$/.test(s))) return "pytest";
  const pair = commands.slice(-2).join("\n");
  if (/^python -m ruff check (\$ruff_files|@ruffFiles)\npython -m ruff format --check \1$/.test(pair) &&
    commands.slice(0, -2).every(ruffSetup)) return "ruff";
}

// Recognise only the diagnostics and file selection used by the local adapter.
// An earlier executable in the same shell task must not be reported as checked.
function ruffSetup(s: string) {
  if (!s || s.startsWith("#")) return true;
  if (/^(?:echo|Write-Host) (?:"[^"]*"|'[^']*')$/.test(s)) return true;
  if (s === 'if [ -z "$ruff_files" ]; then') return true;
  if (/[;&`]/.test(s)) return false;
  if (["set -e", "python -m ruff --version", "exit 0", "fi", "}", ")", "Where-Object {"].includes(s)) return true;
  return /^ruff_files=['"]\$\(changedPythonFiles\)['"]$/.test(s) ||
    /^\$(?:changedFiles|ruffFiles) = @\($/i.test(s) ||
    /^\$targetBranch = (?:\$env:\w+|"refs\/heads\/[\w/-]+"|\$targetBranch -replace "[^"]+", "")$/i.test(s) ||
    /^if \((?:\[string\]::IsNullOrEmpty\(\$targetBranch\)|-not \$ruffFiles -or \$ruffFiles\.Count -eq 0)\) \{$/i.test(s) ||
    /^git diff --name-only --diff-filter=d origin\/\$targetBranch\.\.\.HEAD \|$/i.test(s) ||
    /^\$(?:changedFiles|ruffFiles) \| (?:Where-Object \{|ForEach-Object \{ Write-Host "[^"]+" \})$/i.test(s) ||
    /^\$_ -(?:notmatch|match|eq) '[^']+'(?: -(?:and|or))?$/.test(s);
}

/** Only reproduce a known PowerShell selection. Comments, messages and the
 * selections of other jobs cannot affect the file list for this invocation. */
export function ruffSelection(inline: string, all: string[]) {
  const filters = inline.split(/\r?\n/).map(s => s.trim().replace(/[ \t]+/g, " ")).filter(s => s.startsWith("$_ "));
  if (!filters.length) return all.slice();
  const folders = /^\$_ -match '\^\(([\w|-]+)\)\/' -or$/.exec(filters[0]);
  const single = /^\$_ -eq '([\w.-]+)'$/.exec(filters[1]);
  if (!folders || !single || filters.length !== 4 ||
    filters[2] !== String.raw`$_ -match '\.pyi?$' -and` ||
    filters[3] !== String.raw`$_ -notmatch '^notebooks/.+\.Notebook/notebook-content\.py$'`) return;
  const allowed = new Set(folders[1].toLowerCase().split("|"));
  return all.filter(f => (allowed.has(f.split("/")[0].toLowerCase()) || single[1].toLowerCase() === f.toLowerCase()) &&
    !/^notebooks\/.+\.Notebook\/notebook-content\.py$/i.test(f));
}

export function installs(inline: string) {
  let project: "base" | "dbt" | "docs" | undefined;
  let requirements: string | undefined;
  let upgradePip = false;
  const packages: string[] = [];
  const commands = inline.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (let i = 0; i < commands.length; i++) {
    const line = commands[i];
    if (line === "python --version") continue;
    // Some CI jobs have an explicit presence check before pip -r. The caller
    // verifies the same file within the consumer checkout.
    const guard = /^if \[ ! -f '([\w./-]+\.txt)' \]; then$/.exec(line);
    if (guard && /^echo "[^"]+"$/.test(commands[i + 1]) && commands[i + 2] === "exit 1" &&
      commands[i + 3] === "fi" && commands[i + 4] === `python -m pip install -r '${guard[1]}'`) {
      i += 3;
      continue;
    }
    const match = /^python -m pip install (.+)$/.exec(line);
    if (!match) return;
    const args = match[1];
    if (args === "--upgrade pip") { upgradePip = true; continue; }
    const file = /^-r (["']?)([\w./-]+\.txt)\1$/.exec(args);
    if (file && !requirements) { requirements = file[2]; continue; }
    const local = /^(?:-e )?(["']?)\.(?:\[(dbt|docs)\])?\1$/.exec(args);
    if (local && !project) { project = local[2] === "dbt" || local[2] === "docs" ? local[2] : "base"; continue; }
    for (const token of args.split(/\s+/)) {
      const known = /^(["']?)((?:ruff|pytest(?:-cov)?|GitPython)(?:~=|==|>=)\d+(?:\.\d+)*)\1$/i.exec(token);
      if (!known) return;
      packages.push(known[2]);
    }
  }
  if (project || requirements || packages.length || upgradePip) return { project, requirements, packages, upgradePip };
}

/** Match only the supported control flow. Ignore comments and plain messages,
 * never commands or substitutions. Shell text is never sent to a shell. */
export function gateScript(inline: string) {
  const lines = inline.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith("#") &&
    !/^echo "(?!.*(?:##vso\[|\$\())[^"`]*"$/.test(s));
  if (lines.length === 1 && /^echo "##vso\[task\.logissue type=warning\]runSonarCloud=true requires runPytest=true[^"`$]*"$/.test(lines[0]))
    return "sonar";
  if (lines.length === 6 && /^dbt_directory="\$\(Build\.SourcesDirectory\)\/\$\(Build\.Repository\.Name\)\/dbt"$/.test(lines[0]) &&
    lines[1] === 'if [ -d "$dbt_directory" ]; then' && lines[3] === "else" && lines[5] === "fi" &&
    [true, false].every((v, i) => lines[2 + 2 * i] === `echo "##vso[task.setvariable variable=HAS_DBT_PROJECTS]${v}"`))
    return "dbt";
  if (lines.some(s => s.includes("git diff --name-only"))) {
    const kinds = lines.map(s => {
      if (/^TARGET_BRANCH="\$\{SYSTEM_PULLREQUEST_TARGETBRANCH#refs\/heads\/\}"$/.test(s)) return "target";
      if (s === 'if [ -z "$TARGET_BRANCH" ]; then') return "if";
      if (/^TARGET_BRANCH="[\w/-]+"$/.test(s)) return "fallback";
      if (/^CHANGED_FILES=\$\(git diff --name-only origin\/\$TARGET_BRANCH\.\.\.HEAD\)$/.test(s)) return "diff";
      if (/^if echo "\$CHANGED_FILES" \| grep -Ei '\^\([\w|-]+\)\/\|\^[\w.\\-]+\$'$/.test(s)) return "match";
      return /^echo "##vso\[task\.setvariable variable=runValidation;isOutput=true\](true|false)"$/.exec(s)?.[1] ??
        (["fi", "then", "else"].includes(s) ? s : "?");
    });
    if (kinds.join(" ") === "target if fallback fi diff match then true else false fi") return "changes";
    return;
  }
  if (lines[0] === "set -euo pipefail") lines.shift();
  if (lines.shift() !== 'SRC="$(System.PullRequest.SourceBranch)"' ||
      lines.shift() !== 'TRG="$(System.PullRequest.TargetBranch)"' || lines.pop() !== "exit 1") return;
  if (/^echo "##vso\[task\.logissue type=error\][^"`$]*"$/.test(lines.at(-1) ?? "")) lines.pop();
  let feature = false;
  for (let i = 0; i < lines.length; i += 3) {
    if (lines[i + 1] !== "exit 0" || lines[i + 2] !== "fi") return;
    const clause = lines[i].replace(/\[\[ "\$SRC" == refs\/heads\/([\w/-]+\*?) \]\]/g, "$1")
      .replace(/\[\[ "\$TRG" == refs\/heads\/([\w/-]+) \]\]/g, "$1");
    if (clause === "if feature/* && staging; then") feature = true;
    else if (!/^if (?:main|staging|hotfix\/\*|\{ release \|\| release\/\*; \}) && (?:main|staging); then$/.test(clause)) return;
  }
  if (feature) return "policy";
}
