#!/usr/bin/env bash
# Builds both files that people upload: the dashboard for a web host and the WordPress plugin.
set -euo pipefail
cd "$(dirname "$0")/.."
# Both values are public by design. Studio data needs a staff sign-in.
export VITE_SUPABASE_URL=${VITE_SUPABASE_URL:-https://paxbmkdxjzbodcopsdkp.supabase.co}
export VITE_SUPABASE_KEY=${VITE_SUPABASE_KEY:-sb_publishable_dJNCcLwOdSKJSpiab2O_cg_1MRbvMi_}
npm run -s build
bash scripts/build-plugin.sh
out="$PWD/dist/visionaries-ai-studio-dashboard.zip"
rm -f "$out"
(cd dashboard/dist && zip -qrX "$out" .)
echo "dist/visionaries-ai-studio-dashboard.zip"
