#!/usr/bin/env bash
# Install dsh-annotate into a DSH profile as a linked local bundle.
#
#   ./install.sh                     # profile "web" (or $DSH_PROFILE)
#   ./install.sh --profile dev       # explicit profile
#
# This is a thin wrapper for existing users; the real installer is Node and
# also runs on Windows (node scripts/install.mjs, or npm run install:plugin).
# Refresh the existing Web UI after installation. Automatic client updates
# depend on a matching build watcher and are not assumed here.
# If the plugin list reports a load failure, restart the harness once.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "${DIR}/scripts/install.mjs" "$@"
