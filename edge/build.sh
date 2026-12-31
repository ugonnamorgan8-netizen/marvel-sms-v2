#!/bin/sh
# Copies the app files for Cloudflare Pages. Then publish with:
#   npx wrangler pages deploy edge/dist --project-name marvel-sms --branch main
set -e
cd "$(dirname "$0")"
rm -rf dist
mkdir dist
cp -r ../public/. dist/
cp _headers _routes.json _worker.js dist/
