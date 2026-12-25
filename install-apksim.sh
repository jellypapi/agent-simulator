#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/plugins/agent-simulator/native"
exec bash install-apksim.sh "$@"
