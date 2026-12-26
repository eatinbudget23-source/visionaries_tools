#!/usr/bin/env bash
# Builds dist/visionaries-ai-assistant.zip. Run "npm run build" first, because the plugin ships widget.js.
set -euo pipefail
cd "$(dirname "$0")/.."
name=visionaries-ai-assistant
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -r "wordpress/$name" "$work/"
cp dashboard/dist/widget.js "$work/$name/assets/"
mkdir -p dist
rm -f "dist/$name.zip"
out="$PWD/dist/$name.zip"
(cd "$work" && zip -qrX "$out" "$name")
echo "dist/$name.zip"
