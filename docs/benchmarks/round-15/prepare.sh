#!/usr/bin/env bash
# Build the registered experiment in a new directory. No model calls and no global install.
set -euo pipefail
umask 077
if [[ $# != 1 || -z "$1" ]]; then
  echo "Give the name of a new output directory." >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel)
base=e6f22abf7f0975cf5be9d1fd63cb343b234b2de3
proposal=ffe7c7a21ed6738a819fd6d1c2056e014cce26c4
tree=d7cd6f9488373041f3a12c62071372b9c26733f8
archive=022f75f477eec8a3ad0e8fd129b996d19442248832fa2aeb23d48861542c77c5
if ! git -C "$root" cat-file -e "$proposal^{commit}" 2>/dev/null; then
  echo "Fetch the registered proposal first with git fetch origin refs/pull/176/head" >&2
  exit 2
fi
if [[ "$(git -C "$root" merge-tree --write-tree "$base" "$proposal")" != "$tree" ]]; then
  echo "Source tree differs from the registered proposal." >&2
  exit 2
fi
mkdir -- "$1"
out=$(cd -- "$1" && pwd -P)
git -C "$root" archive "$tree" | tar -xf - -C "$out"
cd "$out/cli"
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm pack --ignore-scripts --offline --silent --pack-destination "$out"
cd "$out"
echo "$archive  data-platform-engineering-kit-1.7.6.tgz" | sha256sum --strict -c -
mkdir kit
tar -xzf data-platform-engineering-kit-1.7.6.tgz --strip-components=1 -C kit
ln -s ../cli/node_modules kit/node_modules
cd cli
npm run --silent bench:repeat -- --round 15 > ../plan.json
npm run --silent bench:repeat -- --check --kit ../kit
echo "Prepared round 15 in $out. This test package is not the npm release."
