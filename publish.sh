#!/bin/sh
# Publishes the committed state of this branch to GitHub Pages with version-stamped file addresses.
set -eu
cd "$(dirname "$0")"
version=$(git rev-parse --short HEAD)
work=$(mktemp -d)
trap 'git worktree remove --force "$work"' EXIT
git worktree add -q --detach "$work" HEAD
cd "$work"
sed -i "s/?v=dev/?v=$version/g" index.html js/*.js
printf '{"version":"%s"}\n' "$version" > version.json
git add -A
git commit -qm "Publish $version"
git push -f origin HEAD:gh-pages
