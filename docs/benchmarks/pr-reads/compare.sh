#!/usr/bin/env bash
# Run the two versions in a new directory outside the checkout.
set -euo pipefail
umask 077
if [[ $# != 1 || -z "$1" ]]; then
  echo "Give the name of a new output directory." >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel)
here="$root/docs/benchmarks/pr-reads"
base=3d055592c3ebeff68ecd875a41b04c23c1e10a03
lib=b7d02ae32975efcd8ce865b7fa49224f9b65ad69
mkdir -- "$1"
out=$(cd "$1" && pwd -P)
for version in original updated; do
  dir="$out/$version"
  mkdir "$dir"
  git -C "$root" archive "$base" | tar -xf - -C "$dir"
  if [[ "$version" = updated ]]; then
    git -C "$root" archive "$lib" comments.ts prChanges.ts prRef.ts review.ts | tar -xf - -C "$dir/cli/src/lib"
  fi
  cp "$here/read.fixture.ts" "$dir/cli/test/read-pair.test.ts"
  (cd "$dir/cli" && npm ci --ignore-scripts --no-audit --no-fund)
done
for pair in 1:original 1:updated 2:updated 2:original; do
  version=${pair#*:}
  export RECORD="$out/$version-${pair%:*}.jsonl"
  (cd "$out/$version/cli" && node node_modules/vitest/vitest.mjs run test/read-pair.test.ts --minWorkers=1 --maxWorkers=1)
done
python3 -IB "$here/summary.py" "$out"
