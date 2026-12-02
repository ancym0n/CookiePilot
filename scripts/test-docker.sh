#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CC_APP="${CC_APP_DIR:-$HOME/.local/share/Steam/steamapps/common/Cookie Clicker/resources/app}"

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker build -t cookiepilot-test "$ROOT"
  if [ -d "$CC_APP" ]; then
    docker run --rm \
      -v "$CC_APP:/cc-app:ro" \
      -e CC_APP_DIR=/cc-app \
      cookiepilot-test npm test
  else
    docker run --rm cookiepilot-test npm run test:unit
  fi
  exit 0
fi

echo "Docker daemon unavailable; running test suite locally."
cd "$ROOT"
CC_APP_DIR="$CC_APP" npm test
