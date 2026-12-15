#!/usr/bin/env bash
# Installs a Playwright browser with its system packages on a CI runner.
#
#   bash scripts/install-playwright-browser.sh chromium
#
# Playwright runs `apt-get update` first, and that fails when any package
# source on the runner is down. GitHub's images carry Microsoft's own source
# (packages.microsoft.com), which no job here installs from and which answers
# 403 at times, so it is taken out before the install.
set -euo pipefail

browser="${1:?usage: install-playwright-browser.sh <chromium|firefox|webkit>}"

if [ -d /etc/apt/sources.list.d ]; then
  { grep -rlsZ 'packages.microsoft.com' /etc/apt/sources.list.d || true; } | xargs -0 -r sudo rm -f
fi

npx playwright install --with-deps "$browser"
