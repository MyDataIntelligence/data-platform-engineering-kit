# dpek installer for Windows. Re-running it updates.
#   from a checkout (the repository is private): a double-click on Install-dpek.cmd, or
#   .\install.ps1 [-Next] [-Uninstall] [-WhatIf]
# Without a parameter block on purpose: that keeps `Get-Content install.ps1 -Raw | iex` working. Through iex use the environment variables
# DPEK_NEXT=1, DPEK_UNINSTALL=1, DPEK_WHATIF=1 and DPEK_PACKAGE=<name> (for example @org/data-platform-engineering-kit from your own feed).
$flags = @($args | ForEach-Object { "$_".ToLowerInvariant() })
$Next = ($flags -contains '-next') -or ($env:DPEK_NEXT -eq '1')
$Uninstall = ($flags -contains '-uninstall') -or ($env:DPEK_UNINSTALL -eq '1')
$WhatIf = ($flags -contains '-whatif') -or ($env:DPEK_WHATIF -eq '1')
$Package = if ($env:DPEK_PACKAGE) { $env:DPEK_PACKAGE } else { 'data-platform-engineering-kit' }
$Tag = if ($Next) { 'next' } else { 'latest' }
# npm.cmd, not npm: under Windows' default execution policy `npm` is npm.ps1, which PowerShell refuses to run
$OnWindows = $env:OS -eq 'Windows_NT'
$Npm = if ($OnWindows) { 'npm.cmd' } else { 'npm' }
$Dpek = if ($OnWindows) { 'dpek.cmd' } else { 'dpek' }
# run with -File an exit code says it; through iex `exit` would close the user's window, so there it throws
$AsFile = [bool]$PSCommandPath

function Fail($text) {
    Write-Host "dpek was not installed completely: $text"
    if ($AsFile) { exit 1 } else { throw "dpek was not installed completely: $text" }
}

function Step($text, [scriptblock]$action, $failText) {
    if ($WhatIf) { Write-Host "PLAN: $text"; return }
    Write-Host "==> $text"
    $global:LASTEXITCODE = 0
    & $action
    if ($failText -and $LASTEXITCODE -ne 0) { Fail "$failText (exit $LASTEXITCODE)" }
}

if ($Uninstall) {
    Step 'dpek skills uninstall' { & $Dpek skills uninstall }
    Step "npm rm -g $Package" { & $Npm rm -g $Package }
    if (-not $WhatIf) { Write-Host 'dpek is removed. Your team repositories are untouched.' }
    return
}

# 1. Node 22 or newer. Never installed silently.
if ($WhatIf) {
    Write-Host 'PLAN: check that Node 22 or newer is installed'
} else {
    $nodeOk = $false
    $v = $null
    try {
        $v = (& node -v) -replace '^v', ''
        $nodeOk = [int]($v.Split('.')[0]) -ge 22
    } catch { }
    if (-not $nodeOk) {
        if ($v) { Write-Host "Node v$v was found; dpek needs Node 22 or newer." } else { Write-Host 'Node was not found; dpek needs Node 22 or newer.' }
        Write-Host 'Install Node 22 or newer yourself, then run this installer again:'
        Write-Host '    winget install OpenJS.NodeJS.LTS'
        Write-Host '(or download it from https://nodejs.org). Nothing was installed.'
        exit 1
    }
}

# 2. The CLI (npm uses the registry from your .npmrc, so a team feed works too).
Step "npm i -g $Package@$Tag" { & $Npm i -g "$Package@$Tag" } 'npm install failed; check your .npmrc (registry and sign-in)'

# The dpek command npm just wrote, by its path: its folder is not on the PATH yet after a fresh Node install or with an own prefix.
$PathNote = ''
if (-not $WhatIf -and $OnWindows) {
    $global:LASTEXITCODE = 0
    $prefix = "$(& $Npm prefix -g | Select-Object -First 1)".Trim()
    $shim = if ($prefix) { Join-Path $prefix 'dpek.cmd' } else { '' }
    if (-not $shim -or -not (Test-Path $shim)) { Fail "npm reported no error, but there is no dpek.cmd in '$prefix' (npm prefix -g); run '$Npm i -g $Package@$Tag' and read its output" }
    $Dpek = $shim
    if (-not (Get-Command dpek -ErrorAction SilentlyContinue)) {
        $PathNote = "$prefix is not on your PATH, so a new window does not find dpek. Add it once, then open a new window: [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';$prefix', 'User')"
    }
}

# 3. Skills and slash commands for opencode, Codex and Copilot.
Step 'dpek skills install --global --client all' { & $Dpek skills install --global --client all } 'dpek skills install failed (see above)'

# 3b. SonarSource's tools in the agent clients: the SonarQube CLI, the sign-in (a browser step), the agent plugin and its
#     hooks per client on this PC. A step that cannot run says what to run later; the install goes on either way.
Step 'dpek sonar setup' { & $Dpek sonar setup; $global:LASTEXITCODE = 0 }

# 4. Check.
$doctor = ''
Step 'dpek doctor' { $script:doctor = (& $Dpek doctor | Out-String); Write-Host $script:doctor } 'dpek doctor did not finish (see above)'

# 5. Speed advice only; nothing is changed without you (dpek speed fix).
Step 'dpek speed check (advice only)' {
    $speed = (& $Dpek speed check 2>&1 | Out-String)
    if ($speed -notmatch "unknown command 'speed'") { Write-Host $speed }
}

if (-not $WhatIf) {
    Write-Host ''
    Write-Host 'Next steps:'
    $n = 1
    if ($PathNote) { Write-Host "  $n. $PathNote"; $n++ }
    if ($doctor -match '(?m)^FIX\s+auth') { Write-Host "  $n. Sign in: az login   (or set DPEK_ADO_PAT)"; $n++ }
    Write-Host "  $n. In your team repository run: dpek doctor   (a team without a team.yaml yet: one person runs dpek team setup, then dpek init)"; $n++
    Write-Host "  $n. Try it in your coding agent: /pr"
}