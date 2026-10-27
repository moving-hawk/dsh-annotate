#!/usr/bin/env bash
# Remove dsh-annotate from the profile (annotation records stay in localStorage).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${DSH_PROFILE:-web}"

node "${DIR}/scripts/select-bundle.mjs" "$PROFILE" --remove
dsh plugin --profile "$PROFILE" remove dsh-annotate || true

echo "Removed. Restart dsh web if the plugin is still mounted."
