#!/usr/bin/env bash
# Pin the source for each variant, including the serial version that did not ship.
set -euo pipefail
umask 077
if [[ $# != 1 || -z "$1" ]]; then
  echo "Choose a new directory outside the checkout." >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel)
here=$(cd "$(dirname "$0")" && pwd -P)
base=7d577573b899189046de63583ae6ef964ebb1da8
git -C "$root" cat-file -e "$base^{commit}"
out=$(realpath -m -- "$1")
if [[ "$out/" == "$root/"* ]]; then
  echo "Choose a directory outside the checkout." >&2
  exit 2
fi
mkdir -- "$out"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL
mkdir "$out/tmp"
export TMPDIR="$out/tmp"
for version in A B C; do
  dir="$out/$version"
  mkdir "$dir"
  git -C "$root" archive "$base" | tar -xf - -C "$dir"
  git -C "$dir" init -q -b main
  expected=361220ab7e8a0eb97c6f4a75a70015e101bb28e4
  if [[ "$version" != A ]]; then
    git -C "$dir" apply --unidiff-zero --whitespace=error-all "$here/serial.patch"
    expected=e76afa94f605f36b82fc492a3e7d371dbf62cdd5
  fi
  if [[ "$version" == C ]]; then
    git -C "$dir" apply --unidiff-zero --whitespace=error-all "$here/parallel.patch"
    expected=f0dd1693a89fec45968ba258fad4bcd10ff60e3f
  fi
  git -C "$dir" add -f -- cli/src
  test "$(git -C "$dir" write-tree --prefix=cli/src/)" = "$expected"
  for group in proof detail; do
    cp "$here/$group.fixture.ts" "$dir/cli/test/compare-$group.test.ts"
  done
  (cd "$dir/cli" && npm ci --ignore-scripts --no-audit --no-fund)
done
export SIDE=candidate
for order in ABC ACB BAC BCA CAB CBA; do
  for i in 0 1 2; do
    export ARM="${order:$i:1}"
    export RECORD="$out/$order-$ARM.jsonl"
    echo "Running $order, version $ARM"
    (cd "$out/$ARM/cli" && node node_modules/vitest/vitest.mjs run test/compare-{proof,detail}.test.ts --minWorkers=1 --maxWorkers=1)
  done
done
python3 -IB "$here/results.py" "$out"
