#!/usr/bin/env bash
# Install dsh-annotate into a DSH profile as a linked local bundle.
#
#   ./install.sh            # profile "web" (or $DSH_PROFILE)
#
# Refresh the existing Web UI after installation. Automatic client updates
# depend on a matching build watcher and are not assumed here.
# If the plugin list reports a load failure, restart the harness once.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${DSH_PROFILE:-web}"

echo "==> linking ${DIR} into profile ${PROFILE}"
dsh plugin --profile "$PROFILE" add "link:${DIR}"

echo "==> selecting bundle dsh-annotate"
node "${DIR}/scripts/select-bundle.mjs" "$PROFILE"

echo
echo "Done. Refresh the existing Web UI, then:"
echo "  1. select prose, a formula, or code in an assistant reply"
echo "  2. choose '追问', '笔记', or '复制'"
echo "If the plugin does not appear, restart: dsh web"
