#!/usr/bin/env bash
# Prepare the exact published packages and plan. No model calls or global installations.
set -euo pipefail
umask 077
if [[ $# != 1 && $# != 2 ]] || [[ -z "$1" ]]; then
  echo "Usage: bash prepare.sh NEW_DIRECTORY [LOCAL_ARCHIVES]" >&2
  exit 2
fi
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
root=$(git rev-parse --show-toplevel)
source_commit=5ea1a55b3ac2a4eccf9067dbb8057f8827b1aba8
if ! git -C "$root" cat-file -e "$source_commit^{commit}" 2>/dev/null; then
  echo "Fetch the source of the study first with git fetch origin tag v1.7.7" >&2
  exit 2
fi
test "$(git -C "$root" rev-parse "$source_commit:cli/scripts/bench-agents")" = 58550b2887fe6ee8027033e06e0ab386f0be8c4e
archives=""
if [[ $# == 2 ]]; then archives=$(cd -- "$2" && pwd -P); fi
mkdir -- "$1"
out=$(cd -- "$1" && pwd -P)
git -C "$root" archive "$source_commit" | tar -xf - -C "$out"
test ! -e "$out/describe.py"
cp -- "$here/describe.py" "$out/describe.py"
cd "$out"
package=data-platform-engineering-kit
for version in 1.4.0 1.7.7; do
  if [[ -n "$archives" ]]; then
    cp -- "$archives/$package-$version.tgz" .
  else
    npm pack "$package@$version" --ignore-scripts --registry=https://registry.npmjs.org/ --no-audit --no-fund --silent
  fi
done
sha256sum --strict -c - <<'HASHES'
e2e971a9375ec5658cf1b3c14cbd309b51ce425eb3d0bd7fc9f570255e14bc96  data-platform-engineering-kit-1.4.0.tgz
ed6e68632ef53a4aeb07a4e17de6ac04d4c412266edd7e4195d017f8833f44ad  data-platform-engineering-kit-1.7.7.tgz
HASHES
mkdir kit
tar -xzf "$package-1.7.7.tgz" --strip-components=1 -C kit
cd cli
npm ci --ignore-scripts --no-audit --no-fund
ln -s ../cli/node_modules ../kit/node_modules
npm run --silent bench:repeat -- --round 16 > ../plan.json
echo "2602c1236efa93a4a89e533ed66f7afed8b9127d1cdc73765a4a231c91e7b2f2  ../plan.json" | sha256sum --strict -c -
npm run --silent bench:repeat -- --check --kit ../kit --tarball "../$package-1.4.0.tgz"
echo "Prepared round 16 in $out. The 128 conversations have not started."
