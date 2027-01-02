#!/usr/bin/env bash
# Independent comparison using the release test utilities and both recorded source trees.
set -euo pipefail
umask 077
if [[ $# != 1 || -z "$1" ]]; then
  echo "Give a new output directory outside the checkout." >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel)
here=$(cd "$(dirname "$0")" && pwd -P)
base=5ea1a55b3ac2a4eccf9067dbb8057f8827b1aba8
candidate=361220ab7e8a0eb97c6f4a75a70015e101bb28e4
git -C "$root" cat-file -e "$base^{commit}"
git -C "$root" cat-file -e "$candidate^{tree}"
out=$(realpath -m -- "$1")
if [[ "$out/" == "$root/"* ]]; then
  echo "Choose a directory outside the checkout." >&2
  exit 2
fi
mkdir -- "$out"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 DPEK_PARALLEL=15
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL
mkdir "$out/tmp"
export TMPDIR="$out/tmp"
cases=(review pipeline status proof wait detail source parameters)
for version in base candidate; do
  dir="$out/$version"
  mkdir "$dir"
  git -C "$root" archive "$base" | tar --exclude=cli/src -xf - -C "$dir"
  src="$base:cli/src"
  if [[ "$version" = candidate ]]; then src=$candidate; fi
  mkdir "$dir/cli/src"
  git -C "$root" archive "$src" | tar -xf - -C "$dir/cli/src"
  git -C "$dir" init -q -b main
  cp "$here/measure.ts" "$dir/cli/test/measure.ts"
  for group in "${cases[@]}"; do
    cp "$here/$group.fixture.ts" "$dir/cli/test/compare-$group.test.ts"
  done
  (cd "$dir/cli" && npm ci --ignore-scripts --no-audit --no-fund)
done
for group in "${cases[@]}"; do
  for pair in 1:base 1:candidate 2:candidate 2:base; do
    export SIDE="${pair#*:}"
    export RECORD="$out/$group-${pair%:*}-$SIDE.jsonl"
    echo "Running $group, order ${pair%:*}, $SIDE"
    (cd "$out/$SIDE/cli" && node node_modules/vitest/vitest.mjs run "test/compare-$group.test.ts" --minWorkers=1 --maxWorkers=1)
  done
done
python3 -IB "$here/summary.py" "$out"
