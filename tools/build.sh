#!/bin/bash
# Bundles streetview-game.jsx + React into one self-contained ../index.html
set -e
cd "$(dirname "$0")"
NODE_PATH="$PWD/node_modules" ./node_modules/.bin/esbuild main.jsx --bundle --minify --format=iife --target=es2019 --jsx=automatic --define:process.env.NODE_ENV='"production"' --outfile=bundle.js --log-level=warning
python3 - <<'PY'
js = open("bundle.js").read().replace("</script", "<\\/script")
html = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#080c14">
<title>Street View Sign Tap</title>
<style>html,body{{margin:0;background:#080c14}}</style>
</head><body><div id="root"></div>
<script>{js}</script>
</body></html>"""
open("../index.html","w").write(html)
print("index.html", len(html)//1024, "KB")
PY
