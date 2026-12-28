#!/usr/bin/env bash
# Builds both WordPress plugins. Run "npm run build" first, because they ship its files:
#   dist/visionaries-ai-assistant.zip  the chat, for client websites
#   dist/visionaries-ai-studio.zip     the dashboard inside your own WordPress admin
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -r wordpress/. "$work/"
cp dashboard/dist/widget.js "$work/visionaries-ai-assistant/assets/"
app="$work/visionaries-ai-studio/app"
cp -r dashboard/dist "$app"
# WordPress shows the dashboard in a frame on the same site. The rules for the whole domain, such as
# the HTTPS redirect, belong to WordPress there.
sed -i -e "s/frame-ancestors 'none'/frame-ancestors 'self'/" -e '/^Options\|^Rewrite\|Strict-Transport/d' "$app/.htaccess"
mkdir -p dist
for name in visionaries-ai-assistant visionaries-ai-studio; do
  out="$PWD/dist/$name.zip"
  rm -f "$out"
  (cd "$work" && zip -qrX "$out" "$name")
  echo "dist/$name.zip"
done
