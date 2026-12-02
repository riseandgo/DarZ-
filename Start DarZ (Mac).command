#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo 'Node.js is not installed. Opening the download page - install the "LTS" version, then open this file again.'
  open https://nodejs.org; read -p "Press Enter to close."; exit 1
fi
[ -d node_modules ] || { echo "First run: installing DarZ (about a minute)..."; npm install; }
echo; echo "DarZ is starting. Keep this window open while you use the website. Close it to stop."
(sleep 3; open http://localhost:3000) &
node server.js
