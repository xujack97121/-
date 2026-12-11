#!/bin/bash
set -euo pipefail
[[ -z "${CI:-}" && "$(uname -s)" == Darwin ]] || exit 0
cd "$(dirname "$0")/.."
exec /usr/bin/python3 scripts/install-single-mac.py "${1:?请指定本次构建的 .app 绝对路径}"
