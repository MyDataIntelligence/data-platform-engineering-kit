#!/bin/sh
# dpek installer for macOS and Linux. Re-running it updates.
#   from a checkout (the repository is private):
#   sh install.sh [--next] [--uninstall] [--dry-run]
# Through a pipe use the environment variables DPEK_NEXT=1, DPEK_UNINSTALL=1, DPEK_DRY_RUN=1, DPEK_PACKAGE=<name>.
PACKAGE="${DPEK_PACKAGE:-data-platform-engineering-kit}"
TAG=latest
UNINSTALL=${DPEK_UNINSTALL:-0}
DRY=${DPEK_DRY_RUN:-0}
[ "${DPEK_NEXT:-0}" = 1 ] && TAG=next
for a in "$@"; do
  case "$a" in
    --next) TAG=next ;;
    --uninstall) UNINSTALL=1 ;;
    --dry-run|-n) DRY=1 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

step() { # step <text> <command...>
  text=$1; shift
  if [ "$DRY" = 1 ]; then echo "PLAN: $text"; return 0; fi
  echo "==> $text"
  "$@"
}

if [ "$UNINSTALL" = 1 ]; then
  step "dpek skills uninstall" dpek skills uninstall
  step "npm rm -g $PACKAGE" npm rm -g "$PACKAGE"
  [ "$DRY" = 1 ] || echo "dpek is removed. Your team repositories are untouched."
  exit 0
fi

# 1. Node 22 or newer. Never installed silently.
if [ "$DRY" = 1 ]; then
  echo "PLAN: check that Node 22 or newer is installed"
else
  found=$(node -v 2>/dev/null)
  major=$(echo "$found" | sed 's/^v//; s/\..*//')
  if [ -z "$major" ] || [ "$major" -lt 22 ] 2>/dev/null; then
    if [ -n "$found" ]; then echo "Node $found was found; dpek needs Node 22 or newer."; else echo "Node was not found; dpek needs Node 22 or newer."; fi
    echo "Install Node 22 or newer yourself, then run this installer again:"
    echo "    brew install node        (macOS)"
    echo "    or see https://nodejs.org (Linux: your package manager or nvm)"
    echo "Nothing was installed."
    exit 1
  fi
fi

# 2. The CLI (npm uses the registry from your .npmrc, so a team feed works too).
step "npm i -g $PACKAGE@$TAG" npm i -g "$PACKAGE@$TAG" || { echo "npm install failed; check your .npmrc (registry and sign-in), or use sudo / a user prefix if it is a permissions error" >&2; exit 1; }

# 3. Skills and slash commands for opencode, Codex and Copilot.
step "dpek skills install --global --client all" dpek skills install --global --client all || { echo "dpek was not installed completely: dpek skills install failed (see above)" >&2; exit 1; }

# 3b. SonarSource's tools in the agent clients: the SonarQube CLI, the sign-in (a browser step), the agent plugin and its
#     hooks per client on this PC. A step that cannot run says what to run later; the install goes on either way.
step "dpek sonar setup" dpek sonar setup || echo "dpek sonar setup did not finish (see above): run it again later"

# 4. Check, and the speed advice (only shown; dpek speed fix changes it when you want).
if [ "$DRY" = 1 ]; then
  echo "PLAN: dpek doctor"
  echo "PLAN: dpek speed check (advice only)"
  exit 0
fi
speed=$(dpek speed check 2>&1)
case "$speed" in *"unknown command 'speed'"*) ;; *) echo "==> dpek speed check (advice only)"; echo "$speed" ;; esac
echo "==> dpek doctor"
doctor=$(dpek doctor)
echo "$doctor"
echo
echo "Next steps:"
n=1
if echo "$doctor" | grep -q '^FIX *auth'; then echo "  $n. Sign in: az login   (or set DPEK_ADO_PAT)"; n=$((n+1)); fi
echo "  $n. In your team repository run: dpek doctor   (a team without a team.yaml yet: one person runs dpek team setup, then dpek init)"; n=$((n+1))
echo "  $n. Try it in your coding agent: /pr"