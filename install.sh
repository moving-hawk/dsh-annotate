#!/usr/bin/env bash
# Install dsh-annotate into a DSH profile as a linked local bundle.
#
#   ./install.sh            # profile "web" (or $DSH_PROFILE)
#
# The Web profile has HMR enabled: the new bundle row is usually mounted
# without restarting `dsh web`. If the plugin list reports a load failure,
# restart the harness once.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="${DSH_PROFILE:-web}"

echo "==> linking ${DIR} into profile ${PROFILE}"
dsh plugin --profile "$PROFILE" add "link:${DIR}"

echo "==> selecting bundle dsh-annotate"
node "${DIR}/scripts/select-bundle.mjs" "$PROFILE"

echo
echo "Done. Open the Web UI (or let HMR pick the new row up) and:"
echo "  1. select some text in an assistant reply"
echo "  2. click '＋ 批注' and save"
echo "If the plugin does not appear, restart: dsh web"
