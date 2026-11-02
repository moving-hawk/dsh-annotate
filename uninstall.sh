#!/usr/bin/env bash
# Remove dsh-annotate from the profile (annotation records stay in localStorage).
#
#   ./uninstall.sh                   # profile "web" (or $DSH_PROFILE)
#   ./uninstall.sh --profile dev     # explicit profile
#
# This is a thin wrapper for existing users; the real uninstaller is Node and
# also runs on Windows (node scripts/uninstall.mjs, or npm run uninstall:plugin).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "${DIR}/scripts/uninstall.mjs" "$@"
