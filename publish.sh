#!/bin/sh
# Publishes the committed state of this branch to GitHub Pages, with its files in a folder of their own per version.
set -eu
cd "$(dirname "$0")"
here=$(pwd)
version=$(git rev-parse --short HEAD)
git fetch -q origin gh-pages
live=$(git rev-parse FETCH_HEAD) # read here, because each worktree has its own FETCH_HEAD
work=$(mktemp -d)
trap 'git worktree remove --force "$work"' EXIT
git worktree add -q --detach "$work" HEAD
cd "$work"
mkdir "v-$version"
mv js vendor styles.css "v-$version/"
(cd "$here/build" && npm install --silent --no-audit --no-fund --no-package-lock && node build.js "$work/v-$version")
rm -r build
sed -i -E "s#(src|href)=\"(js|vendor|styles)#\1=\"v-$version/\2#" index.html
# The page loads one classic script that already holds the vendor library.
sed -i -E "/vendor\/supabase/d; s# type=\"module\"##" index.html
printf '{"version":"%s"}\n' "$version" > version.json
previous=$(git show "$live":version.json | sed 's/.*"version":"\([0-9a-f]*\)".*/\1/')
if [ "$previous" != "$version" ] && git cat-file -e "$live:v-$previous" 2>/dev/null; then
  git checkout -q "$live" -- "v-$previous"
fi
git add -A
git commit -qm "Publish $version"
git push -qf origin HEAD:gh-pages
echo "Published $version"
