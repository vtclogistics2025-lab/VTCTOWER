#!/bin/sh
# Publishes the committed state of this branch to GitHub Pages, with its files in a folder of their own per version.
set -eu
cd "$(dirname "$0")"
version=$(git rev-parse --short HEAD)
git fetch -q origin gh-pages
work=$(mktemp -d)
trap 'git worktree remove --force "$work"' EXIT
git worktree add -q --detach "$work" HEAD
cd "$work"
mkdir "v-$version"
mv js vendor styles.css "v-$version/"
sed -i -E "s#(src|href)=\"(js|vendor|styles)#\1=\"v-$version/\2#" index.html
printf '{"version":"%s"}\n' "$version" > version.json
previous=$(git show FETCH_HEAD:version.json | sed 's/.*"version":"\([0-9a-f]*\)".*/\1/')
if [ "$previous" != "$version" ] && git cat-file -e "FETCH_HEAD:v-$previous" 2>/dev/null; then
  git checkout -q FETCH_HEAD -- "v-$previous"
fi
git add -A
git commit -qm "Publish $version"
git push -qf origin HEAD:gh-pages
echo "Published $version"
